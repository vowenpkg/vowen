#!/bin/sh
# Launch a Node-based MCP server with a node the SPAWNER can actually find.
#
# STAYS .sh, NOT .mts — and this file is the clearest case in the keel. Its
# entire job is LOCATING node for a spawner that cannot find one. Writing it in
# TypeScript would require the interpreter it exists to resolve.
#
# THE FAILURE THIS FIXES, MEASURED. `.mcp.json` used to name `node` directly for
# the fff, keel and janus-multi servers, and all three showed "Failed" in
# OpenCode while the sh-launched servers beside them connected. Each one starts
# and completes an MCP handshake when run by hand, so the servers were never the
# problem: `node` was simply not on the PATH the host used to spawn them.
#
# WHY PATH IS NOT ENOUGH HERE. fnm puts a PER-SHELL directory on PATH —
# ~/.local/state/fnm_multishells/<pid>_<timestamp>/bin — which exists only for
# the shell that created it. A background service inherits neither that entry
# nor, in a minimal environment, any node at all. Capturing the multishell path
# into config would break the moment the shell that made it exits.
#
# fnm's `aliases/default` symlink is the stable equivalent and is preferred over
# whatever PATH offers. A Homebrew node is the last resort on purpose: it is
# frequently an older major, and these servers are `.mts` files that need a Node
# new enough to strip types natively.
#
# Usage: sh .config/vowen/mcp/launch-node.sh <server.mts> [args...]
set -eu

SERVER=${1:?usage: launch-node.sh <server.mts> [args...]}
shift

# Resolve the repo root from this script's location, so the server path may be
# repo-relative regardless of the spawner's working directory.
DIR=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
REPO_ROOT=$(CDPATH='' cd -- "$DIR/../../.." && pwd)

find_node() {
  for candidate in \
    "${FNM_DIR:-$HOME/.local/share/fnm}/aliases/default/bin/node" \
    "$HOME/.local/share/fnm/aliases/default/bin/node" \
    "$HOME/.fnm/aliases/default/bin/node" \
    "$HOME/.volta/bin/node" \
    /opt/homebrew/bin/node \
    /usr/local/bin/node
  do
    if [ -x "$candidate" ]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  # PATH last: inside a terminal it resolves to fnm's per-shell shim, which is
  # correct there and simply absent everywhere else.
  if command -v node >/dev/null 2>&1; then
    command -v node
    return 0
  fi
  return 1
}

NODE=$(find_node) || {
  # Diagnostics go to stderr: an MCP client reads stdout as protocol, so a
  # message there would corrupt the stream rather than explain the failure.
  echo "launch-node: no usable node found." >&2
  echo "  Where: fnm default alias, volta, Homebrew, then PATH." >&2
  echo "  Saw: none executable; wanted a Node that can run .mts directly." >&2
  echo "  Fix: install Node via fnm and run \`fnm default <version>\`." >&2
  exit 1
}

case "$SERVER" in
  /*) SERVER_PATH=$SERVER ;;
  *) SERVER_PATH=$REPO_ROOT/$SERVER ;;
esac

exec "$NODE" "$SERVER_PATH" "$@"
