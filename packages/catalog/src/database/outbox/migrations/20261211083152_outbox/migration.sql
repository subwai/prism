CREATE TABLE `adds` (
	`add` integer PRIMARY KEY AUTOINCREMENT,
	`op_id` text NOT NULL UNIQUE,
	`folder_path` text NOT NULL,
	`name` text NOT NULL,
	`kind` integer NOT NULL,
	`size` integer NOT NULL,
	`modified_ms` real NOT NULL,
	`content_hash` text NOT NULL,
	`local_path` text NOT NULL,
	`confirmed_epoch` text,
	`confirmed_change_number` integer
);
--> statement-breakpoint
CREATE TABLE `device` (
	`id` integer PRIMARY KEY,
	`device_id` text NOT NULL,
	`last_sequence` integer NOT NULL,
	`clock_wall_time_ms` integer NOT NULL,
	`clock_counter` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `note_entries` (
	`sequence` integer NOT NULL,
	`folder_path` text NOT NULL,
	`name` text NOT NULL,
	`entry_kind` integer,
	`kind` text NOT NULL,
	`rating` integer,
	`new_name` text,
	CONSTRAINT `note_entries_pk` PRIMARY KEY(`sequence`, `folder_path`, `name`)
);
--> statement-breakpoint
CREATE TABLE `notes` (
	`sequence` integer PRIMARY KEY,
	`op_id` text NOT NULL UNIQUE,
	`note_json` text NOT NULL,
	`signature` text NOT NULL,
	`signer_key` text NOT NULL,
	`confirmed_epoch` text,
	`confirmed_change_number` integer
);
--> statement-breakpoint
CREATE INDEX `adds_place` ON `adds` (`folder_path`,`name`);--> statement-breakpoint
CREATE INDEX `adds_confirmed` ON `adds` (`add`) WHERE "adds"."confirmed_change_number" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `note_entries_place` ON `note_entries` (`folder_path`,`name`,`sequence`);--> statement-breakpoint
CREATE INDEX `note_entries_kind` ON `note_entries` (`kind`,`sequence`);--> statement-breakpoint
CREATE INDEX `note_entries_trashed_folders` ON `note_entries` (`sequence`) WHERE "note_entries"."kind" = 'trash' AND "note_entries"."entry_kind" = 0;--> statement-breakpoint
CREATE INDEX `note_entries_renamed_folders` ON `note_entries` (`sequence`) WHERE "note_entries"."kind" = 'name' AND "note_entries"."entry_kind" = 0;--> statement-breakpoint
CREATE INDEX `notes_unconfirmed` ON `notes` (`sequence`) WHERE "notes"."confirmed_change_number" IS NULL;--> statement-breakpoint
CREATE INDEX `notes_confirmed` ON `notes` (`sequence`) WHERE "notes"."confirmed_change_number" IS NOT NULL;