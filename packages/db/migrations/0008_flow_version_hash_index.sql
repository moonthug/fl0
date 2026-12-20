DROP INDEX `flows_id_version`;--> statement-breakpoint
CREATE UNIQUE INDEX `flows_id_version_hash` ON `flows` (`id`,`version`,`hash`);