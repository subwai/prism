-- Entry IDs join names with `/` on every system. Until now, the folder triggers joined a folder's
-- path with the separator of the library's own path: `/` where it starts with one, and `\` on
-- Windows, where none does. The folder triggers are made again to always join with `/`.
DROP TRIGGER `folders_added`;
--> statement-breakpoint
CREATE TRIGGER `folders_added` AFTER INSERT ON `entries`
  WHEN new.`kind` = 0
    AND NOT EXISTS (SELECT 1 FROM `catalog_meta` WHERE `id` = 1 AND `suppress_triggers` = 1) BEGIN
  INSERT INTO `folders` (`library`, `path`, `key`, `entry`, `change_number`)
    SELECT new.`library`,
      iif(`parent`.`path` = '.', new.`name`, `parent`.`path` || '/' || new.`name`),
      iif(`parent`.`key` = '', new.`name_key`, `parent`.`key` || char(1) || new.`name_key`),
      new.`entry`,
      new.`change_number`
    FROM `folders` AS `parent` WHERE `parent`.`folder` = new.`parent`
    ON CONFLICT (`library`, `path`) DO UPDATE
      SET `entry` = excluded.`entry`, `change_number` = excluded.`change_number`
      WHERE `folders`.`entry` IS NOT excluded.`entry`;
END;
--> statement-breakpoint
DROP TRIGGER `folders_became`;
--> statement-breakpoint
CREATE TRIGGER `folders_became` AFTER UPDATE OF `kind` ON `entries`
  WHEN new.`kind` = 0 AND old.`kind` <> 0
    AND NOT EXISTS (SELECT 1 FROM `catalog_meta` WHERE `id` = 1 AND `suppress_triggers` = 1) BEGIN
  INSERT INTO `folders` (`library`, `path`, `key`, `entry`, `change_number`)
    SELECT new.`library`,
      iif(`parent`.`path` = '.', new.`name`, `parent`.`path` || '/' || new.`name`),
      iif(`parent`.`key` = '', new.`name_key`, `parent`.`key` || char(1) || new.`name_key`),
      new.`entry`,
      new.`change_number`
    FROM `folders` AS `parent` WHERE `parent`.`folder` = new.`parent`
    ON CONFLICT (`library`, `path`) DO UPDATE
      SET `entry` = excluded.`entry`, `change_number` = excluded.`change_number`
      WHERE `folders`.`entry` IS NOT excluded.`entry`;
END;
--> statement-breakpoint
-- The libraries a Windows build wrote with `\`: those whose own path doesn't start with `/`, by the
-- same rule the old triggers chose `\` by. Every Mac library's path starts with `/`, so a Mac's
-- catalog has none, and each rewrite below finds no rows through its index and costs nothing. A
-- `\` inside a Mac name is part of the name, and stays. Windows names can't hold `\` or `/`, so in
-- a Windows library every `\` is a separator, and turning it into `/` can't make two paths meet.
-- A per-host catalog keeps the root `/`, so it is left: no released build made one on Windows.
--
-- Only folders' paths change: entries are kept by their folder's number and their name, so not
-- one of a library's millions of entry rows is written.
UPDATE `folders` SET `path` = replace(`path`, char(92), '/')
  WHERE `library` IN (SELECT `library` FROM `libraries` WHERE substr(`root`, 1, 1) <> '/')
    AND instr(`path`, char(92)) > 0;
--> statement-breakpoint
UPDATE `indexed_folders` SET `directory_id` = replace(`directory_id`, char(92), '/')
  WHERE `library` IN (SELECT `library` FROM `libraries` WHERE substr(`root`, 1, 1) <> '/')
    AND instr(`directory_id`, char(92)) > 0;
--> statement-breakpoint
UPDATE `folder_ratings` SET `path` = replace(`path`, char(92), '/')
  WHERE `library` IN (SELECT `library` FROM `libraries` WHERE substr(`root`, 1, 1) <> '/')
    AND instr(`path`, char(92)) > 0;
--> statement-breakpoint
UPDATE `removed_rows` SET `entity_key` = replace(`entity_key`, char(92), '/')
  WHERE `library` IN (SELECT `library` FROM `libraries` WHERE substr(`root`, 1, 1) <> '/')
    AND `entity_kind` IN ('folder_rating', 'indexed_folder') AND instr(`entity_key`, char(92)) > 0;
--> statement-breakpoint
-- A stored tree listing names folders by their IDs; the writer builds it again once writes go quiet.
DELETE FROM `tree_listings`
  WHERE `library` IN (SELECT `library` FROM `libraries` WHERE substr(`root`, 1, 1) <> '/');
