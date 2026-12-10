-- Seed the single-row sync metadata table with a random epoch so every catalog has one from the start.
INSERT OR IGNORE INTO `catalog_meta`
  (`id`, `epoch`, `change_number`, `min_retained_change_number`, `schema_version`, `suppress_triggers`)
  VALUES (1, lower(hex(randomblob(16))), 0, 0, 1, 0);
--> statement-breakpoint
-- Update existing entry and folder triggers so client catch-up transactions can suppress them
-- via `catalog_meta.suppress_triggers = 1`, and so folder triggers propagate `change_number`.
DROP TRIGGER `entries_deleted`;
--> statement-breakpoint
CREATE TRIGGER `entries_deleted` AFTER DELETE ON `entries`
  WHEN NOT EXISTS (SELECT 1 FROM `catalog_meta` WHERE `id` = 1 AND `suppress_triggers` = 1) BEGIN
  DELETE FROM `entry_tags` WHERE `entry` = old.`entry`;
END;
--> statement-breakpoint
DROP TRIGGER `entries_unread`;
--> statement-breakpoint
CREATE TRIGGER `entries_unread` AFTER UPDATE OF `exif_read` ON `entries`
  WHEN new.`exif_read` = 0 AND old.`exif_read` <> 0
    AND NOT EXISTS (SELECT 1 FROM `catalog_meta` WHERE `id` = 1 AND `suppress_triggers` = 1) BEGIN
  DELETE FROM `entry_tags` WHERE `entry` = old.`entry`;
END;
--> statement-breakpoint
DROP TRIGGER `entries_details_removed`;
--> statement-breakpoint
CREATE TRIGGER `entries_details_removed` AFTER DELETE ON `entries`
  WHEN old.`kind` = 1 AND old.`exif_read` = 1 AND old.`exif` IS NOT NULL
    AND old.`inode` IS NOT NULL AND old.`inode` <> '0'
    AND old.`size` IS NOT NULL AND old.`modified_ms` IS NOT NULL
    AND EXISTS (SELECT 1 FROM `libraries` WHERE `library` = old.`library`)
    AND NOT EXISTS (SELECT 1 FROM `catalog_meta` WHERE `id` = 1 AND `suppress_triggers` = 1) BEGIN
  INSERT OR REPLACE INTO `removed_details`
    VALUES (old.`inode`, old.`size`, old.`modified_ms`, old.`exif`,
      CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
--> statement-breakpoint
DROP TRIGGER `folders_added`;
--> statement-breakpoint
CREATE TRIGGER `folders_added` AFTER INSERT ON `entries`
  WHEN new.`kind` = 0
    AND NOT EXISTS (SELECT 1 FROM `catalog_meta` WHERE `id` = 1 AND `suppress_triggers` = 1) BEGIN
  INSERT INTO `folders` (`library`, `path`, `key`, `entry`, `change_number`)
    SELECT new.`library`,
      iif(`parent`.`path` = '.', new.`name`, `parent`.`path`
        || (SELECT iif(substr(`root`, 1, 1) = '/', '/', char(92)) FROM `libraries`
          WHERE `library` = new.`library`)
        || new.`name`),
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
      iif(`parent`.`path` = '.', new.`name`, `parent`.`path`
        || (SELECT iif(substr(`root`, 1, 1) = '/', '/', char(92)) FROM `libraries`
          WHERE `library` = new.`library`)
        || new.`name`),
      iif(`parent`.`key` = '', new.`name_key`, `parent`.`key` || char(1) || new.`name_key`),
      new.`entry`,
      new.`change_number`
    FROM `folders` AS `parent` WHERE `parent`.`folder` = new.`parent`
    ON CONFLICT (`library`, `path`) DO UPDATE
      SET `entry` = excluded.`entry`, `change_number` = excluded.`change_number`
      WHERE `folders`.`entry` IS NOT excluded.`entry`;
END;
--> statement-breakpoint
DROP TRIGGER `folders_removed`;
--> statement-breakpoint
CREATE TRIGGER `folders_removed` AFTER DELETE ON `entries`
  WHEN old.`kind` = 0
    AND NOT EXISTS (SELECT 1 FROM `catalog_meta` WHERE `id` = 1 AND `suppress_triggers` = 1) BEGIN
  DELETE FROM `folders` WHERE `entry` = old.`entry`
    AND NOT EXISTS (SELECT 1 FROM `entries` WHERE `parent` = `folders`.`folder`);
  UPDATE `folders`
    SET `entry` = NULL,
      `change_number` = COALESCE((SELECT `change_number` + 1 FROM `catalog_meta` WHERE `id` = 1), 1)
    WHERE `entry` = old.`entry`;
END;
--> statement-breakpoint
DROP TRIGGER `folders_ceased`;
--> statement-breakpoint
CREATE TRIGGER `folders_ceased` AFTER UPDATE OF `kind` ON `entries`
  WHEN old.`kind` = 0 AND new.`kind` <> 0
    AND NOT EXISTS (SELECT 1 FROM `catalog_meta` WHERE `id` = 1 AND `suppress_triggers` = 1) BEGIN
  DELETE FROM `folders` WHERE `entry` = old.`entry`
    AND NOT EXISTS (SELECT 1 FROM `entries` WHERE `parent` = `folders`.`folder`);
  UPDATE `folders`
    SET `entry` = NULL,
      `change_number` = COALESCE((SELECT `change_number` + 1 FROM `catalog_meta` WHERE `id` = 1), 1)
    WHERE `entry` = old.`entry`;
END;
--> statement-breakpoint
DROP TRIGGER `folders_emptied`;
--> statement-breakpoint
CREATE TRIGGER `folders_emptied` AFTER DELETE ON `entries`
  WHEN NOT EXISTS (SELECT 1 FROM `catalog_meta` WHERE `id` = 1 AND `suppress_triggers` = 1) BEGIN
  DELETE FROM `folders` WHERE `folder` = old.`parent` AND `entry` IS NULL
    AND NOT EXISTS (SELECT 1 FROM `entries` WHERE `parent` = old.`parent`);
END;
--> statement-breakpoint
-- Tombstone triggers record deleted synced rows so clients catching up delete them too.
-- Suppressed during client catch-up and skipped when an entire library is pruned.
CREATE TRIGGER `entries_tombstone` AFTER DELETE ON `entries`
  WHEN EXISTS (SELECT 1 FROM `libraries` WHERE `library` = old.`library`)
    AND NOT EXISTS (SELECT 1 FROM `catalog_meta` WHERE `id` = 1 AND `suppress_triggers` = 1) BEGIN
  INSERT INTO `removed_rows` (`library`, `entity_kind`, `entity_key`, `change_number`, `removed_at`)
    VALUES (
      old.`library`,
      'entry',
      CAST(old.`entry` AS TEXT),
      COALESCE((SELECT `change_number` + 1 FROM `catalog_meta` WHERE `id` = 1), 1),
      CAST(unixepoch('subsec') * 1000 AS INTEGER)
    );
END;
--> statement-breakpoint
CREATE TRIGGER `folders_tombstone` AFTER DELETE ON `folders`
  WHEN EXISTS (SELECT 1 FROM `libraries` WHERE `library` = old.`library`)
    AND NOT EXISTS (SELECT 1 FROM `catalog_meta` WHERE `id` = 1 AND `suppress_triggers` = 1) BEGIN
  INSERT INTO `removed_rows` (`library`, `entity_kind`, `entity_key`, `change_number`, `removed_at`)
    VALUES (
      old.`library`,
      'folder',
      CAST(old.`folder` AS TEXT),
      COALESCE((SELECT `change_number` + 1 FROM `catalog_meta` WHERE `id` = 1), 1),
      CAST(unixepoch('subsec') * 1000 AS INTEGER)
    );
END;
--> statement-breakpoint
CREATE TRIGGER `entry_tags_tombstone` AFTER DELETE ON `entry_tags`
  WHEN EXISTS (SELECT 1 FROM `libraries` WHERE `library` = old.`library`)
    AND EXISTS (SELECT 1 FROM `entries` WHERE `entry` = old.`entry`)
    AND NOT EXISTS (SELECT 1 FROM `catalog_meta` WHERE `id` = 1 AND `suppress_triggers` = 1) BEGIN
  INSERT INTO `removed_rows` (`library`, `entity_kind`, `entity_key`, `change_number`, `removed_at`)
    VALUES (
      old.`library`,
      'entry_tag',
      json_array(old.`entry`, old.`tag`),
      COALESCE((SELECT `change_number` + 1 FROM `catalog_meta` WHERE `id` = 1), 1),
      CAST(unixepoch('subsec') * 1000 AS INTEGER)
    );
END;
--> statement-breakpoint
CREATE TRIGGER `folder_ratings_tombstone` AFTER DELETE ON `folder_ratings`
  WHEN EXISTS (SELECT 1 FROM `libraries` WHERE `library` = old.`library`)
    AND NOT EXISTS (SELECT 1 FROM `catalog_meta` WHERE `id` = 1 AND `suppress_triggers` = 1) BEGIN
  INSERT INTO `removed_rows` (`library`, `entity_kind`, `entity_key`, `change_number`, `removed_at`)
    VALUES (
      old.`library`,
      'folder_rating',
      old.`path`,
      COALESCE((SELECT `change_number` + 1 FROM `catalog_meta` WHERE `id` = 1), 1),
      CAST(unixepoch('subsec') * 1000 AS INTEGER)
    );
END;
--> statement-breakpoint
CREATE TRIGGER `indexed_folders_tombstone` AFTER DELETE ON `indexed_folders`
  WHEN EXISTS (SELECT 1 FROM `libraries` WHERE `library` = old.`library`)
    AND NOT EXISTS (SELECT 1 FROM `catalog_meta` WHERE `id` = 1 AND `suppress_triggers` = 1) BEGIN
  INSERT INTO `removed_rows` (`library`, `entity_kind`, `entity_key`, `change_number`, `removed_at`)
    VALUES (
      old.`library`,
      'indexed_folder',
      old.`directory_id`,
      COALESCE((SELECT `change_number` + 1 FROM `catalog_meta` WHERE `id` = 1), 1),
      CAST(unixepoch('subsec') * 1000 AS INTEGER)
    );
END;
