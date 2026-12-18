CREATE TABLE `run_flows` (
	`run_id` text PRIMARY KEY NOT NULL,
	`graph` text NOT NULL
);
--> statement-breakpoint
DELETE FROM `flows` WHERE rowid NOT IN (SELECT min(rowid) FROM `flows` GROUP BY `id`, `version`);
--> statement-breakpoint
CREATE UNIQUE INDEX `flows_id_version` ON `flows` (`id`,`version`);