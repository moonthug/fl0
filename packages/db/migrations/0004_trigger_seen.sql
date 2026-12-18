CREATE TABLE `trigger_seen` (
	`scope` text NOT NULL,
	`key` text NOT NULL,
	`seen_at` text NOT NULL,
	PRIMARY KEY(`scope`, `key`)
);
