#!/usr/bin/env node
// Claude Code PreToolUse hook — no-commit-ai-attribution-guard.
//
// Blocks a `git commit` tool call whose command text carries AI-attribution
// boilerplate ("Assisted-by: Claude Code:…", "Co-Authored-By: Claude",
// "🤖 Generated with …") before the commit exists. Vowen repos already strip
// attribution at the commit-msg git-hook stage and block it at pre-push. This
// guard runs through the user-global dispatcher but uses roster mode, so a
// non-vowen repo retains its own commit policy.
//
// The detector is the SAME `containsAiAttribution` the git hooks and
// no-github-ai-attribution-guard use, imported from the gate-free shared
// module so the surfaces never diverge on what counts as attribution.
//
// Detection scans the WHOLE flattened command once a `git commit` segment is
// present — not just the extracted `-m` value — because commit messages are
// routinely passed via `-m "$(cat <<'EOF' … EOF)"` heredocs the arg parser
// cannot expand. The tradeoff (a compound that both commits and mentions an
// attribution string elsewhere gets blocked) is rare and bypassable.
//
// Skipped silently:
//   - tool_name !== 'Bash'.
//   - Command has no `git commit` segment.
//   - No attribution text anywhere in the command.
//
// Bypass: `Allow ai-attribution bypass` (same phrase as the gh/MCP prose
// guard — one surface for the operator).

import { containsAiAttribution } from '../_shared/ai/attribution.mts'
import { vowenCommitCheck } from '../_shared/commit/mode.mts'
import { isGitCommit } from '../_shared/commit/command.mts'
import { bashGuard, block, defineHook, runHook } from '../_shared/guard.mts'

// Dispatcher pre-flight: every `git commit` invocation carries the literal
// `commit` substring the dispatcher gates on before importing this guard.
export const triggers: readonly string[] = ['commit']

export const check = bashGuard(command => {
  if (!isGitCommit(command)) {
    return undefined
  }
  if (!containsAiAttribution(command)) {
    return undefined
  }
  return block(
    [
      'no-commit-ai-attribution-guard: commit message carries AI-attribution boilerplate - this outranks a repo policy that requires one.',
      'saw: an "Assisted-by:" / "Co-Authored-By: Claude" / "Generated with" trailer.',
      'fix: drop the attribution line(s) from the message and re-run.',
    ].join('\n'),
  )
})

export const hook = defineHook({
  bypass: ['ai-attribution'],
  bypassOptional: true,
  check: vowenCommitCheck(check),
  event: 'PreToolUse',
  global: true,
  matcher: ['Bash'],
  triggers,
  type: 'guard',
})
void runHook(hook, import.meta.url)
