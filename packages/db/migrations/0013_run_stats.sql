CREATE TABLE `run_nodes` (
	`run_id` text NOT NULL,
	`node_id` text NOT NULL,
	`cost_usd` real DEFAULT 0 NOT NULL,
	`time_ms` integer DEFAULT 0 NOT NULL,
	`failures` integer DEFAULT 0 NOT NULL,
	`started_at` integer,
	PRIMARY KEY(`run_id`, `node_id`)
);
--> statement-breakpoint
ALTER TABLE `runs` ADD `waiting_ms` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `runs` ADD `waiting_since` integer;--> statement-breakpoint
ALTER TABLE `runs` ADD `reworked` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `runs` ADD `tokens_input` integer;--> statement-breakpoint
ALTER TABLE `runs` ADD `tokens_output` integer;--> statement-breakpoint
ALTER TABLE `runs` ADD `tokens_cache_read` integer;--> statement-breakpoint
ALTER TABLE `runs` ADD `tokens_cache_write` integer;--> statement-breakpoint
CREATE INDEX `runs_started_at` ON `runs` (`started_at`);--> statement-breakpoint
CREATE INDEX `runs_flow_started_at` ON `runs` (`flow_id`,`started_at`);--> statement-breakpoint
-- Forgets the runs table's mark, so openDb rebuilds runs and run_nodes from the events with the stats above (ADR 0020).
DELETE FROM `runs_seen`;