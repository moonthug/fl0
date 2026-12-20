CREATE TABLE `watcher_lines` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`at` integer NOT NULL,
	`level` text NOT NULL,
	`kind` text NOT NULL,
	`flow_id` text,
	`trigger` text,
	`ticket` text,
	`run_id` text,
	`reason` text,
	`message` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `watcher_lines_at` ON `watcher_lines` (`at`);--> statement-breakpoint
CREATE UNIQUE INDEX `watcher_lines_once` ON `watcher_lines` (`flow_id`,`trigger`,`ticket`,`reason`);