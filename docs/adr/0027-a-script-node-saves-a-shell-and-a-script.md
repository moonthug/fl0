# A script or gate Node saves a shell and a script

A script or gate Node's command was an argv list, `cmd`. To use a Run value in a shell script you wrote `"$1"` in the script and put `{{…}}` in a later argument: safe, but hard to read and write. Such a Node now saves a **shell and a script**:

```diff
- "cmd": ["sh", "-c", "git push origin \"$1\"", "sh", "{{run.branch}}"]
+ "shell": "sh",
+ "script": "git push origin {{run.branch}}"
```

- `shell` is `sh`, `bash`, `node` or `ts`.
- `ts` runs as `node --input-type=module-typescript -e`: Node 24 strips the types and runs the script as an ES module, so `import` and top-level `await` work. It strips types only, so `enum` and `namespace` aren't supported, and nothing type-checks the script.
- `cmd` stays for a program run with no shell, such as `["pnpm", "turbo", "run", "test"]`. A Node has `shell` and `script`, or `cmd`, never both, and validation says so.

## Values are passed as arguments, never as code

The engine runs a command without a shell and fills in each argument on its own, so a ticket title such as `$(rm -rf ~)` can't run. That stays true. At run time `scriptArgv` in `@fl0/graph` turns `shell` and `script` into an argv: each distinct `{{ref}}` becomes one argument, and the script reads it.

| shell | script | argv the engine runs |
| --- | --- | --- |
| sh / bash | `git push origin {{run.branch}}` | `sh -c 'git push origin "$1"' sh <branch>` |
| node | `console.log({{trigger.title}})` | `node -e 'console.log(process.argv[1])' <title>` |
| ts | `const t: string = {{trigger.title}}` | `node --input-type=module-typescript -e 'const t: string = process.argv[1]' -- <title>` |

The `{{ref}}` stays in the argv and the engine's per-argument render fills it in, so a value never enters the script text. In sh, a `{{…}}` becomes `"$n"` outside quotes, `$n` inside double quotes, and `'"$n"'` inside single quotes, so it stays one word wherever it sits. A ref used twice is one argument. `$0` is the shell's name, as before. Node reads options after `-e`, so `ts` puts `--` before its values, and a title such as `--version` reaches the script instead of Node. The engine, the canvas and the tests share the one function.

Putting values into the script text, quoted, was rejected: one quoting slip runs the value as code, and the argv route already works.

## Old commands migrate only when they read back exactly

A migration under [ADR 0014](0014-a-flow-records-its-format-and-migrates-on-load.md) rewrites `[sh|bash, "-c", script, shell, ...values]` and `[node, "-e", script, ...values]` when every value is a single `{{ref}}` and each `$n` (or `process.argv[n]`) reads one of them. It keeps `cmd` for anything else: a literal or mixed value, a `$n` bare or in single quotes, `$10`, `$@`, `shift`, another flag, or a `$0` that isn't the shell. A bare `$n` stays too, as `"$n"` would stop it splitting on spaces. Before it accepts a result, it checks that `scriptArgv` gives the old argv, renumbered. A command left as it was is better than one that changes what it does. `flows/` migrates on load and is rewritten only when a person saves it. `ts` came after this migration shipped and the migration is unchanged, so a `node --input-type=module-typescript` cmd stays cmd. The Inspector reads one back as `ts` through `readScript`, which lives outside the migration, when a person switches to it.
