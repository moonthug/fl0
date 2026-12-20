CREATE TABLE `run_changes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`run_id` text NOT NULL,
	`budget_usd` real,
	`nodes` text,
	`by` text NOT NULL,
	`at` text NOT NULL,
	`taken_at` text
);
