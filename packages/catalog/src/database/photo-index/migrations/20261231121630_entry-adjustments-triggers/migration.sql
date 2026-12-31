-- Cascade-delete `entry_adjustments` when an `entries` row is deleted, and record tombstones
-- when an `entry_adjustments` row is deleted directly while its entry still exists.
DROP TRIGGER `entries_deleted`;
--> statement-breakpoint
CREATE TRIGGER `entries_deleted` AFTER DELETE ON `entries`
  WHEN NOT EXISTS (SELECT 1 FROM `catalog_meta` WHERE `id` = 1 AND `suppress_triggers` = 1) BEGIN
  DELETE FROM `entry_tags` WHERE `entry` = old.`entry`;
  DELETE FROM `entry_adjustments` WHERE `entry` = old.`entry`;
END;
--> statement-breakpoint
CREATE TRIGGER `entry_adjustments_tombstone` AFTER DELETE ON `entry_adjustments`
  WHEN EXISTS (SELECT 1 FROM `libraries` WHERE `library` = old.`library`)
    AND EXISTS (SELECT 1 FROM `entries` WHERE `entry` = old.`entry`)
    AND NOT EXISTS (SELECT 1 FROM `catalog_meta` WHERE `id` = 1 AND `suppress_triggers` = 1) BEGIN
  INSERT INTO `removed_rows` (`library`, `entity_kind`, `entity_key`, `change_number`, `removed_at`)
    VALUES (
      old.`library`,
      'entry_adjustment',
      CAST(old.`entry` AS TEXT),
      COALESCE((SELECT `change_number` + 1 FROM `catalog_meta` WHERE `id` = 1), 1),
      CAST(unixepoch('subsec') * 1000 AS INTEGER)
    );
END;
