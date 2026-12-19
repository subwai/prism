CREATE TABLE `file_contents` (
	`path` text PRIMARY KEY,
	`size_bytes` integer NOT NULL,
	`modified_ms` real NOT NULL,
	`content_hash` text NOT NULL,
	`block_table` blob
);
--> statement-breakpoint
CREATE TABLE `mirror_confirmations` (
	`device_id` text PRIMARY KEY,
	`confirmed_sequence` integer NOT NULL,
	`confirmed_at_ms` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `operation_log_head` (
	`id` integer PRIMARY KEY,
	`last_sequence` integer NOT NULL,
	`last_hash` text NOT NULL,
	`kept_bytes` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `operations` (
	`sequence` integer PRIMARY KEY,
	`recorded_at_ms` integer NOT NULL,
	`size_bytes` integer NOT NULL,
	`entry_text` text NOT NULL,
	`entry_hash` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `pending_operations` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`change_json` text NOT NULL,
	`ready_at_ms` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `primary_records` (
	`primary_number` integer PRIMARY KEY,
	`record_text` text NOT NULL,
	`signature` text NOT NULL,
	`signer_key` text NOT NULL,
	`record_hash` text NOT NULL
);
