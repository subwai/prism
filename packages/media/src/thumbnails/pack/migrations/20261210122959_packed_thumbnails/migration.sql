CREATE TABLE `packed_thumbnails` (
	`key` text PRIMARY KEY,
	`pack_id` integer NOT NULL,
	`offset` integer NOT NULL,
	`length` integer NOT NULL
) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE `packs` (
	`id` integer PRIMARY KEY,
	`byte_length` integer NOT NULL,
	`live_bytes` integer NOT NULL,
	`live_count` integer NOT NULL,
	`sealed` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `packed_thumbnails_pack` ON `packed_thumbnails` (`pack_id`,`offset`);--> statement-breakpoint
CREATE INDEX `packs_sealed` ON `packs` (`sealed`,`id`);