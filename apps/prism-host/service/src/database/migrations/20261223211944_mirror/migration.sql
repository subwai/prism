CREATE TABLE `mirror_mass_changes` (
	`sequence` integer PRIMARY KEY,
	`recorded_at_ms` integer NOT NULL,
	`deleted_files` integer NOT NULL,
	`rewritten_files` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `mirror_progress` (
	`id` integer PRIMARY KEY,
	`last_sequence` integer,
	`last_hash` text,
	`last_epoch` integer,
	`approved_through_sequence` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `missing_files` (
	`path` text PRIMARY KEY,
	`size_bytes` integer NOT NULL,
	`modified_ms` real NOT NULL,
	`content_hash` text,
	`logged_sequence` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `mirror_mass_changes_recorded_at` ON `mirror_mass_changes` (`recorded_at_ms`);--> statement-breakpoint
CREATE INDEX `missing_files_logged` ON `missing_files` (`logged_sequence`,`path`);