/*
 * @file Claude Code PreToolUse hook — avoid-cd-nudge.
 *
 * The Bash tool RESETS its working directory to the project dir after
 * every call, so a `cd` buys nothing that outlives the command it sits
 * in. Worse, a PreToolUse guard reads the cwd the tool reports, not the
 * one the command is about to change to, so `cd elsewhere && gh pr
 * create` is still judged from the project dir. A `()` subshell has the
 * same blind spot.
 *
 * Cost of believing otherwise: a PR-creation attempt was retried three
 * times — bare `cd`, then a subshell, then a standalone `cd` — each read
 * by the guard as running from the default branch, because none of them
 * moved what the guard reads.
 *
 * The fix is to pass the directory to the tool rather than to the shell:
 *   (a) the tool's own directory flag, which every relevant one has:
 *         git -C /abs/path status
 *         gh -R owner/repo pr create
 *         pnpm -C /abs/path run build
 *   (b) absolute paths in the arguments — no cd needed:
 *         patch --dry-run -p1 -d /abs/path/to/source < /abs/path/to/file.patch
 *
 * This hook fires on Bash commands that contain a bare `cd <path>`
 * without one of the above safeguards. Stderr reminder; never blocks.
 *
 * Scope: Bash tool only. Skips:
 *   - `cd ` inside a `()` subshell (pattern (b) — safe)
 *   - `cd ` followed by `&& pwd` or `; pwd` at the end (pattern (c) —
 *     evidenced)
 *   - `cd -`, return to previous dir, intentional
 *   - `cd <path> 2>/dev/null` short forms used for existence probes
 *     caller knows what they're doing
 */

import { bashGuard, defineHook, notify, runHook } from '../_shared/guard.mts'

// Matches `cd <something>` not preceded by `(` (subshell) and not
// followed by anything that suggests evidence-capture.
function detectsBareCd(command: string): boolean {
  // Strip line continuations + collapse whitespace for easier matching.
  const flat = command.replace(/\\\n/g, ' ').replace(/\s+/g, ' ')

  // Find every `cd ` occurrence and inspect each one's context.
  const cdRe = /(?:^|[\s;&|])cd\s+(?<target>\S+)/g
  let m: RegExpExecArray | null
  while ((m = cdRe.exec(flat)) !== null) {
    const target = m.groups!['target']!

    // Skip `cd -`, intentional return.
    if (target === '-') {
      continue
    }
    // Skip subshell form: `(cd path && ...)`. We look backwards in
    // the flattened string for an unmatched `(` before the cd.
    const pre = flat.slice(0, m.index)
    const opens = (pre.match(/\(/g) ?? []).length
    const closes = (pre.match(/\)/g) ?? []).length
    if (opens > closes) {
      continue
    }
    // Skip if the lead is empty AND we're at the very start AND the
    // command ends with `&& pwd` or `; pwd` — evidence pattern.
    if (/(?:&&|;)\s*pwd\b\s*$/.test(flat)) {
      continue
    }
    // Skip the bare-existence-probe shape: `cd <path> 2>/dev/null && …`.
    // The `2>/dev/null` redirect signals the caller is using cd as a
    // probe, not a permanent move.
    const tail = flat.slice(m.index + m[0].length)
    if (/^\s*2>\s*\/dev\/null/.test(tail)) {
      continue
    }
    // Bare cd that persists across tool calls.
    return true
  }
  return false
}

/**
 * Whether a command tries to reach another repo by `cd` and then runs a tool
 * that a PreToolUse guard judges by the REPORTED cwd.
 *
 * The subshell and `&& pwd` forms are exempt from the general nudge, because
 * neither leaves the shell somewhere surprising. Neither helps here: a guard
 * reads the cwd the tool reports before the command runs, so `(cd other && gh
 * pr create)` is still judged from the project dir and blocks. The tool's own
 * directory flag is what actually moves it, so a command already carrying
 * `-C`/`-R` is doing the right thing and stays silent.
 */
export function reachesAnotherRepoByCd(command: string): boolean {
  const flat = command.replace(/\\\n/g, ' ').replace(/\s+/g, ' ')
  // `(?:^|[\s;&|(])` — start of string, or a separator that begins a new
  // command word, so `procd x` does not match; `cd` literal; `\s+\S` — at
  // least one space then a non-space, so a bare `cd` with no target is out.
  if (!/(?:^|[\s;&|(])cd\s+\S/.test(flat)) {
    return false
  }
  // `git`/`gh` at a command position, not the word inside a path or message.
  const invokes = /(?:^|[\s;&|(])(?<tool>gh|git)\s+(?<sub>[a-z][\w-]*)/g
  let m: RegExpExecArray | null
  while ((m = invokes.exec(flat)) !== null) {
    const tool = m.groups!['tool']!
    const flag = tool === 'gh' ? /\s-R\b/ : /\s-C\b/
    if (!flag.test(flat)) {
      return true
    }
  }
  return false
}

export const hook = defineHook({
  check: bashGuard(command => {
    if (reachesAnotherRepoByCd(command)) {
      return notify(
        'avoid-cd-nudge: a `cd` cannot move what a PreToolUse guard reads - it judges the cwd the tool reports, so a subshell or `&& pwd` changes nothing. Use `git -C /abs/path` or `gh -R owner/repo`.',
      )
    }
    if (!detectsBareCd(command)) {
      return undefined
    }
    return notify(
      'avoid-cd-nudge: `cd` does NOT survive the tool call - the shell resets to the project dir, and a `(cd ...)` subshell never changes what a cwd-reading guard sees. Pass the directory to the tool instead: `git -C /abs/path`, `gh -R owner/repo`, `pnpm -C /abs/path`.',
    )
  }),
  event: 'PreToolUse',
  matcher: ['Bash'],
  type: 'nudge',
})

void runHook(hook, import.meta.url)
