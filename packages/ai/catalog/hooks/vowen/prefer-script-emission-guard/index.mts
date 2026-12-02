#!/usr/bin/env node
// Claude Code Stop hook — prefer-script-emission-guard.
//
// The EMISSION-side twin of the raw-command guards (no-raw-gh-auth-login-guard,
// no-direct-linter-guard): blocks a reply that tells the OPERATOR to run a raw
// command the repo already wraps in a script.
//
// Why the bash-side guard is not enough: it watches the Bash tool, and prose is
// not a tool call. An agent that writes "run `gh auth login` to re-auth" has
// routed the operator around the wrapper without invoking anything, and the
// operator then hits the exact failure the wrapper prevents — a login that
// lands the token in ~/.config/gh/hosts.yml, or one missing the scopes the very
// next ghcr read needs. That happened: a session reported a dead credential and
// handed over the raw command, while `pnpm gh login` sat unmentioned.
//
// The table lives in `_shared/script-redirects.mts` and both surfaces read it,
// so a redirect cannot hold on one and go missing on the other.
//
// Does NOT fire when the reply also names the script. A reply carrying both is
// contrasting them — documenting the rule, or explaining why the raw form is
// wrong — and blocking that would make the rule impossible to write about.
//
// Bypass: `Allow raw-command bypass`, for the rare reply that must quote the
// raw form alone. A bug report about the wrapper itself is the case.

import { block, defineHook, runHook } from '../_shared/guard.mts'
import { findScriptRedirect } from '../_shared/script/redirects.mts'
import {
  bypassPhrasePresent,
  extractCodeFences,
  readLastAssistantTurnText,
  stripCodeFences,
} from '../_shared/transcript.mts'
import { verdictLine } from '../_shared/verdict.mts'

import type { GuardResult } from '../_shared/guard.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'
import type { ScriptRedirect } from '../_shared/script/redirects.mts'

const BYPASS_PHRASE = 'Allow raw-command bypass'

export function findOperatorCommandRedirect(
  text: string,
): ScriptRedirect | undefined {
  const candidates = extractCodeFences(text).flatMap(fence =>
    fence.body.split(/\r?\n/),
  )
  const prose = stripCodeFences(text)
  // Inline code supplies a copyable command without harvesting surrounding prose.
  for (const match of prose.matchAll(/`([^`\n]+)`/g)) {
    candidates.push(match[1]!)
  }
  // Directive verbs introduce bare commands; status reports supply no command.
  for (const match of prose.matchAll(
    /\b(?:enter|execute|run|type|use)[ \t]+([^\n]+)/gi,
  )) {
    candidates.push(match[1]!)
  }
  for (let i = 0, { length } = candidates; i < length; i += 1) {
    const command = candidates[i]!.trim()
    const redirect = findScriptRedirect(command)
    if (
      redirect &&
      redirect.pattern.exec(command)?.index === 0 &&
      !text.includes(redirect.script)
    ) {
      return redirect
    }
  }
  return undefined
}

/**
 * The reply verdict: a raw command with a script wrapper, handed to the
 * operator.
 *
 * Code fences are NOT stripped. A command an operator is meant to copy is
 * almost always fenced, so stripping them would blind this to the exact shape
 * it exists to catch.
 */
export function findRawCommandVerdict(payload: ToolCallPayload): GuardResult {
  if (payload.hook_event_name && payload.hook_event_name !== 'Stop') {
    return undefined
  }
  const text = readLastAssistantTurnText(payload.transcript_path)
  if (!text) {
    return undefined
  }
  const redirect = findOperatorCommandRedirect(text)
  if (!redirect) {
    return undefined
  }
  if (bypassPhrasePresent(payload.transcript_path, BYPASS_PHRASE)) {
    return undefined
  }
  return block(
    [
      verdictLine(
        'block',
        'prefer-script-emission-guard',
        `a raw command was handed to the operator - the repo wraps it, and the wrapper owns ${redirect.owns}`,
      ),
      `fix: say \`${redirect.script}\` instead.`,
    ].join('\n'),
  )
}

export const check = findRawCommandVerdict

export const hook = defineHook({
  bypass: ['raw-command'],
  bypassMode: 'manual',
  check,
  event: 'Stop',
  // Machine-wide-wired so the reply is judged wherever it is written, but
  // `mode: 'vowen'` stands it down outside a roster member: the redirects in
  // `_shared/script-redirects.mts` (`gh:auth`, `npm:auth`, `git:commit-paths`) are
  // vowen-synced scripts that do not exist in a foreign repo, so recommending
  // them there would hand the operator a command that fails identically to the
  // raw one this guard exists to replace.
  global: true,
  mode: 'vowen',
  triggers: ['gh', 'npm'],
  type: 'guard',
})

void runHook(hook, import.meta.url)
