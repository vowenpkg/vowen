#!/usr/bin/env node
/*
 * @file Claude Code PreToolUse hook — no-stdin-flag-without-input-guard.
 *
 *   Blocks a command that tells a tool to read its operands from stdin while
 *   giving it no stdin to read. The tool does not fail: it WAITS, holding the
 *   turn open until a wall-clock budget kills it.
 *
 *   Measured: `git check-ignore --stdin` inside a vowen check ran ten minutes
 *   and produced nothing. A gate that hangs is worse than one that is absent -
 *   it stalls every push while naming no reason, and the log shows a timeout
 *   rather than a defect. The same shape hides in `sort --files0-from=-` and
 *   in any tool carrying a read-from-stdin flag.
 *
 *   A command is safe when it supplies stdin by any of the usual routes: a
 *   pipe into it, a `<` redirect, or a heredoc. Anything else reaches the tool
 *   with an open, empty, never-closed stdin.
 *
 *   The fix is almost always to pass the operands as ARGUMENTS, batching a
 *   long list - which also removes the pipe-buffer limit that made stdin look
 *   attractive.
 *
 *   Exit codes: 0 - allow; 2 - block.
 */

import { bashGuard, block, defineHook, runHook } from '../_shared/guard.mts'

// Flags meaning "read the operands from stdin", ordered longest-first so
// `--stdin-paths` answers for itself rather than matching as a bare `--stdin`.
// A lone `-` is deliberately absent: it is far more often a legitimate
// placeholder (`git checkout -`, `cd -`) than a stdin request, and a guard
// that fired on it would be noise.
export const STDIN_FLAGS: readonly string[] = [
  '--files0-from=-',
  '--files-from=-',
  '--stdin-paths',
  '--stdin',
]

/**
 * Whether `segment` receives stdin from somewhere.
 *
 * `pipedInto` says an earlier pipeline stage writes to it. A `<` redirect and
 * a heredoc both attach a real source on the segment itself.
 */
export function suppliesStdin(
  segment: string,
  config: { readonly pipedInto?: boolean | undefined },
): boolean {
  const cfg = { __proto__: null, ...config } as typeof config
  if (cfg.pipedInto === true || segment.includes('<<')) {
    return true
  }
  // require-regex-comment: a `<` followed by one non-`<` character, matching
  // `< file` and `<file`. The heredoc form is handled above, so this does not
  // need to exclude it a second time.
  return /<[^<]/.test(segment)
}

/**
 * The stdin-requesting flag `segment` carries, or undefined.
 */
export function stdinFlagIn(segment: string): string | undefined {
  for (let i = 0, { length } = STDIN_FLAGS; i < length; i += 1) {
    if (segment.includes(STDIN_FLAGS[i]!)) {
      return STDIN_FLAGS[i]!
    }
  }
  return undefined
}

/**
 * The flag that will hang, or undefined when every stdin request is fed.
 *
 * Splits on `|` so each pipeline stage is judged on its own: only the first
 * stage lacks an upstream writer.
 */
export function hangingStdinFlag(command: string): string | undefined {
  const segments = command.split('|')
  for (let i = 0, { length } = segments; i < length; i += 1) {
    const segment = segments[i]!
    const flag = stdinFlagIn(segment)
    if (flag !== undefined && !suppliesStdin(segment, { pipedInto: i > 0 })) {
      return flag
    }
  }
  return undefined
}

export const check = bashGuard(command => {
  const flag = hangingStdinFlag(command)
  if (flag === undefined) {
    return undefined
  }
  return block(
    [
      `no-stdin-flag-without-input-guard: \`${flag}\` with nothing on stdin waits forever, it does not fail.`,
      'saw: a tool told to read operands from a stdin no pipe, redirect, or heredoc feeds.',
      'fix: pass the operands as arguments, batching a long list.',
    ].join('\n'),
  )
})

export const hook = defineHook({
  check,
  event: 'PreToolUse',
  matcher: ['Bash'],
  type: 'guard',
})

void runHook(hook, import.meta.url)
