CREATE TABLE `run_answers` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`run_id` text NOT NULL,
	`node_id` text NOT NULL,
	`answer` text NOT NULL,
	`at` text NOT NULL,
	`taken_at` text
);
--> statement-breakpoint
CREATE TABLE `run_leases` (
	`run_id` text PRIMARY KEY NOT NULL,
	`owner` text NOT NULL,
	`expires_at` integer NOT NULL
);
