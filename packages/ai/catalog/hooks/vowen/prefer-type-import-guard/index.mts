#!/usr/bin/env node
// Claude Code PreToolUse hook — prefer-type-import-guard.
//
// Edit-time guard for the `vowen/prefer-separate-type-import` lint rule: an
// inline `type` specifier inside a value import — `import { type X, Y } from
// '...'` or `import { type X } from '...'` — must be a SEPARATE statement:
//   import { Y } from '...'
//   import type { X } from '...'
//
// The lint rule already catches + autofixes this at commit, but this hook stops
// the agent writing the wrong shape in the first place (defense in depth: skill
// + hook + lint, same as prefer-fn-decl-guard). Across the vowen,
// separate `import type` statements outnumber inline `type` specifiers ~200:1 —
// the inline form is drift, and mixing the two defeats the sorted-imports rules
// that group type imports separately.
//
import { block, defineHook, editGuard, runHook } from '../_shared/guard.mts'
import { isRepoTestHome } from '../_shared/repo/test-home.mts'
import { verdictLine } from '../_shared/verdict.mts'

// Match a value `import { ... }` statement (NOT already `import type { ... }`)
// whose brace body contains at least one inline `type` specifier. The negative
// lookahead `(?!type\b)` after `import` skips a well-formed `import type { … }`.
// `[^{}]*` keeps it to a single brace group on one logical line; multi-line
// import bodies are normalized by collapsing newlines before the test.
const INLINE_TYPE_IMPORT_RE =
  /\bimport\s+(?!type\b)(?:[A-Za-z_$][\w$]*\s*,\s*)?\{[^{}]*\btype\s+[A-Za-z_$][\w$]*[^{}]*\}\s*from\s*['"][^'"]+['"]/

function findInlineTypeImports(text: string): number {
  // Collapse intra-import newlines so a multi-line `import {\n  type X,\n}`
  // still matches the single-line RE. Only collapse whitespace runs, not the
  // whole file, to keep the count roughly per-statement.
  const normalized = text.replace(/\{[^{}]*\}/g, m => m.replace(/\s+/g, ' '))
  let count = 0
  const lines = normalized.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    if (INLINE_TYPE_IMPORT_RE.test(line)) {
      count += 1
    }
  }
  return count
}

export const check = editGuard(
  (filePath, content) => {
    // Only police TS/JS source.
    if (!/\.(?:c|m)?[jt]sx?$/.test(filePath)) {
      return undefined
    }
    if (isRepoTestHome(filePath)) {
      return undefined
    }
    const text = content ?? ''
    if (!text) {
      return undefined
    }

    const count = findInlineTypeImports(text)
    if (count === 0) {
      return undefined
    }

    return block(
      [
        verdictLine(
          'block',
          'prefer-type-import-guard',
          `${count} inline \`type\` specifier(s) in a value import - split type-only specifiers into their own statement.`,
        ),
        "fix: `import { Value } from './mod'` + `import type { TypeOnly } from './mod'` - never the inline `import { Value, type X }` form.",
        '',
      ].join('\n') + '\n',
    )
  },
  { vowenOnly: true },
)

export const hook = defineHook({
  bypass: ['separate-type-import'],
  bypassOptional: true,
  check,
  event: 'PreToolUse',
  matcher: ['Edit', 'Write', 'MultiEdit'],
  scope: 'convention',
  type: 'guard',
})

void runHook(hook, import.meta.url)
