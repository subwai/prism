CREATE TABLE `mirror_source` (
	`id` integer PRIMARY KEY,
	`origin` text NOT NULL,
	`host_key` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `mirror_progress` ADD `compared_at_ms` integer;