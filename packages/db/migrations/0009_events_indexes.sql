CREATE INDEX `events_kind` ON `events` (`kind`);--> statement-breakpoint
CREATE INDEX `events_run_seq` ON `events` (`run_id`,`seq`);