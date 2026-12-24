-- The log's entries no longer hold hashes, and the ones written before can't be read any more. So
-- they go, and with them the changes that still waited to be hashed and logged.
DELETE FROM `operations`;--> statement-breakpoint
UPDATE `operation_log_head` SET `kept_bytes` = 0;--> statement-breakpoint
-- A primary skips a number, so no change is missed: each mirror that asks for the next entry hears
-- that it is gone, and compares itself with all the primary holds. A host that has handed the
-- primary over keeps its number, as the signed handover names it as the log's last.
INSERT INTO `operation_log_head` (`id`, `last_sequence`, `last_hash`, `kept_bytes`)
SELECT 1, 1, `record_hash`, 0 FROM `primary_records`
WHERE EXISTS (SELECT 1 FROM `host_identity` WHERE `role` = 'primary')
ORDER BY `primary_number` DESC LIMIT 1
ON CONFLICT (`id`) DO UPDATE SET `last_sequence` = `last_sequence` + 1;--> statement-breakpoint
DROP INDEX `pending_operations_ready_at`;--> statement-breakpoint
DROP TABLE `file_contents`;--> statement-breakpoint
DROP TABLE `pending_operations`;--> statement-breakpoint
ALTER TABLE `missing_files` DROP COLUMN `content_hash`;--> statement-breakpoint
ALTER TABLE `operations` DROP COLUMN `entry_hash`;
