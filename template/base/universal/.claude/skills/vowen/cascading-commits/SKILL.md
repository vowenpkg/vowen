---
name: cascading-commits
description: Propagate a keel template change across keel repos: worktrees, push/PR fallback, cleanup.
user-invocable: true
allowed-tools: Bash(git fetch:*), Bash(git worktree:*), Bash(git branch:*), Bash(git status:*), Bash(git rev-list:*), Bash(git symbolic-ref:*), Bash(git show-ref:*), Bash(git push:*), Bash(git commit:*), Bash(git add:*), Bash(git log:*), Bash(node:*), Bash(gh pr create:*), Bash(gh repo view:*), Read, Bash(bash:*), Bash(chmod:*), Bash(cd:*), Bash(printf:*), Bash(echo:*), Bash(tee:*), Bash(tail:*), Bash(ls:*)
model: claude-haiku-4-5
context: fork
metadata:
  internal: true
---

# cascading-commits

The keel runs on `chore(keel): cascade template@<sha>` commits. Every keel template change has to land in every keel repo to take effect. This skill packages the operation so it isn't recreated ad-hoc per session.

## When to use

- A keel `template/` SHA needs to propagate to every keel repo.
- Batching multiple template SHAs into one wave.

Tool-version bumps (pnpm, zizmor, sfw, …) route through the keel-owned
<!-- oxlint-disable-next-line keel/no-cross-repo-path -->

pipeline (`node scripts/repo/pipeline.mts`, run FROM the keel: bump →
reconcile → CI-green gate → propagate); this skill then carries the resulting
template change keel-wide like any other.

Never use this skill while another cascade is in flight (each cascade creates a `chore/keel-<sha>` branch per repo; concurrent runs collide).

## The cascade

Propagates a `keel/template/` SHA to every keel repo. The flow:

1. For each keel repo:
2. Worktree off `origin/<default-branch>` on a fresh `chore/keel-<sha>` branch.
3. Run the named keel-owned sync slices through `keel/scripts/repo/sync.mts ... --target <wt>`.
4. Refuse any residual dirt. The sync commits its keel-owned paths as `chore(keel): cascade template@<sha>`. Verify that origin matches the roster entry.
5. For a verified admin, run registered `github:admin:push` from Keel with the member worktree, `--expected-source <full-sha>`, and `--json`. Require the receipt to confirm that exact SHA was delivered and protections were restored. Other accounts retain the direct push and PR fallback.
6. Clean the worktree and temporary branch after confirmed delivery or the ordinary fallback. Retain them after an admin failure for recovery.

The `KEEL_SYNC=1` sentinel is recognized by the keel `no-revert-guard` + `overeager-staging-guard` hooks. It allowlists exactly: `git commit --no-verify` whose message starts with `chore(keel): cascade template@`, `git push --no-verify`, and `git add -A`/`-u`/`.`. Nothing else.

## Pre-cascade gate

The wave driver's preflight refuses to start on a dirty `template/`, a cascade already in flight, or a red `pnpm run check --all` in the keel. Read [references/pre-cascade-gate.md](references/pre-cascade-gate.md) for the full refusal rules, the `knownRed` one-run exemption, and the dogfood-green ordering before running a wave.

## How to invoke

Run the full-wave commands from the Keel repository root. Follow
the [Keel full-template wave instructions](https://github.com/example-org/wheelhouse/blob/main/.claude/skills/repo/syncing-fleet/SKILL.md#full-template-wave).
They require green default-branch CI and an anonymously verified publication
for the exact full template SHA. The wave resumes saved state for that SHA and
retries each member whose status is not `done`.

## Membership gate - sweeps write only into roster members

A repo is keel surface because its **origin remote resolves to a roster member** (`lib/vowen-repos.json`), never because it sits under `~/projects`. A past sweep treated a non-member clone there as keel surface and landed a keel-convention commit into it. Every keel tool that WRITES into a working tree asserts destination membership first and refuses non-members: `fetch-keel-pack.mts` (default root and `--dest`), `gen/agents-skills-mirror.mts`, `soak-bypass.mts`, `scripts/repo/sync.mts` + `commit-cascade/run.mts` path targets, and this wave driver (JSON roster validation). The shared predicates live in `scripts/vowen/member/vowen-membership.mts`, deriving from the hooks' `keel-repos.mts` - one roster, many readers.

The escape hatch is explicit and audited - never an env var: `--allow-non-member --reason "<why>"`. The reason is required and logged, so a sanctioned non-member write always leaves a line in the transcript. The commit-side backstop is `no-keel-scope-in-non-member-guard`, which blocks a `<type>(keel): …` commit subject in a repo whose origin is outside the roster.

## Post-cascade: reconcile lockfiles

## Stop conditions

- Branch already exists in a keel repo (`fatal: a branch named 'chore/keel-<sha>' already exists`): pre-clean from `${src}` then retry that repo only.
- Worktree-add fails: another worktree at the target path; cleanup with `git worktree remove --force <wt>`.
- A nonadmin direct push is rejected: the script falls back to a PR. Confirm the printed PR URL.
- An admin transaction fails: the script retains the exact worktree and branch. Follow the printed registered-command recovery handle. Confirm delivery and restored protections before cleanup. The admin path never falls back to a PR.

## Recovery playbook

The cascade script retains worktrees when an admin transaction requires recovery. Its result identifies the worktree and branch. Run the printed `github:admin:push` command from Keel to resolve the saved transaction. Other recovery cases include a dirty downstream checkout, stranded local cascade commits, and a soak exclusion for a tool update. Read [references/recovery-playbook.md](references/recovery-playbook.md) before acting on those cases. That reference also covers worktree cleanup and soak time for catalog cascades.

## Reference

- KEEL_SYNC sentinel: `template/.claude/hooks/vowen/no-revert-guard/` + `template/.claude/hooks/vowen/overeager-staging-guard/`.
- Keel sync-scaffolding: `keel/scripts/repo/commit-cascade/run.mts`.
- Keel-repo manifest: `.claude/skills/vowen/cascading-commits/lib/vowen-repos.json`.
- Tool-pin propagation: the keel pipeline (`keel/scripts/repo/pipeline.mts` - bump → reconcile → CI-green gate → propagate); this skill then carries the template change keel-wide.

## Handoff

For a narrow, named cascade category, use [syncing-keel](../../repo/syncing-keel/SKILL.md)
instead of a full template wave.
