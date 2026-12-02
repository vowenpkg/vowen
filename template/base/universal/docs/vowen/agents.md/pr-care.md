# PR care and feeding - the batch pipeline

`.vowen/scripts/github/pr/care/run.mts` is the deterministic executor for tending a
stack of open PRs: bot-feedback collection and collapse, base updates, commit
squashing, pinned-lease pushes, and CI polling. It encodes the laws below so
they are code, not session memory. Judgment stays out, per
`code-first-then-ai`: the tool never decides whether a bot finding is real,
never writes reply prose, and never resolves a rebase conflict - it reports
those for the operator or an AI pass.

For PR charts and screenshots, use [GitHub CLI attachments](github-attachments.md)
instead of committing review images or creating an asset branch.

## Subcommands

All take `--repo <owner/name>`; branch surgery also takes `--checkout <dir>`.

- `list` - my open PRs with merge state and bot-comment counts.
- `bots <n>` - bot feedback across all three surfaces (review comments,
  reviews, issue comments), classified `triage` / `duplicate` /
  `human-decision`. Exit 1 when anything needs triage.
- `reply <n> --comment-id <id> --body-file <f>` - post a thread reply. The
  prose is the caller's.
- `collapse <n> --comment-id <id> [--review-node <nid>]` - the FULL collapse
  for a handled finding: resolve the review thread AND minimize the bot's
  top-level review body. A resolved thread with an expanded summary is
  half-done.
- `collapse-duplicates <n>` - minimize staging-twin bot comments as
  DUPLICATE. The only judgment-free collapse.
- `rebase [<n> …]` - base-update every listed (default: all my open) PR by
  LOCAL rebase onto `origin/<base>` plus a pinned-lease push. Conflicts abort
  and report as skips.
- `squash <n>` - collapse the branch to ONE signed commit on
  `origin/<base>`, message = PR title. Prints the pinned-lease push to run.
- `checks [<n> …] [--wait]` - check states per PR; `--wait` polls to
  conclusion on a bounded budget. Exit 1 on any red.
- `auto-merge --org <org>` - attempt GitHub auto-merge for every authored,
  open PR in the organization. Skip PRs GitHub cannot queue; do not bypass
  branch protection or merge requirements. Report every result.
- `merge-plan <n>` - read the stack prefix through PR `n` and report current
  heads, bases, approvals, mergeability, checks, and blockers.
- `merge <n> --expected-head <sha> --merge-method <method>` - submit the
  stack's asynchronous merge request after two matching readiness reads.
  The request uses the protected Fnox GitHub credential, the expected head,
  the default merge action, and `bypass_rules: false`.
- `merge-status <n> --uuid <uuid>` - read the asynchronous result. `pending`
  is in progress; `enqueued` means queued, not merged.
- `bot-capabilities <n> [--refresh]` - inspect Cursor support for a PR. Use
  `--clear` to remove capability observations.
- `bot-review <n> [--refresh] [--dry-run]` - reconcile or request a Cursor
  review for the current PR head. A request is not a completed review.

Capability cache keys include GitHub host, stable repository ID, authenticated
principal, actor, and schema version. The OS cacache stores positive support
for 24 hours and explicit unsupported results for one hour. Missing evidence,
permission errors, and rate limits stay unknown. A `cursor[bot]` review body
with `<!-- BUGBOT_REVIEW -->` and a reviewed commit SHA, or a Cursor GitHub App
check on one of the ten most recently updated PRs, proves repository bot
activity. The authenticated principal's write permission is checked
separately. The CLI posts `@cursor review` only when both facts are verified.
An unmarked legacy trigger comment reports an evidence gap and blocks a new
post until its reviewed head can be verified.

Request receipts are separate from capability observations. A receipt records
the PR head, base, merge base, and request state. A timed-out post stays
uncertain until live comments, reviews, and checks reconcile it. Clearing the
capability cache does not clear request receipts.

## The laws it encodes

- **Server-side rebase is unreliable.** `gh pr update-branch --rebase` 5xx'd
  across a whole 17-PR batch; the local rebase in a worktree is the path of
  record.
- **Rebase and push never chain.** A rebase can pause on a conflict; anything
  chained after it acts on a half-rebased tree. The pipeline runs them as
  separate steps and aborts on conflict.
- **Force-fetch the tracking ref before computing a lease.** PR branches get
  force-pushed upstream; a stale tracking ref makes `--force-with-lease`
  pin a lie. Every push uses the freshly fetched sha, pinned per branch.
- **Squash commits are signed.** `commit-tree 'HEAD^{tree}' -S -p <base>`
  mints the single commit; `update-ref` moves the branch ref to the
  byte-identical tree.
- **A branch living in a worktree rebases in place.** Everything else cycles
  through one scratch worktree, removed afterward.
- **GraphQL by node id, through an input file.** Repo names never enter the
  command string or the query: resolve the PR node id over REST, then
  `node(id: $id)` queries and id-only mutations via `--input <tempfile>`.
- **Security-bot alerts are never auto-minimized.** License and supply-chain
  Warns carry decisions only a human can make; the sole sanctioned
  auto-collapse is a staging bot duplicating its production twin.
- **Refspecs are built in code.** `$BR:refs/…` in zsh reads `:r` as a history
  modifier and silently mangles the ref; the pipeline never interpolates a
  branch into a shell refspec.
- **Authorization phrases are human-only.** Force pushes and non-vowen pushes
  sit behind guards; the tool runs in the operator's session where the typed
  grants live and never relays or invents one.
- **Authored open PRs use auto-merge when GitHub permits it.** Attempt the
  protected auto-merge mutation for each PR. A failed or unavailable request
  leaves the PR unchanged; never bypass required reviews, checks, or branch
  protection to force a merge.
- **Resolved feedback is hidden as resolved.** After verifying that review
  feedback is addressed, resolve its review thread and minimize the related
  review comment with GitHub's `RESOLVED` reason. Never hide unverified or
  security-bot feedback; report when GitHub refuses either operation.
