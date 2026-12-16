CREATE TABLE `set_aside_notes` (
	`op_id` text PRIMARY KEY,
	`sequence` integer NOT NULL,
	`edit_kind` text NOT NULL,
	`path` text NOT NULL,
	`reason` text NOT NULL,
	`detail` text NOT NULL,
	`set_aside_ms` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `adds_unconfirmed` ON `adds` (`add`) WHERE "adds"."confirmed_change_number" IS NULL;