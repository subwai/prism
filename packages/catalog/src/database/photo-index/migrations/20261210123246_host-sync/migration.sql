CREATE TABLE `catalog_meta` (
	`id` integer PRIMARY KEY,
	`epoch` text NOT NULL,
	`change_number` integer DEFAULT 0 NOT NULL,
	`min_retained_change_number` integer DEFAULT 0 NOT NULL,
	`schema_version` integer DEFAULT 1 NOT NULL,
	`suppress_triggers` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `folder_ratings` (
	`library` integer NOT NULL,
	`path` text NOT NULL,
	`rating` integer NOT NULL,
	`rated_ms` integer NOT NULL,
	`change_number` integer DEFAULT 0 NOT NULL,
	CONSTRAINT `folder_ratings_pk` PRIMARY KEY(`library`, `path`)
);
--> statement-breakpoint
CREATE TABLE `removed_rows` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`library` integer NOT NULL,
	`entity_kind` text NOT NULL,
	`entity_key` text NOT NULL,
	`change_number` integer NOT NULL,
	`removed_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `entries` ADD `change_number` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `entries` ADD `details_only` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `entry_tags` ADD `change_number` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `folders` ADD `change_number` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `indexed_folders` ADD `change_number` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `libraries` ADD `change_number` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX `entries_change` ON `entries` (`library`,`change_number`,`entry`);--> statement-breakpoint
CREATE INDEX `entry_tags_change` ON `entry_tags` (`library`,`change_number`,`entry`,`tag`);--> statement-breakpoint
CREATE INDEX `folder_ratings_change` ON `folder_ratings` (`library`,`change_number`,`path`);--> statement-breakpoint
CREATE INDEX `folders_change` ON `folders` (`library`,`change_number`,`folder`);--> statement-breakpoint
CREATE INDEX `indexed_folders_change` ON `indexed_folders` (`library`,`change_number`,`directory_id`);--> statement-breakpoint
CREATE INDEX `removed_rows_change` ON `removed_rows` (`library`,`change_number`,`id`);--> statement-breakpoint
CREATE INDEX `removed_rows_removed_at` ON `removed_rows` (`removed_at`);