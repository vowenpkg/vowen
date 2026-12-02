#!/usr/bin/env node
// Claude Code PreToolUse hook — codex-no-write-guard.
//
// Blocks Bash invocations of the separate `codex` CLI when `--write` or `-w`
// is passed, or when its prompt asks it to make code changes. This does not
// restrict the current Codex session from editing directly. The user can type
// `Allow codex-write bypass` to authorize launching the CLI for a write.
//
// Prior incident: Codex added inline asm prefetch causing a 5ms perf
// regression. Codex's output is well-suited for diagnosis but not for code
// changes — the regression patterns are subtle performance and semantic edge
// cases that need human review.
//
// This hook ships in the vowen template, synced everywhere, but is
// wired into `.claude/settings.json` only in opt-in repos. Where unwired,
// it has zero effect.

import { block, defineHook, runHook } from '../_shared/guard.mts'
import type { GuardResult } from '../_shared/guard.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'
import { commandsFor, invocationHasFlag } from '../_shared/shell/command.mts'
import { verdictLine } from '../_shared/verdict.mts'

// Implementation-intent verb pattern. Conservative — matches verbs that
// signal "make code changes" rather than "diagnose / explain / review".
const WRITE_INTENT_VERBS = [
  'implement',
  'apply',
  'write',
  'add',
  'create',
  'fix',
  'patch',
  'change',
  'edit',
  'rewrite',
  'refactor',
  'update',
  'modify',
]

// Broad match, verb anywhere, any inflection — run on the codex CLI command's
// own prompt arg, where the entire arg IS the instruction so a
// descriptive-vs-imperative distinction doesn't apply.
export function hasWriteIntentInArg(text: string): string | undefined {
  const lower = text.toLowerCase()
  for (let i = 0, { length } = WRITE_INTENT_VERBS; i < length; i += 1) {
    const verb = WRITE_INTENT_VERBS[i]!
    const re = new RegExp(`\\b${verb}(?:s|ing|ed)?\\b`)
    if (re.test(lower)) {
      return verb
    }
  }
  return undefined
}

export function isCodexBashCommand(command: string): boolean {
  // Parser-based: the binary at a command position is exactly `codex`.
  // Rejects `codex-no-write-guard` (a path/identifier, not the binary) and
  // a quoted "codex …" inside an arg to another command — both of which
  // the old `codex\b` regex wrongly matched.
  return commandsFor(command, 'codex').length > 0
}

export function blockMessage(reason: string): string {
  return [
    verdictLine(
      'block',
      'codex-no-write-guard',
      'This blocks launching the separate codex CLI to make code changes. The current Codex session can edit files directly; ask it here to make the change.',
    ),
    `Mode: bash (${reason})`,
    'fix: ask the current Codex session to make the change directly, without launching `codex --write`.',
    '',
  ].join('\n')
}

// Inspects the `codex` CLI invocation on the Bash tool. The hook matcher is
// Bash-only, so a non-Bash payload never reaches here.
export function check(payload: ToolCallPayload): GuardResult {
  const input = payload.tool_input
  if (!input || payload.tool_name !== 'Bash') {
    return undefined
  }
  const command = typeof input.command === 'string' ? input.command : ''
  const codexCommands = commandsFor(command, 'codex')
  if (codexCommands.length === 0) {
    return undefined
  }
  let reason: string | undefined
  if (invocationHasFlag(command, 'codex', ['--write', '-w'])) {
    reason = '--write / -w flag'
  } else {
    // Check write-intent verbs only in the codex command's OWN args (the
    // prompt), not the whole shell line — so a sibling command or a path
    // containing a verb word doesn't trip the guard.
    const codexArgText = codexCommands.flatMap(c => c.args).join(' ')
    const verb = hasWriteIntentInArg(codexArgText)
    if (verb) {
      reason = `write-intent verb "${verb}"`
    }
  }
  if (!reason) {
    return undefined
  }
  return block(blockMessage(reason))
}

export const hook = defineHook({
  bypass: ['codex-write'],
  check,
  event: 'PreToolUse',
  matcher: ['Bash'],
  type: 'guard',
})
void runHook(hook, import.meta.url)
