# upstream-read-nudge

PreToolUse Read/Bash hook (reminder, NOT a block) that fires when a tool call
would pull the CONTENT of a pinned `upstream/` reference tree into context and
no recent user turn has named a porting task.

## Why

`**/upstream/` sits in the root `.gitignore`, so `rg`, Grep, and Glob skip the
tree by default. A direct Read, or an `rg --no-ignore`, walks straight in. A
vendored upstream is a large body of someone else's code, and everything read
from it is paid for again on every later turn of the session.

Porting from an upstream is a sanctioned workflow. This hook exists to make the
read deliberate, never to stop it, so it emits one line and exits 0.

## What it surfaces

| Tool call                                | Nudge? |
| ---------------------------------------- | ------ |
| `Read upstream/example-lib/src/main.rs`  | yes    |
| `cat upstream/example-lib/README.md`     | yes    |
| `rg 'fn parse' upstream/example-lib`     | yes    |
| `cd upstream/example-lib && rg 'fn'`     | yes    |
| `rg -l 'fn parse' upstream/example-lib`  | no     |
| `ls upstream/example-lib`                | no     |
| `Read src/parser.mts`                    | no     |
| any of the above, after "port the X fix" | no     |

## Neighbours

`no-upstream-edit-guard` and `upstream-is-read-only-guard` block WRITES under
`upstream/`. `no-copyleft-source-read` blocks content reads for the copyleft
roster only. This nudge is the only surface that speaks to a read of a
permissively-licensed upstream, and it never blocks.

See `docs/vowen/agents.md/upstream-references.md`.
