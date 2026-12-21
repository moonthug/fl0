DROP TABLE `runs`;--> statement-breakpoint
CREATE TABLE `runs` (
	`id` text PRIMARY KEY NOT NULL,
	`started_seq` integer NOT NULL,
	`flow_id` text NOT NULL,
	`flow_version` integer NOT NULL,
	`flow_hash` text,
	`subject` text,
	`parent` text,
	`status` text NOT NULL,
	`started_at` text NOT NULL,
	`finished_at` text,
	`reason` text,
	`overspent_usd` real,
	`cost_usd` real,
	`spent_usd` real DEFAULT 0 NOT NULL,
	`budget_usd` real
);--> statement-breakpoint
CREATE INDEX `runs_started_seq` ON `runs` (`started_seq`);--> statement-breakpoint
CREATE INDEX `runs_flow_started_seq` ON `runs` (`flow_id`,`started_seq`);--> statement-breakpoint
CREATE TABLE `runs_seen` (
	`id` integer PRIMARY KEY NOT NULL,
	`seq` integer NOT NULL
);--> statement-breakpoint
-- Fills the list once from the events (ADR 0020), as rebuildRuns does; subject is set after migrating, by fillRunSubjects, as it is runSubject in TypeScript.
INSERT OR IGNORE INTO `runs` (`id`, `started_seq`, `flow_id`, `flow_version`, `flow_hash`, `parent`, `status`, `started_at`, `finished_at`, `reason`, `overspent_usd`, `cost_usd`, `spent_usd`, `budget_usd`)
SELECT
	s.run_id,
	s.seq,
	json_extract(s.payload, '$.flowId'),
	json_extract(s.payload, '$.flowVersion'),
	json_extract(s.payload, '$.flowHash'),
	json(json_extract(s.payload, '$.parent')),
	coalesce(json_extract(f.payload, '$.status'), CASE WHEN (SELECT l.kind FROM events l WHERE l.run_id = s.run_id ORDER BY l.seq DESC LIMIT 1) IN ('run.waiting', 'node.waiting') THEN 'waiting' ELSE 'running' END),
	s.at,
	f.at,
	json_extract(f.payload, '$.reason'),
	json_extract(f.payload, '$.overspentUsd'),
	(SELECT sum(coalesce(json_extract(c.payload, '$.costUsd'), 0)) FROM events c WHERE c.run_id = s.run_id AND c.kind IN ('node.finished', 'node.failed', 'node.retrying')),
	(SELECT coalesce(sum(json_extract(c.payload, '$.costUsd')), 0) FROM events c WHERE c.run_id = s.run_id AND c.kind IN ('run.started', 'node.finished', 'node.failed', 'node.retrying')),
	(SELECT json_extract(b.payload, '$.budgetUsd') FROM events b WHERE b.run_id = s.run_id AND b.kind = 'run.limits' AND json_extract(b.payload, '$.budgetUsd') IS NOT NULL ORDER BY b.seq DESC LIMIT 1)
FROM events s
-- A retried Run is going again until it finishes again (ADR 0015).
LEFT JOIN events f ON f.seq = (
	SELECT max(e.seq) FROM events e WHERE e.run_id = s.run_id AND e.kind = 'run.finished'
	AND e.seq > coalesce((SELECT max(r.seq) FROM events r WHERE r.run_id = s.run_id AND r.kind = 'run.retried'), 0)
)
WHERE s.kind = 'run.started'
ORDER BY s.seq;--> statement-breakpoint
INSERT INTO `runs_seen` (`id`, `seq`) SELECT 1, coalesce(max(`seq`), 0) FROM `events`;
