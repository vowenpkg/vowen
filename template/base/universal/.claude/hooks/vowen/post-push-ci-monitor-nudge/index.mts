#!/usr/bin/env node
// Claude Code PostToolUse hook — post-push-ci-monitor-nudge.
//
// After a real `git push` (not a `--dry-run`), prompt useful follow-up while
// CI runs and require fix-forward completion before the task ends.
//
// Why: pushing to origin/main fans out to the whole keel — members
// cascade from origin/main, so a red post-push CI is keel-wide breakage,
// not a local-only failure. The agent must watch the triggered runs and
// drive them to green (fix-forward), not declare victory at the push.
//
// This hook detects:
//   1. PostToolUse Bash calls
//   2. Whose command ran a real `git push` (first arg `push`), excluding a
//      `--dry-run` / `-n` push (which triggers no CI)
//
// On match it returns a non-blocking notify reminder to continue independent
// work or run focused local checks while CI runs, then repair failures and
// verify the exact pushed SHA. It does not run commands itself. The command
// gate keeps it quiet: a non-push Bash call never triggers the reminder.
//
// PostToolUse, not PreToolUse: we react after the push has gone out and CI
// has been triggered; we don't predict it. Never blocks (notify, exit 0).

import { adminDefaultPushAllowed } from '../_shared/admin-default-push.mts'
import { extractGitCwd } from '../_shared/git-cwd.mts'
import { gitOut, resolveDefaultBranch } from '../_shared/git-branch.mts'
import { recordPendingPush } from '../_shared/push-green.mts'
import { parseCommands } from '../_shared/shell-command.mts'
import { gitSubcommand } from '../_shared/git-subcommand.mts'
import { bashGuard, defineHook, notify, runHook } from '../_shared/guard.mts'
import { commandsFor } from '../_shared/shell-command.mts'
import { verdictLine } from '../_shared/verdict.mts'

// Pre-flight keyword: the dispatcher skips importing this hook unless the
// raw payload contains `push`.
export const triggers = ['push']

// Push flags that mean nothing actually went to the remote, so no CI was
// triggered and there is nothing to monitor. `--dry-run` / `-n` print what
// WOULD be pushed without contacting the remote.
const DRY_RUN_FLAGS = new Set(['--dry-run', '-n'])

// True when the command runs a real `git push` — a `git` segment whose
// first non-flag argument is `push`, excluding a `--dry-run` / `-n` push
// (which triggers no CI). Parsed via the shared `commandsFor` AST splitter,
// not a regex, so a chained / substituted / quoted "`git push`" is handled.
export function isGitPush(command: string): boolean {
  for (const cmd of commandsFor(command, 'git')) {
    // Shared parse: `git -C /path push` would otherwise read the path.
    if (gitSubcommand(cmd.args) !== 'push') {
      continue
    }
    if (cmd.args.some(a => DRY_RUN_FLAGS.has(a))) {
      continue
    }
    return true
  }
  return false
}

export function formatReminder(): string {
  return (
    verdictLine(
      'info',
      'post-push-ci-monitor-nudge',
      'push started CI; keep working: ',
    ) +
    'do independent work in parallel or run focused local checks. ' +
    'Fix failures and confirm this exact SHA before finishing.'
  )
}

export function confirmAdminPush(
  command: string,
  cwd?: string | undefined,
): boolean {
  if (!adminDefaultPushAllowed(command, cwd)) {
    return false
  }
  const repoDir = extractGitCwd(command, { cwd, subcommand: 'push' })
  const branch = resolveDefaultBranch(repoDir)
  const ref = parseCommands(command)[0]!
    .args.filter(arg => arg !== '--no-follow-tags' && arg !== '--no-verify')
    .at(-1)!
  const source = ref.split(':')[0]!
  const sha = /^[a-f0-9]{40}$/.test(source)
    ? source
    : gitOut(repoDir, ['rev-parse', source])
  if (!sha || !/^[a-f0-9]{40}$/.test(sha)) {
    return false
  }
  const remote = gitOut(repoDir, [
    'ls-remote',
    '--heads',
    'origin',
    `refs/heads/${branch}`,
  ])
  if (remote !== `${sha}\trefs/heads/${branch}`) {
    return false
  }
  recordPendingPush(repoDir, sha, branch)
  return true
}

export const check = bashGuard((command, payload) => {
  if (!isGitPush(command)) {
    return undefined
  }
  const response = (payload as { tool_response?: unknown | undefined })
    .tool_response
  if (response !== null && typeof response === 'object') {
    const result = response as {
      interrupted?: boolean | undefined
      exit_code?: number | undefined
    }
    if (
      !result.interrupted &&
      (result.exit_code === undefined || result.exit_code === 0)
    ) {
      confirmAdminPush(command, payload.cwd)
    }
  }
  return notify(formatReminder())
})

export const hook = defineHook({
  check,
  event: 'PostToolUse',
  matcher: ['Bash'],
  triggers,
  type: 'nudge',
})
void runHook(hook, import.meta.url)
