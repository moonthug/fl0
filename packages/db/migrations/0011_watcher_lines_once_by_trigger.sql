DROP INDEX `watcher_lines_once`;--> statement-breakpoint
CREATE UNIQUE INDEX `watcher_lines_once` ON `watcher_lines` (`flow_id`,`trigger`,`ticket`,`reason`);