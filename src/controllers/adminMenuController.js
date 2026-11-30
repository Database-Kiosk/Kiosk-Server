import {
  countMenusUsingImage,
  createMenu,
  findAdminMenuData,
  updateMenu,
} from '../services/menuService.js';

import {
  saveMenuImage,
  removeMenuImage,
  savedImagePath,
} from '../services/menuImageService.js';

import { httpError } from '../utils/httpError.js';

const MAX_INT = 2147483647;

function invalid(message) {
  throw httpError(400, message);
}

// 메뉴명과 옵션명 검증
function validateName(value, label) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    [...value.trim()].length > 100
  ) {
    invalid(`${label}은(는) 1~100자의 문자열이어야 합니다.`);
  }

  return value.trim();
}

// 가격과 카테고리 번호 검증
function validateInteger(value, label, minimum = 0) {
  if (
    !Number.isInteger(value) ||
    value < minimum ||
    value > MAX_INT
  ) {
    invalid(
      `${label}은(는) ${minimum}~${MAX_INT} 범위의 정수여야 합니다.`,
    );
  }

  return value;
}

// Same option name twice in one request (trimmed, case-insensitive) → 400.
// The DB also has UNIQUE (menu_id, option_name) for names already saved.
function checkDuplicateOptionNames(options) {
  const names = options.map((option) => option.option_name.toLowerCase());
  if (new Set(names).size !== names.length) {
    invalid('같은 메뉴에 같은 이름의 옵션이 있습니다. 옵션 이름을 다르게 입력하세요.');
  }
}

// Option sale status: 0 or 1; undefined stays undefined (caller decides the default).
function validateOptionActive(value) {
  if (value !== undefined && value !== 0 && value !== 1) {
    invalid('옵션 판매 상태는 0 또는 1이어야 합니다.');
  }
  return value;
}

function validateMenuInput(body) {
  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body)
  ) {
    invalid('요청 본문은 JSON 객체여야 합니다.');
  }

  const menu_name = validateName(body.menu_name, '메뉴명');
  const price = validateInteger(body.price, '가격');
  const category_id = validateInteger(
    body.category_id,
    '카테고리 번호',
    1,
  );

  // 판매 상태를 생략하면 판매 중으로 등록
  const is_active =
    body.is_active === undefined ? 1 : body.is_active;

  if (is_active !== 0 && is_active !== 1) {
    invalid('판매 상태는 0 또는 1이어야 합니다.');
  }

  const description = body.description ?? null;

  if (
    description !== null &&
    (
      typeof description !== 'string' ||
      Buffer.byteLength(description, 'utf8') > 65535
    )
  ) {
    invalid(
      '설명은 UTF-8 기준 65535바이트 이하의 문자열이어야 합니다.',
    );
  }

  const image_url = body.image_url ?? null;

  if (
    image_url !== null &&
    (
      typeof image_url !== 'string' ||
      !image_url.trim() ||
      [...image_url].length > 255
    )
  ) {
    invalid('이미지 경로는 1~255자의 문자열이어야 합니다.');
  }

  // 옵션을 생략하면 옵션 없는 메뉴로 등록
  const rawOptions =
    body.options === undefined ? [] : body.options;

  if (!Array.isArray(rawOptions)) {
    invalid('옵션은 배열이어야 합니다.');
  }

  const options = rawOptions.map((option) => {
    if (
      !option ||
      typeof option !== 'object' ||
      Array.isArray(option)
    ) {
      invalid('각 옵션은 객체여야 합니다.');
    }

    return {
      option_name: validateName(option.option_name, '옵션명'),
      additional_price: validateInteger(
        option.additional_price === undefined
          ? 0
          : option.additional_price,
        '옵션 추가금액',
      ),
    };
  });

  checkDuplicateOptionNames(options);

  return {
    menu_name,
    price,
    category_id,
    description,
    image_url,
    is_active,
    options,
  };
}

export async function postAdminMenu(req, res) {
  let body;

  if (req.is('multipart/form-data')) {
    try {
      if (typeof req.body?.data !== 'string') {
        throw new Error('Missing data');
      }

      body = JSON.parse(req.body.data);
    } catch {
      invalid('메뉴 정보 형식이 올바르지 않습니다.');
    }
  } else {
    // 기존 JSON 요청도 사용할 수 있도록 유지
    body = req.body;
  }

  const menuData = validateMenuInput(body);

  // 이미지 주소는 서버에서 저장한 결과만 사용
  menuData.image_url = null;

  let savedImage = null;
  let savedMenu;

  try {
    savedImage = await saveMenuImage(req.file);

    if (savedImage) {
      menuData.image_url = savedImage.imageUrl;
    }

    savedMenu = await createMenu(menuData);
  } catch (error) {
    // 메뉴 또는 옵션 저장에 실패하면 사진도 삭제
    if (savedImage) {
      try {
        await removeMenuImage(savedImage.filePath);
      } catch (cleanupError) {
        console.error('메뉴 이미지 삭제 실패:', cleanupError);
      }
    }

    throw error;
  }

  res.status(201).json(savedMenu);
}

export async function getAdminMenus(req, res) {
  const data = await findAdminMenuData();

  res.json(data);
}

function validateMenuId(rawMenuId) {
  if (!/^[1-9]\d*$/.test(rawMenuId)) {
    invalid('올바른 메뉴 번호를 입력하세요.');
  }

  return validateInteger(Number(rawMenuId), '메뉴 번호', 1);
}

function validateObject(value, message) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    invalid(message);
  }
}

export async function patchAdminMenu(req, res) {
  const menuId = validateMenuId(req.params.menuId);
  let body = req.body;

  if (req.is('multipart/form-data')) {
    if (typeof body?.data !== 'string') {
      invalid('메뉴 정보 형식이 올바르지 않습니다.');
    }

    try {
      body = JSON.parse(body.data);
    } catch {
      invalid('메뉴 정보 형식이 올바르지 않습니다.');
    }
  }

  validateObject(body, '요청 본문은 JSON 객체여야 합니다.');

  const fields = {
    menu_name: (value) => validateName(value, '메뉴명'),
    price: (value) => validateInteger(value, '가격'),
    category_id: (value) => validateInteger(value, '카테고리 번호', 1),
    description: (value) => {
      if (
        value !== null &&
        (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > 65535)
      ) {
        invalid('설명은 null 또는 UTF-8 기준 65535바이트 이하의 문자열이어야 합니다.');
      }

      return value;
    },
  };

  const changes = {};
  let options = [];

  // Version of the menu the admin's form was loaded with (optimistic locking, required).
  if (!Number.isInteger(body.version) || body.version < 0) {
    invalid('메뉴 버전 정보가 올바르지 않습니다. 메뉴 목록을 새로고침한 뒤 다시 수정해 주세요.');
  }
  const expectedVersion = body.version;

  for (const [key, value] of Object.entries(body)) {
    if (key === 'version') continue;
    if (key === 'options') {
      if (!Array.isArray(value)) {
        invalid('옵션은 배열이어야 합니다.');
      }

      const optionIds = new Set();

      options = value.map((option) => {
        validateObject(option, '각 옵션은 객체여야 합니다.');

        // No option_id → a new option for this menu.
        const optionId = option.option_id === undefined
          ? undefined
          : validateInteger(option.option_id, '옵션 번호', 1);
        if (optionId !== undefined) {
          if (optionIds.has(optionId)) {
            invalid('같은 옵션 번호를 두 번 보낼 수 없습니다.');
          }
          optionIds.add(optionId);
        }

        return {
          option_id: optionId,
          option_name: validateName(option.option_name, '옵션명'),
          additional_price: validateInteger(option.additional_price, '옵션 추가금액'),
          is_active: validateOptionActive(option.is_active),
        };
      });
      checkDuplicateOptionNames(options);
    } else {
      if (!Object.hasOwn(fields, key)) {
        invalid(`수정할 수 없는 필드입니다. (${key})`);
      }

      changes[key] = fields[key](value);
    }
  }

  if (Object.keys(changes).length === 0 && options.length === 0 && !req.file) {
    invalid('수정할 메뉴 정보, 옵션 또는 사진을 입력하세요.');
  }

  const savedImage = await saveMenuImage(req.file);

  if (savedImage) {
    changes.image_url = savedImage.imageUrl;
  }

  let result;

  try {
    result = await updateMenu(menuId, changes, options, { expectedVersion });
  } catch (error) {
    // The DB was not changed: keep the current image, delete only the file uploaded for this request.
    if (savedImage) {
      try {
        await removeMenuImage(savedImage.filePath);
      } catch (cleanupError) {
        console.error('메뉴 이미지 삭제 실패:', cleanupError);
      }
    }

    throw error;
  }

  // Image replaced and committed: delete the previous file, but only a file this server saved
  // (savedImagePath) that no menu uses any more. A failure here does not undo the saved menu.
  if (savedImage && result.previousImageUrl && result.previousImageUrl !== savedImage.imageUrl) {
    const previousPath = savedImagePath(result.previousImageUrl);
    try {
      if (previousPath && (await countMenusUsingImage(result.previousImageUrl)) === 0) {
        await removeMenuImage(previousPath);
      }
    } catch (cleanupError) {
      console.error('이전 메뉴 이미지 삭제 실패:', cleanupError);
    }
  }

  res.json(result.menu);
}

export async function patchAdminMenuStatus(req, res) {
  const menuId = validateMenuId(req.params.menuId);
  const body = req.body;

  validateObject(body, '요청 본문은 JSON 객체여야 합니다.');

  if (
    Object.keys(body).length !== 1 ||
    (body.is_active !== 0 && body.is_active !== 1)
  ) {
    invalid('판매 상태는 is_active 필드에 숫자 0 또는 1로 입력하세요.');
  }

  res.json((await updateMenu(menuId, { is_active: body.is_active })).menu);
}