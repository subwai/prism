CREATE TABLE `host_identity` (
	`id` integer PRIMARY KEY,
	`host_id` text NOT NULL,
	`name` text NOT NULL,
	`private_key_pem` text NOT NULL,
	`certificate_pem` text NOT NULL,
	`spki_fingerprint` text NOT NULL,
	`library_root_path` text,
	`library_id` text,
	`role` text DEFAULT 'read-only' NOT NULL
);
--> statement-breakpoint
CREATE TABLE `paired_devices` (
	`device_id` text PRIMARY KEY,
	`name` text NOT NULL,
	`public_key_fingerprint` text NOT NULL UNIQUE,
	`role` text NOT NULL,
	`paired_at_ms` integer NOT NULL,
	`last_seen_at_ms` integer,
	`revoked_at_ms` integer
);
