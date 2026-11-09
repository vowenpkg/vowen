#!/usr/bin/env node
// Claude Code PostToolUse(Edit/Write) hook — prefer-join-helpers-nudge.
//
// `list.join(', ')` renders "a, b, c", which is a data dump. For a human
// reading an error message, `joinAnd(list)` renders "a, b, and c" and
// `joinOr(list)` renders "a, b, or c" — locale-correct, Oxford comma, and
// correct for the one- and two-item cases a bare join gets wrong ("a, b"
// should read "a and b"). Both live in the Vowen runtime utilities
// alongside the generalized `joinList`.
//
// A NUDGE, not a lint rule, on purpose. This was first built as an oxlint
// rule at "error" and it flagged 355 files: comma-joining is this codebase's
// established idiom, so a blocking gate would have demanded a 355-file
// exemption list, which is not a burn-down but an admission the gate does not
// fit. And "and" versus "or" is a semantic choice about what the list MEANS —
// all of these, versus any one of these — so no autofix can make it either.
// A reminder at the moment of writing is the right weight: it reaches the
// author who knows which conjunction is true, and costs nothing when they
// were right to use a plain join.
//
// PostToolUse, notify only — never blocks, always exits 0. No bypass phrase.

import { defineHook, editGuard, notify, runHook } from '../_shared/guard.mts'

/**
 * A comma-join being rendered for a reader: `.join()`, `.join(',')`, or
 * `.join(', ')`.
 *
 * Every other separator is left alone, because they are not prose: `.join('')`
 * builds a string, and `'\n'` / `'/'` / `'\t'` are a wire format, a path, or a
 * table, where a conjunction would corrupt the output.
 */
const COMMA_JOIN_RE = /\.join\(\s*(?:|'(?:,|,\s)'|"(?:,|,\s)")\s*\)/

/**
 * `path.join(a, b)` shares the method name and nothing else. It always takes
 * arguments, so the pattern above already excludes the multi-argument form;
 * this catches the qualified single-argument call.
 */
const PATH_JOIN_RE = /\b(?:path|posix|win32)\.join\(/

/**
 * Whether edited content introduces a comma-join. Pure + exported so the
 * detection is unit-testable without a hook payload.
 */
export function usesCommaJoin(content: string | undefined): boolean {
  if (!content) {
    return false
  }
  if (!COMMA_JOIN_RE.test(content)) {
    return false
  }
  // A file whose only matches are path joins has nothing to say.
  const stripped = content.replace(new RegExp(PATH_JOIN_RE, 'g'), '')
  return COMMA_JOIN_RE.test(stripped)
}

export const check = editGuard((_filePath, content) => {
  if (!usesCommaJoin(content)) {
    return undefined
  }
  return notify(
    'prefer-join-helpers-nudge: a comma-joined list reads as a data dump. ' +
      'Which conjunction is true? EVERY item applies (missing, failed, ' +
      'unmet, uncovered) takes `joinAnd`; the reader PICKS one (valid ' +
      'values, known targets, allowed scopes) takes `joinOr`. Both come ' +
      'from the Vowen runtime utilities and handle the Oxford comma ' +
      'plus the one- and two-item cases. Data takes a serializer, not a ' +
      'conjunction: render a `key=value` diagnostic field with ' +
      'JSON.stringify, or util.inspect when the value holds a Map, a Set, or ' +
      'a cycle, and leave a wire format like an HTTP Accept header on its ' +
      'exact separator.',
  )
})

export const hook = defineHook({
  check,
  event: 'PostToolUse',
  matcher: ['Edit', 'MultiEdit', 'Write'],
  scope: 'convention',
  type: 'nudge',
})

void runHook(hook, import.meta.url)
