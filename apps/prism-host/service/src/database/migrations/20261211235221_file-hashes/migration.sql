CREATE TABLE `file_hashes` (
	`file_id` text PRIMARY KEY,
	`size_bytes` integer NOT NULL,
	`modified_ms` real NOT NULL,
	`content_hash` text NOT NULL
);
