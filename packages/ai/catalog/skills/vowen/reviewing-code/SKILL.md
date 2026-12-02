---
name: reviewing-code
description: Review a frozen branch diff and produce one verified local findings report.
user-invocable: true
allowed-tools: Read, Grep, Glob, Bash(node:*), Bash(git:*), Bash(command -v:*)
model: claude-sonnet-5
effort: medium
metadata:
  internal: true
---

# reviewing-code

Use the agent running this session for the review. In Codex, use Codex and its
native delegation. In Claude or OpenCode, use that session's native agent.
Do not launch another provider CLI, change authentication, or select a model
from another harness.

Run the vowen review script for a local branch or pull request. It freezes the
head revision and merge base and writes a screened `.packet.json` file.
Read that packet, perform the review in this session, and write one report at
the requested output path. A `prepared` result means the review has not run.

## Review contract

Apply these rules across finding, independent verification, prose review, and local-only reporting.

<details><summary><b>Review rules: finders, verification, prose, flags, and delivery</b></summary>

- Establish the user's requirements and the reported symptom before inspecting
  implementation details. Keep stated requirements and the author's proposed
  cause separate.
- Use a small-change finder by default. Add a security, database, performance,
  or domain reviewer only when the diff risk warrants it. Use the same frozen
  source and review question for independent finders.
- Compile all candidate findings into one set, deduplicate by root cause, and
  retain which reviewer supplied each item. One well-supported finding can be
  actionable; reviewer count is not a vote.
- An independent verifier checks each actionable finding against the frozen
  source, reachability, and existing tests. A missing verifier is an evidence
  gap. Allow one rebuttal and report any unresolved disagreement.
- Use the current harness's native agent tools for independent verification.
  Pass the same frozen scope and read-only instructions. Do not claim tool
  isolation unless the harness actually enforces it.
- Report severity, reviewed SHA, file and line, concrete trigger, reachable
  failure path, user impact, evidence, and the smallest suggested fix. Keep
  confirmed, refuted, unresolved, and design-decision outcomes distinct.
- Review prose in substantial new or rewritten text blocks and Markdown files.
  When wording needs material improvement, include a focused GitHub
  `suggestion` fence with replacement text in the inline comment. Prioritize
  user-facing `README.md` and `CONTRIBUTING.md` content; apply the same practice
  to other Markdown additions when the prose affects clarity, correctness, or
  usability. Planning documents are lower priority unless their wording changes
  a decision or action. Do not suggest edits for already clear prose.
- Check feature flags touched by the diff and nearby code for stale lifecycle
  states: flags marked deprecated or removed from their registry, flags whose
  evaluation is now constant, and branches that can no longer be reached.
  Trace the flag definition, evaluation, and rollout/removal evidence before
  reporting it; a flag that is merely old or temporarily disabled is not enough.
- Review is read-only. Do not install packages, build, run tests, or execute
  candidate code. Read existing CI evidence separately from findings.
- Keep results local by default. Never post assistant-authored findings or
  progress to your own PR. Posting to another PR requires an explicitly
  authorized posting mode; use GitHub `suggestion` fences for precise edits.

Suggested fixes remain suggestions during review. Author-fix work is a separate
task and must follow the repository's own-PR delivery rules.

</details>

## Usage

The script accepts `--base <ref> --head <ref>` for a local review or
`--pr <number>` for a pull request. Use `--description-file` for requirements,
`--output` for the report path, and `--dry-run` to print scope only.
Preparation makes no provider calls and needs no separate authentication.
The script API can accept a native harness adapter; only that explicit adapter
path requires `--send`. The CLI never selects one automatically.
