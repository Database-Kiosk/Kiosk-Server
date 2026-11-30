import pool from '../config/db.js';
import { httpError } from '../utils/httpError.js';

// Customer menus: only menus on sale (is_active = 1), each with its options on sale (is_active = 1).
// Options are loaded in one query (not per menu) and grouped by menu_id.
export async function findActiveMenus() {
  const [menus] = await pool.execute(
    `SELECT menu_id, menu_name, price, category_id, description, image_url, is_active
     FROM menu
     WHERE is_active = 1
     ORDER BY category_id, menu_id`,
  );

  const [options] = await pool.execute(
    `SELECT o.option_id, o.menu_id, o.option_name, o.additional_price
     FROM menu_option o
     JOIN menu m ON m.menu_id = o.menu_id
     WHERE m.is_active = 1 AND o.is_active = 1
     ORDER BY o.option_id`,
  );

  const optionsByMenuId = new Map();
  for (const { menu_id: menuId, ...option } of options) {
    if (!optionsByMenuId.has(menuId)) optionsByMenuId.set(menuId, []);
    optionsByMenuId.get(menuId).push(option);
  }

  return menus.map((menu) => ({ ...menu, options: optionsByMenuId.get(menu.menu_id) ?? [] }));
}

const DUPLICATE_OPTION_MESSAGE = '같은 메뉴에 같은 이름의 옵션이 있습니다. 옵션 이름을 다르게 입력하세요.';
const VERSION_CONFLICT_MESSAGE =
  '다른 관리자가 이 메뉴를 먼저 수정했습니다. 메뉴 목록을 새로고침한 뒤 다시 수정해 주세요.';

// UNIQUE (menu_id, option_name) violation → 400 with a clear message (the transaction is rolled back).
function toDuplicateOptionError(error) {
  if (error?.code === 'ER_DUP_ENTRY' && String(error.sqlMessage).includes('uq_menu_option_name')) {
    return httpError(400, DUPLICATE_OPTION_MESSAGE);
  }
  return error;
}

// 메뉴와 옵션을 하나의 트랜잭션으로 저장
export async function createMenu(menu) {
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    // 카테고리가 실제로 존재하는지 확인
    const [categories] = await connection.execute(
      `SELECT category_id
       FROM category
       WHERE category_id = ?
       FOR SHARE`,
      [menu.category_id],
    );

    if (categories.length === 0) {
      throw httpError(404, '존재하지 않는 카테고리입니다.');
    }

    const {
      menu_name,
      price,
      category_id,
      description,
      image_url,
      is_active,
    } = menu;

    // 메뉴 기본 정보 저장
    const [result] = await connection.execute(
      `INSERT INTO menu (
        menu_name,
        price,
        category_id,
        description,
        image_url,
        is_active
      )
      VALUES (?, ?, ?, ?, ?, ?)`,
      [
        menu_name,
        price,
        category_id,
        description,
        image_url,
        is_active,
      ],
    );

    const menuId = result.insertId;
    const options = [];

    // 생성된 menu_id에 옵션 연결
    for (const option of menu.options) {
      const [optionResult] = await connection.execute(
        `INSERT INTO menu_option (
          menu_id,
          option_name,
          additional_price
        )
        VALUES (?, ?, ?)`,
        [
          menuId,
          option.option_name,
          option.additional_price,
        ],
      );

      options.push({
        option_id: optionResult.insertId,
        option_name: option.option_name,
        additional_price: option.additional_price,
        is_active: 1,
      });
    }

    // 메뉴와 옵션 저장이 모두 성공한 경우 확정
    await connection.commit();

    return {
      menu_id: menuId,
      menu_name,
      price,
      category_id,
      description,
      image_url,
      is_active,
      version: 0,
      options,
    };
  } catch (error) {
    // 중간에 실패하면 메뉴와 옵션 저장을 모두 취소
    try {
      await connection.rollback();
    } catch {
      // 롤백에 실패해도 최초 오류를 유지
    }

    throw toDuplicateOptionError(error);
  } finally {
    connection.release();
  }
}
// Number of menus whose image_url is this value (a replaced image is deleted only when it is 0).
export async function countMenusUsingImage(imageUrl) {
  const [[{ count }]] = await pool.execute('SELECT COUNT(*) AS count FROM menu WHERE image_url = ?', [imageUrl]);
  return Number(count);
}

export async function findAdminMenuData() {
  const [categories] = await pool.execute(
    `SELECT category_id, category_name
     FROM category
     ORDER BY category_id`,
  );

  const [menus] = await pool.execute(
    `SELECT menu_id, menu_name, price, category_id,
            description, image_url, is_active, version
     FROM menu
     ORDER BY category_id, menu_id`,
  );

  const [options] = await pool.execute(
    `SELECT option_id, menu_id, option_name, additional_price, is_active
     FROM menu_option
     ORDER BY option_id`,
  );

  const optionsByMenuId = new Map();

  for (const { menu_id, ...option } of options) {
    if (!optionsByMenuId.has(menu_id)) {
      optionsByMenuId.set(menu_id, []);
    }

    optionsByMenuId.get(menu_id).push(option);
  }

  return {
    categories,
    menus: menus.map((menu) => ({
      ...menu,
      options: optionsByMenuId.get(menu.menu_id) ?? [],
    })),
  };
}

const UPDATABLE_MENU_FIELDS = [
  'menu_name',
  'price',
  'category_id',
  'description',
  'image_url',
  'is_active',
];

/**
 * Updates a menu and its options in one transaction.
 * - changes: menu fields to change (UPDATABLE_MENU_FIELDS)
 * - options: existing options ({ option_id, option_name, additional_price, is_active }) to change, and new
 *   options ({ option_name, additional_price, is_active }) to add. Options are never deleted: an option used
 *   by past orders keeps its row; it is switched off with is_active = 0.
 * Returns { menu, previousImageUrl } — previousImageUrl is the image before this update (to clean up a
 * replaced image file after the commit).
 * - expectedVersion: the menu version the admin's form was based on. The menu row is locked (FOR UPDATE) and
 *   a different version means another admin saved first → 409, nothing is changed. Every edit increases the
 *   version. Omitted (sale status switch only) → no version check and no version change.
 */
export async function updateMenu(menuId, changes, options = [], { expectedVersion } = {}) {
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    const [menus] = await connection.execute(
      `SELECT menu_id, menu_name, price, category_id,
              description, image_url, is_active, version
       FROM menu
       WHERE menu_id = ?
       FOR UPDATE`,
      [menuId],
    );

    const menu = menus[0];
    if (!menu) {
      throw httpError(404, '존재하지 않는 메뉴입니다.');
    }
    const previousImageUrl = menu.image_url;

    if (expectedVersion !== undefined && menu.version !== expectedVersion) {
      throw httpError(409, VERSION_CONFLICT_MESSAGE);
    }

    if (Object.hasOwn(changes, 'category_id')) {
      const [categories] = await connection.execute(
        `SELECT category_id
         FROM category
         WHERE category_id = ?
         FOR SHARE`,
        [changes.category_id],
      );

      if (categories.length === 0) {
        throw httpError(404, '존재하지 않는 카테고리입니다.');
      }
    }

    const [currentOptions] = await connection.execute(
      `SELECT option_id, option_name, additional_price, is_active
       FROM menu_option
       WHERE menu_id = ?
       ORDER BY option_id`,
      [menuId],
    );

    const optionsById = new Map(
      currentOptions.map((option) => [option.option_id, option]),
    );

    for (const option of options) {
      if (option.option_id === undefined) {
        const [result] = await connection.execute(
          `INSERT INTO menu_option (menu_id, option_name, additional_price, is_active)
           VALUES (?, ?, ?, ?)`,
          [menuId, option.option_name, option.additional_price, option.is_active ?? 1],
        );
        optionsById.set(result.insertId, { ...option, option_id: result.insertId, is_active: option.is_active ?? 1 });
        continue;
      }

      const current = optionsById.get(option.option_id);
      if (!current) {
        throw httpError(400, '해당 메뉴에 속하지 않는 옵션입니다.');
      }
      // is_active omitted → unchanged.
      const isActive = option.is_active ?? current.is_active;

      await connection.execute(
        `UPDATE menu_option
         SET option_name = ?, additional_price = ?, is_active = ?
         WHERE menu_id = ? AND option_id = ?`,
        [option.option_name, option.additional_price, isActive, menuId, option.option_id],
      );

      optionsById.set(option.option_id, { ...option, is_active: isActive });
    }

    const fields = UPDATABLE_MENU_FIELDS.filter(
      (field) => Object.hasOwn(changes, field),
    );
    const bumpVersion = expectedVersion !== undefined;

    if (fields.length > 0 || bumpVersion) {
      const assignments = [
        ...fields.map((field) => `${field} = ?`),
        ...(bumpVersion ? ['version = version + 1'] : []),
      ].join(', ');

      await connection.execute(
        `UPDATE menu SET ${assignments} WHERE menu_id = ?`,
        [...fields.map((field) => changes[field]), menuId],
      );

      for (const field of fields) {
        menu[field] = changes[field];
      }
      if (bumpVersion) menu.version += 1;
    }

    await connection.commit();
    return {
      menu: { ...menu, options: [...optionsById.values()].sort((a, b) => a.option_id - b.option_id) },
      previousImageUrl,
    };
  } catch (error) {
    try {
      await connection.rollback();
    } catch {
      // 최초 오류를 유지한다.
    }

    throw toDuplicateOptionError(error);
  } finally {
    connection.release();
  }
}
