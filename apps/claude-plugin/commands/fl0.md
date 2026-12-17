---
description: Start fl0 for this folder, start a Run of a fl0 Flow, follow it, or answer the question it waits on
argument-hint: up [--host] | down | run <flow> [key=value…] | status [run] | answer <run> <text>
---

Remote-control fl0 through the fl0 MCP server's tools. The arguments are: $ARGUMENTS

The first argument is the subcommand: `up`, `down`, `run`, `status` or `answer`. Follow the section below that matches it, reading the arguments after it as that section says. If it is missing or is none of the five, show the five forms below and stop.

If a tool returns an error, show its message as it is and stop.

## `up [--host]`

Start fl0's server and canvas for this folder. Call the `up` tool, with `network` set to true when the argument `--host` is given, then show the addresses it returns. It is safe when fl0 is already up.

`--host` opens the canvas to other machines, such as over a VPN. Pass it on only when it was typed, and repeat the tool's warning that anyone who can reach those addresses can start Runs on this machine.

## `down`

Stop them.

1. Call `get_run` with no id. If any Run is `running`, say which, warn that stopping fl0 stops it too, and ask before going on. If the tool says fl0 isn't running, go on.
2. Call the `down` tool and say what it returned.

## `run <flow> [key=value…]`

Start a Run of a Flow.

1. The first argument names the Flow. If it is missing, or is not the id of a Flow, call the `list_flows` tool: use the Flow whose id or name it clearly means, and otherwise show the list and ask which one.
2. Any `key=value` arguments after it are the Run's trigger data: build one object from them.
3. Call the `start_run` tool with the Flow's id, and the trigger if there is one.
4. Report the Run's id. Then call `get_run` once with it and say in a line what the Run is doing; if a Node is already waiting, show its question and how to answer it: `/fl0 answer <run> <text>`.

## `status [run]`

Say what Runs are doing.

- With a Run id, call the `get_run` tool with it.
- With no argument, call `get_run` with no id to list the latest Runs, then call it again for each Run that is `running` or `waiting`.

For each Run say, in a few lines:

- its id, its Flow and its status;
- if it is running, the Node it last started;
- if it is waiting, each waiting Node's id, its question and its options, and how to answer it: `/fl0 answer <run> <text>`;
- if it has finished, how it ended, with the reason and the Node that failed when it did not succeed.

Do not print the raw events.

## `answer <run> <text>`

Answer the human Node a Run is waiting on. The first argument is the Run's id; everything after it is the answer, word for word.

1. Call `get_run` with the Run's id to find the Nodes that wait.
2. If no Node waits, say so, with the Run's status, and stop. If more than one waits, show each one's id and question, ask which one the answer is for, and stop.
3. Shape the answer to the waiting Node's options: plain text when it has none; the matching choice when it gives choices; an object of field name to value when it asks a form (read `name=value` pairs from the text). If the text does not fit the options, show them and ask again rather than guess.
4. Call the `answer` tool with the Run's id, the Node's id and the answer.
5. Call `get_run` once more and say in a line where the Run is now.
