---
name: opening-pr
description: Implement a requested change, verify it, commit it, and open or update the PR.
user-invocable: true
model: claude-haiku-4-5
effort: low
metadata:
  internal: true
---

# opening-pr

Ship a coherent change as a PR and keep verification moving after it opens. The sibling of
`decomposing-tickets`: that one writes the work down, this one lands it.

## 1. Understand the target

Read the issue / finding / request and the affected code. If it's a findings
report, this is the `fix` agent's job - deterministic fixers first, AI-patch the
residue. Use `building-tdd` when the request specifies test-first work.

## 2. Fix it

Apply the change. Deterministic fixers (`pnpm run fix` / `format` / the finding's
named script) run before any hand patch ([`code-first-then-ai`](../../../../../../template/base/universal/docs/vowen/agents.md/code-first-then-ai.md)).
Smallest change that resolves the target; don't refactor unrelated code.

## 3. Verify the changed behavior

Prefer a focused test for behavior changes. If the test cannot be added now,
record it as a follow-up and continue delivery.

Run focused checks when they are available. Reuse passing results when the tested
source, configuration, dependencies, and relevant environment are unchanged.
Open the PR with checks marked pending when needed. Required checks still gate
merge and release. Do not wait for lint, formatting, coverage, or broad audits.

## 4. Write the PR title and body

- **Title**: use Conventional Commit style (`type(scope): description`, such as `fix(napi): ...` or `feat(cli): ...`).
- **Scope**: keep the PR minimal — touch the fewest files needed to fix the target.
- **Body**: less is more. Lead with impact in 1–2 direct sentences. Do not add redundant `## Summary` or `## Impact` headings (the PR description *is* the summary), throat-clearers, or diff narration. Run the `prose` skill (conversational mode) and apply [`prose-style-and-doctrine`](../../../rules/vowen/prose-style-and-doctrine.md). Public-surface hygiene: no real customer/company name, no private repo, no Linear ref, no bare `#N` (use `org/repo#N` or the full URL); link the issue with a closing keyword.

Every `<details>` fold obeys the PR-body law
([`pr-body-law.mts`](../../../../../../.vowen/scripts/prose/pr-body-law.mts), whose
`PR_BODY_LAW_PROMPT` carries the four rules verbatim for a subagent prompt):
the `<summary>` carries the claim (bold noun phrase, plain dash, specific finding -
never `What changed`), the fold opens with its takeaway and supports it after,
three or more parallel items become a table rather than a bullet run or a
paragraph, and a status section uses labeled lines (**Ran** / **Did not run** /
**Trade-off** / **CI is unaffected**). `prBodySmells(body)` reads a draft body
and names the folds that miss - advisory, not a gate.

## 5. Open it

Push a named topic branch (never the default branch), open the PR, and request bot review once ready.

<details><summary><b>Attachments, branch targeting, bot review, and file-count label</b></summary>

For screenshots, charts, and videos, use the documented
[`gh --attach` workflow](../../../../../../template/base/universal/docs/vowen/agents.md/github-attachments.md).
Pair it with `--body-file` to replace local image references in place. Do not
commit review-only images or create a branch to host them. Uploading requires
push access to the target repository, even when you own the PR.

Create and push a named topic branch to the remote using
[managing-worktrees](../managing-worktrees/SKILL.md). Never use `main`,
`master`, or the resolved default branch as the PR source. When the shared
checkout stays on its default branch, pass `--head <owner>:<topic-branch>` to
`gh pr create`; the branch must initially contain one commit above its base.
For authorized review fixes to your own PR, squash to one signed commit above
the actual PR base and push with an explicit force-with-lease. Verify the remote
revision and report locally without review or progress comments. Other PR
updates retain signed follow-up commits unless a history rewrite is authorized.
Opening a PR is outward-facing: confirm the base branch and intended diff first.
After GitHub confirms a ready PR, run
`pnpm run pr:care bot-review <PR> --repo <owner/name>`.
The command checks current-head bot evidence and your write permission. It
records a pending request only when both are verified. Report requested, running, completed, failed,
stale, or unknown accurately. A request comment does not mean the review
completed. Bot failure leaves the created PR open and does not repeat creation.
Unknown or unsupported bot support does not block PR creation.

For a PR with more than 60 changed files, check whether the target repository
has the `skip-pr-file-count` label and apply it when available. `git:commit`
does this automatically for new and existing PRs. Do not create the label when
the repository does not have it.

</details>

## Completion criterion

The change is committed, the PR body has passed the prose + doctrine pass and
leaks no private name, and the PR links its issue. Report pending checks by name.
Continue focused verification and repair failures caused by the change. Required
CI still gates merge.

## Handoffs

Use [prose](../prose/SKILL.md) for the outward-facing body and
[pushing](../pushing/SKILL.md) for scoped delivery and its remote receipt.
