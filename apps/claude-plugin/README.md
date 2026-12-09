# fl0 Claude Code plugin

The remote control for a running fl0 server. Planned parts:

- An MCP server with tools `list_flows`, `start_run`, `get_run`, `answer` and `save_flow`, each a call to the server's REST API.
- Commands: `/fl0 run <flow>`, `/fl0 status`, `/fl0 answer <run> <text>`.
- A `draw-flow` skill: describe a flow in words, and Claude writes and validates the graph.

Nothing here runs a flow itself: the server's engine does.
