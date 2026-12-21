CREATE TABLE `flow_switches` (
	`flow_id` text PRIMARY KEY NOT NULL,
	`enabled` integer NOT NULL,
	`by` text NOT NULL,
	`at` text NOT NULL
);
