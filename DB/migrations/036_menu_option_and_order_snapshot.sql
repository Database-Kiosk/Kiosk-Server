-- Migration for Server #36 (stage 3): option sale status, menu edit version, order name snapshots.
-- Applies to a database created from the previous DB/schema.sql. Run ONCE, against the target database:
--   mysql -u <user> -p <database> < DB/migrations/036_menu_option_and_order_snapshot.sql
-- (No USE statement on purpose: the database is chosen on the command line.)
-- New installs do not need this file: DB/schema.sql already contains the result.
--
-- MySQL DDL is not transactional. Step 1 is the only step that can fail on existing data, so it runs first;
-- if it fails, nothing has been changed yet. Back up the database before running this file.
--
-- Limitation: orders saved before this migration did not store names. Their snapshots are filled with the
-- CURRENT menu / option / category names (the names at order time cannot be recovered).

-- 0. Check: duplicate option names within one menu. Must return no rows; otherwise rename them first.
SELECT menu_id, option_name, COUNT(*) AS duplicates
FROM menu_option
GROUP BY menu_id, option_name
HAVING COUNT(*) > 1;

-- 1. menu_option: sale status per option (options used by orders are never deleted, only deactivated)
--    and one name per menu.
ALTER TABLE `menu_option`
  ADD COLUMN `is_active` tinyint(1) NOT NULL DEFAULT '1' AFTER `additional_price`,
  ADD UNIQUE KEY `uq_menu_option_name` (`menu_id`, `option_name`),
  ADD CONSTRAINT `chk_menu_option_is_active` CHECK ((`is_active` in (0,1)));

-- 2. menu: edit version for optimistic locking (an edit based on an older version is rejected).
ALTER TABLE `menu`
  ADD COLUMN `version` int NOT NULL DEFAULT '0' AFTER `is_active`;

-- 3. orderdetail: menu / category names at order time.
ALTER TABLE `orderdetail`
  ADD COLUMN `menu_name` varchar(100) DEFAULT NULL AFTER `menu_id`,
  ADD COLUMN `category_name` varchar(45) DEFAULT NULL AFTER `menu_name`;

UPDATE `orderdetail` d
JOIN `menu` m ON m.menu_id = d.menu_id
JOIN `category` c ON c.category_id = m.category_id
SET d.menu_name = m.menu_name,
    d.category_name = c.category_name;

ALTER TABLE `orderdetail`
  MODIFY COLUMN `menu_name` varchar(100) NOT NULL,
  MODIFY COLUMN `category_name` varchar(45) NOT NULL;

-- 4. orderoption: option name at order time.
ALTER TABLE `orderoption`
  ADD COLUMN `option_name` varchar(100) DEFAULT NULL AFTER `option_id`;

UPDATE `orderoption` oo
JOIN `menu_option` mo ON mo.option_id = oo.option_id
SET oo.option_name = mo.option_name;

ALTER TABLE `orderoption`
  MODIFY COLUMN `option_name` varchar(100) NOT NULL;

-- 5. Check: every order line has its snapshot (both must be 0).
SELECT
  (SELECT COUNT(*) FROM orderdetail WHERE menu_name IS NULL OR category_name IS NULL) AS details_without_names,
  (SELECT COUNT(*) FROM orderoption WHERE option_name IS NULL) AS options_without_names;
