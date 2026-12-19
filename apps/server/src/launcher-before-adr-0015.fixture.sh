#!/bin/sh
# Runs the pinned fl0 release (ADR 0001). Written by `pnpm fl0 release`; reinstalling rewrites it.
[ -n "$FL0_HOME" ] || FL0_HOME='__HOME__'
# The nearest folder up from here with a .fl0/server.json. The shared repo keeps the shared database, which its watcher
# uses, and a release is always cut from the shared repo.
configured=
if [ -z "$FL0_REPO$FL0_DB" ] && [ "$1" != release ]; then
  at=$(pwd -P)
  while [ "$at" != / ]; do
    if [ -f "$at/fl0.yaml" ]; then
      # A folder with a fl0.yaml says where its things are itself, so nothing here is set for it.
      configured=1
      break
    fi
    [ "$at" -ef '__REPO__' ] && break
    if [ -f "$at/.fl0/server.json" ]; then
      FL0_REPO="$at"
      FL0_DB="$at/.fl0/fl0.db"
      FL0_FLOWS="$at/.fl0/flows"
      FL0_WORKTREES="$at/.fl0/worktrees"
      export FL0_FLOWS FL0_WORKTREES
      break
    fi
    at=$(/usr/bin/dirname "$at")
  done
fi
if [ -z "$configured" ]; then
  [ -n "$FL0_REPO" ] || FL0_REPO='__REPO__'
  [ -n "$FL0_DB" ] || FL0_DB='__HOME__/fl0.db'
  export FL0_REPO FL0_DB
fi
FL0_CWD="$PWD"
export FL0_HOME FL0_CWD
# A pnpm script and tsx find node, and the GitHub Adapter gh, through PATH; /usr/bin:/bin keeps git and sh under `env -i`.
PATH='/bin':'/bin':'/bin':"${PATH:-/usr/bin:/bin}"
export PATH
# Claude Code finds its login through USER and LOGNAME, which `env -i` drops.
[ -n "$USER" ] || USER=$(/usr/bin/id -un)
[ -n "$LOGNAME" ] || LOGNAME="$USER"
export USER LOGNAME
# FL0_GITHUB_ACCOUNT and the GitHub App's FL0_GITHUB_APP_* reach fl0 through the inherited env, so nothing here may unset them.
exec '/bin/pnpm' --silent --dir '__HOME__/current' fl0 "$@"
