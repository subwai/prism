CREATE TABLE `entry_adjustments` (
	`entry` integer PRIMARY KEY,
	`library` integer NOT NULL,
	`source` text NOT NULL,
	`sidecar_name` text,
	`sidecar_size` integer,
	`sidecar_modified_ms` real,
	`sidecar_inode` text,
	`read_state` integer DEFAULT 0 NOT NULL,
	`adjustments_hash` text,
	`adjustments_json` text,
	`has_unsupported` integer DEFAULT 0 NOT NULL,
	`change_number` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE `entries` ADD `adjustments_hash` text;--> statement-breakpoint
CREATE INDEX `entry_adjustments_unread` ON `entry_adjustments` (`library`,`entry`) WHERE "entry_adjustments"."read_state" = 0;--> statement-breakpoint
CREATE INDEX `entry_adjustments_change` ON `entry_adjustments` (`library`,`change_number`,`entry`);