# Parallel agent sessions

Each feature worktree has one session owner. The default branch is a shared landing destination.

## Explicit user instructions

Apply explicit user instructions without asking the user to choose the same policy again. Coordinate conflicting implementation work and preserve unrelated changes.

## Required for branch work: spawn a worktree

```sh
pnpm run worktree:create <feature> --agent <alias> --scope <repo-path> --branch=<task-branch>
```

The creator allocates a private directory under `os.tmpdir()` and records its owner outside the tracked tree. Ownership comes from the harness and session identity. An agent alias, Git author, path claim, recent edit, or matching file contents does not grant ownership.

Use the reported worktree path. Do not enter, attach to, or run commands from another session's topic worktree. A clean index or an expired coordination lease does not transfer ownership. Create a new worktree for a new session and bring reviewed commits into it through the landing tools.

Declared paths describe the task for coordination. The owned worktree is the edit boundary. Adding a test or a local plan within it does not require a new worktree.

The default base is the local default branch. Add `--base=<revision>` to select another revision. Creation does not fetch. Resolve the default branch through the shared resolver; see [Default branch resolution](default-branch-resolution.md).

Direct read-only source inspection can support review without adopting a worktree. Primary checkout status reads and canonical creation and landing commands remain available.

## Staging and commits

All changes in an owned feature worktree are intended to land. Inspect the complete diff, finish each logical change, and commit it. A bare commit or a broad add does not require proof that this session touched each file.

All changes on the default branch are intended to land, including files prepared by another session. Do not stop to classify individual files as peer work. Keep unrelated changes intact and use the canonical landing engine to serialize updates and check the target revision.

Git locks and unresolved merge state still require coordination. Never delete an active lock or race an in-flight Git operation. Finish the active operation through its canonical tool before starting another one on the same index.

Use signed Conventional Commits. Local landing and remote publication are separate actions. See [Worktree hygiene](worktree-hygiene.md).

## Destructive operations

Worktree ownership does not authorize discarding changes or rewriting published history. The revert, force-push, signing, dependency, and credential protections still apply.

Do not switch the branch of the primary checkout to begin feature work. Do not use a shared stash to park changes. Fix forward, and preserve a verified copy before an authorized destructive operation.

## Coordination

Each task edits only its owned worktree. The worktree and Git commits are the source of truth for ownership and landed work; do not add a second active-edits ledger or routine path claims. Use claims only when coordination must happen outside an owned worktree.

Git authorship and transcript history do not replace worktree isolation. Keep task plans and reports with the task checkout, land through the shared engine, and remove the clean worktree after landing.

Keep plans and reports inside the task's checkout. Keep runtime state outside the tracked tree. Release claims after delivery and use the shared sweep to remove a clean, fully retained worktree.

## Keep repository source inside the active checkout

Resolve source imports, configuration, and subprocess directories inside the active repository. Use declared dependencies or versioned remote evidence for another repository. Resolve symlinks before checking a boundary.

A linked worktree has its own source boundary even when it shares Git metadata with another checkout. A matching repository name does not grant access. Use the validated keel cascade for cross-repository delivery.

## origin/main is never authoritative over local main

Local main is canonical. Remote commits by the same maintainer or a squash bot do not by themselves prove that origin contains newer work.

Inspect ancestry, trees, and patch equivalence before reconciling divergence. Preserve local commits and use the canonical worktree landing engine for verified delivery. Do not reset local main to origin or restore origin's files over local work merely because origin is ahead.

A force push still requires the applicable authorization and server policy. A local landing does not authorize remote publication.

## Pre-commit index races

An index lock or a stale expected target revision means another operation may still be running. Read its status and let it finish. Retry through the canonical landing engine after the state settles. Do not use `--no-verify` or an alternate index to conceal a real conflict.

## Auto-landed commits are expected

Completion hooks may prepare signed commits from eligible dirty work. Inspect the resulting tree and continue delivery. Do not treat an unfamiliar commit under the maintainer's Git identity as proof that a topic worktree belongs to this session.

## Enforcement

- The worktree creator persists the creator's session identity. `parallel-agent-edit-guard` checks ownership before topic-worktree entry and mutation; same-session work in a sibling repository proceeds with a notice.
- `primary-checkout-branch-guard` and `primary-checkout-on-default-stop-guard` keep the primary checkout on its default branch.
- The landing engine serializes updates and verifies commit identity, target revision, and retained content.
- `no-revert-guard`, `no-force-push-guard`, and the signing guards protect destructive and publishing operations independently of worktree ownership.
- Completion guards require dirty and staged work to be finished. They do not infer a competing owner from per-file transcript history.
