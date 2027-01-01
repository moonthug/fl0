# An Edge names a Node and a Port at each end

An Edge used to be flat: `from` and `to` were Node ids, and `port` was the one it left on ([ADR 0009](0009-edges-leave-on-ports.md)). The name didn't say which end it belonged to, and there was nowhere to say how an Edge arrives.

## Decision

- **`from` and `to` are objects, each with a `node` and a `port`.** Both ports are required, so nothing has to work out a default when it reads an Edge.

  ```diff
  -{ "id": "gates-pass", "from": "gates", "port": "pass", "to": "publish" }
  +{ "id": "gates-pass", "from": { "node": "gates", "port": "pass" }, "to": { "node": "publish", "port": "in" } }
  ```

- **Every Node has one in Port, `in`, except a trigger**, which starts a Run and so has no way in. An End has `in`, though it has no way out. `inPortsOf` gives them, and validation refuses any other.
- **The run's error Edge leaves from `{ "node": "run", "port": "error" }`.**
- **There is no migration, and `format` stays 3**, an exception to [ADR 0014](0014-a-flow-records-its-format-and-migrates-on-load.md). Nobody else ran fl0 when this changed, so the Flow files were converted with the code. A flat Edge is refused.

## Considered Options

- **Add `toPort` beside `port`.** Rejected: it keeps one port unlabelled, and each new fact about an end would need another prefixed field.
- **Leave `to.port` out until a Node has two ways in.** Rejected: every reader would then have to fill it in.

## Consequences

- A Node type can gain a second in Port without changing the shape of an Edge.
- The migrations from formats 1 and 2 still run, but leave flat Edges, so a Flow that old no longer loads.
