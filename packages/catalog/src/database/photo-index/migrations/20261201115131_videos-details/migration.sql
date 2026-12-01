-- Videos' details are read too, as their ratings are kept in their files like photos'. Every
-- video's row is still unread, as the details reader never read one, so the new indexes hold
-- them at once and the details reader reads each once. SQLite cannot change an index's
-- condition or a trigger, so each is made again.
DROP INDEX `entries_unread`;--> statement-breakpoint
CREATE INDEX `entries_unread` ON `entries` (`library`,`entry`) WHERE "entries"."kind" IN (1, 2) AND "entries"."exif_read" = 0;--> statement-breakpoint
DROP INDEX `entries_unreadable`;--> statement-breakpoint
CREATE INDEX `entries_unreadable` ON `entries` (`library`) WHERE "entries"."kind" IN (1, 2) AND "entries"."exif_read" = 2;--> statement-breakpoint
DROP TRIGGER `entries_details_removed`;--> statement-breakpoint
CREATE TRIGGER `entries_details_removed` AFTER DELETE ON `entries`
  WHEN old.`kind` IN (1, 2) AND old.`exif_read` = 1 AND old.`exif` IS NOT NULL
    AND old.`inode` IS NOT NULL AND old.`inode` <> '0'
    AND old.`size` IS NOT NULL AND old.`modified_ms` IS NOT NULL
    AND EXISTS (SELECT 1 FROM `libraries` WHERE `library` = old.`library`) BEGIN
  INSERT OR REPLACE INTO `removed_details`
    VALUES (old.`inode`, old.`size`, old.`modified_ms`, old.`exif`,
      CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
