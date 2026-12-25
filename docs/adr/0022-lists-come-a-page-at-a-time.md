# Lists come a page at a time

The canvas polls `/api/runs` every 3 seconds, and the endpoint sent every Run ever: 854 of them, 266 KB, in 5.9 s on a copy of fl0's own database. The version list and the Logs page grew the same way, with nothing to bound them. [ADR 0020](0020-the-runs-list-is-kept-beside-the-event-log.md) made each Run's row cheap to read, but the list was still all of them, on every poll.

## Decision

- **Every list that grows answers `{ items, next? }`**, newest first. `?limit=` sets the page size: 50 by default, at most 200. `?cursor=` takes the `next` of the page before. The last page has no `next`. This covers `GET /api/runs`, `GET /api/logs` and `GET /api/flows/:id/versions`.
- **A cursor is a key, not an offset**, so a page boundary stays put while rows arrive:
  - a Run's cursor is the seq of its `run.started`;
  - a version's cursor is its version, the time it was saved and its rowid;
  - a Logs page's cursor holds a place in each of its two lists, the Runs and the watcher lines (by time, then id).

  The cursor is opaque base64 JSON, so its key can change without breaking a client. A cursor the list didn't hand out gets a 400.
- **The store pages too.** `log.runsPage()`, `log.runsAfter()`, `versions.page()` and `lines.list({ below })` take a limit and a cursor. They read down an index (`runs_started_seq`, `runs_flow_started_seq`, the new `runs_status_started_seq`), so a page costs the same however long the history is. `log.runs()` without a limit still returns every Run, for the CLI and the watcher.
- **Polling asks only for what changed.** Each `/api/runs` page carries `since`, a token for the last event seq read *before* the page. `GET /api/runs?since=` answers the Runs with any event after that seq, which covers new Runs and changed ones, and a new token. If more than a page's worth changed, it answers `reset: true`, and the client reads its first page again.
- **The canvas keeps one shared feed** (`useRuns`). It reads the newest page plus every Run still going (`?status=running,waiting`), wherever that Run sits in the history. It then polls with `since` once for the whole page, and reads older pages on request. A Run named in the URL that no page has reached yet is read on its own (`?run=`).
- **Short, fixed lists stay whole**: the Flows, skills, catalog and channels. So do a Run's own events (`/api/runs/:id`), which the Run panel folds into the Run's state. The scorecard (`/api/flows/:id/scorecard`) stays whole too: it is a fold of the Runs with one row per graph, and `?last=` already bounds it.

## Consequences

- A client of these endpoints reads `.items`. The Claude Code plugin asks for the newest 10 Runs this way.
- A page's Runs carry spend and budget for that page's Runs only. A Run from before ADR 0018 has no hash, so it still loads its own Flow to find the budget. A deep page of such Runs costs about 95 ms per 50 on fl0's own database.
- The Logs page used to end each page at a time and pull in every entry tied with that time. Its cursor now holds an exact place in each list, so ties no longer need handling. To bound a page whose filters match little, the page reads at most 1,000 Runs; it can then come back short, with a `next`.
- A Node's attempts (`GET /api/runs/:id/nodes/:nodeId/attempts`) come whole, but each attempt's log is paged by `?cursor=`, and oldest first, since a log reads forward.
