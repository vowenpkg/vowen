# peer-claim-nudge

PreToolUse (Edit / Write / NotebookEdit) hook. Notifies - never blocks - when
the write target is a path a live peer session holds through the vowen MCP's
`claim_paths` tool.

## When it fires

The target path resolves to a claim owner (`_shared/claims.mts`'s `ownerOf`)
in state `held-by-peer`: another actor's claim covers the path, that actor is
still live (pid alive, within the TTL), and it isn't this session's own claim.

`free`, `held-by-self`, and `abandoned` are all silent - editing an unclaimed
path, your own claimed path, or a claim left behind by a session that's gone
all pass through with no notice.

## Why

The path-claim store (`claims.mts`) existed only as an MCP-tool surface:
`claim_paths` / `who_owns` / `list_claims` / `handoff_paths` all read and
write it, but nothing checked it before a plain Edit or Write landed. A
session that claims a directory gets no protection from a peer who never
thought to ask - the claim was a record nobody consulted at the one moment it
mattered. This hook reads the same store at the write itself.

## Identity

Self-claims are recognized through the same actor-id anchor the MCP server's
`claimContext()` uses: `CLAUDE_CODE_MESSAGING_SOCKET`, then
`CLAUDE_PROJECT_DIR`, then the repo root, hashed by `computeActorId`. A claim
made through `claim_paths` and this hook's notion of "self" always agree.

## What it says

Names the peer, their label or their actor id, and their claim note
verbatim, then points at `who_owns` / `list_claims` to confirm before
proceeding, or `handoff_paths` if the work should move over instead.

## No bypass

A nudge never blocks the tool call, so there is nothing to bypass.
