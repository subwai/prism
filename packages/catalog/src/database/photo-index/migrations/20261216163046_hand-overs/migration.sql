CREATE TABLE `hand_overs` (
	`library` integer PRIMARY KEY,
	`hand_over_id` text NOT NULL,
	`resume_from` text NOT NULL,
	`finished_ms` integer,
	`kept_ms` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `handed_over_files` (
	`library` integer NOT NULL,
	`path` text NOT NULL,
	`size` integer NOT NULL,
	`modified_ms` real NOT NULL,
	`details_format` integer NOT NULL,
	`exif` text NOT NULL,
	`thumbnail_key` text,
	CONSTRAINT `handed_over_files_pk` PRIMARY KEY(`library`, `path`)
);
