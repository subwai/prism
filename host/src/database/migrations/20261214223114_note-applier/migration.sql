CREATE TABLE `edited_files` (
	`path` text PRIMARY KEY,
	`op_id` text NOT NULL,
	`size_bytes` integer NOT NULL,
	`modified_ms` real NOT NULL
);
--> statement-breakpoint
CREATE TABLE `last_edits` (
	`path` text NOT NULL,
	`value` text NOT NULL,
	`clock_wall_time_ms` integer NOT NULL,
	`clock_counter` integer NOT NULL,
	`device_id` text NOT NULL,
	CONSTRAINT `last_edits_pk` PRIMARY KEY(`path`, `value`)
);
--> statement-breakpoint
CREATE TABLE `note_devices` (
	`device_id` text PRIMARY KEY,
	`last_applied_sequence` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `note_results` (
	`device_id` text NOT NULL,
	`sequence` integer NOT NULL,
	`result_json` text NOT NULL,
	CONSTRAINT `note_results_pk` PRIMARY KEY(`device_id`, `sequence`)
);
--> statement-breakpoint
CREATE TABLE `notes` (
	`op_id` text PRIMARY KEY,
	`device_id` text NOT NULL,
	`sequence` integer NOT NULL,
	`note_json` text NOT NULL,
	`signature` text NOT NULL,
	`signer_key` text NOT NULL,
	`received_at_ms` integer NOT NULL,
	`owner_decision` text,
	`apply_started` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE `writing_pause` (
	`id` integer PRIMARY KEY,
	`path` text NOT NULL,
	`since_ms` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `notes_device_sequence` ON `notes` (`device_id`,`sequence`);