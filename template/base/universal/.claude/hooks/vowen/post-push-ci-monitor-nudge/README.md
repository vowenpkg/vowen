# post-push-ci-monitor-nudge

**Type:** PostToolUse reminder (Bash) - nudges, never blocks.

**Trigger:** a Bash command that ran a real `git push` - a `git` segment
whose first non-flag argument is `push`, excluding a `--dry-run` / `-n`
push (which contacts no remote and triggers no CI).

**Why:** pushing to origin/main fans out to the whole keel - members
cascade from origin/main, so a red post-push CI is keel-wide breakage,
not a local-only failure. The push itself does not finish the change; the
agent must watch the triggered runs and drive them to green (fix-forward),
not declare victory at the push.

**Action:** requires `pnpm run ci:gates --remote` and the `fix` skill. The agent fixes lint, tests, gates, and CI until the pushed revision passes. Verified admin pushes use `--no-verify` without a bypass phrase. A confirmed admin push records a pending verification task for the Stop hook. The hook does not run the full verification itself.

**Command gate:** the `git push` check (via the shared `commandsFor` AST
parser, not a regex) keeps it quiet - a non-push Bash call, or a
`git push --dry-run`, never triggers the reminder.

**Bypass:** none - informational only (exit 0).
