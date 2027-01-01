CREATE TABLE `run_dismissals` (
	`run_id` text PRIMARY KEY NOT NULL,
	`finished_at` text NOT NULL,
	`by` text NOT NULL,
	`at` text NOT NULL
);
--> statement-breakpoint
-- Runs that failed, or stopped on their budget, before Needs you shipped are dismissed here, so they don't all need someone at once.
INSERT INTO `run_dismissals` (`run_id`, `finished_at`, `by`, `at`) SELECT `id`, `finished_at`, 'fl0', strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM `runs` WHERE `status` IN ('failed', 'stopped') AND `parent` IS NULL AND `finished_at` IS NOT NULL;
