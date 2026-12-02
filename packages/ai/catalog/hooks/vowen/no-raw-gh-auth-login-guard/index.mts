#!/usr/bin/env node
// Blocks a raw `gh auth login` in favor of the vowen wrapper
// `pnpm gh login`.
//
// Why: the raw command's flag set is a re-derivation trap. The canonical
// login is one exact argv — keyring web flow, ssh git protocol, and the
// standing org-read scope plus the named package and workflow scopes — and a
// hand-typed variant silently drops whichever piece the operator forgot.
// Both failure shapes have already happened: a login without the scopes left
// the very next ghcr digest read 403ing, and a login from an environment gh
// resolved to file storage put the token in ~/.config/gh/hosts.yml (the Nx
// Console exfil path gh-token-hygiene-guard exists to block). The wrapper
// (`.vowen/scripts/gh/auth.mts`) spells the argv once, keeps it lock-stepped
// with the failure message its preflight prescribes, and is the surface the
// vowen evolves when a new scope earns its name.
//
// Scope: `gh auth login` only. Other `gh auth` verbs (status, logout,
// refresh, token) stay unblocked — the wrapper forwards them verbatim, so
// the raw and wrapped forms cannot drift. The wrapper's own child spawn is a
// node subprocess, not a Bash tool call, so this guard never blocks it.
//
// Reads a Claude Code PreToolUse JSON payload from stdin:
//   { "tool_name": "Bash", "tool_input": { "command": "..." }, ... }
//
// Exit codes:
//   0 — pass, not Bash, or no raw `gh auth login` present.
//   2 — block, with the wrapper command to run instead.

import { commandsFor } from '../_shared/shell/command.mts'

import { bashGuard, block, defineHook, runHook } from '../_shared/guard.mts'
// The redirect text is single-sourced with the emission-side twin
// (prefer-script-emission-guard), so the two can never prescribe different
// commands for the same raw invocation.
import { SCRIPT_REDIRECTS } from '../_shared/script/redirects.mts'

const GH_AUTH_LOGIN_REDIRECT = SCRIPT_REDIRECTS.find(
  r => r.script === 'pnpm gh login',
)!

/**
 * True when one parsed command segment is a `gh auth login` invocation. Both
 * verbs must appear as non-flag args — `auth` alone (status/logout/refresh)
 * and `login` as a value of some unrelated flag both stay clean.
 */
export function isRawGhAuthLogin(command: string): boolean {
  for (const cmd of commandsFor(command, 'gh')) {
    const words = cmd.args.filter(a => !a.startsWith('-'))
    if (words[0] === 'auth' && words.includes('login')) {
      return true
    }
  }
  return false
}

export const check = bashGuard(command => {
  if (!isRawGhAuthLogin(command)) {
    return undefined
  }
  return block(
    [
      'no-raw-gh-auth-login-guard: raw `gh auth login` ran - a hand-typed argv silently drops the scope set or web-flow storage the wrapper always includes.',
      `fix: run \`${GH_AUTH_LOGIN_REDIRECT.script}\` instead; other auth verbs forward through the same wrapper (status | logout | refresh).`,
    ].join('\n'),
  )
})

export const hook = defineHook({
  bypass: ['raw-gh-auth'],
  check,
  event: 'PreToolUse',
  matcher: ['Bash'],
  scope: 'convention',
  type: 'guard',
})

void runHook(hook, import.meta.url)
