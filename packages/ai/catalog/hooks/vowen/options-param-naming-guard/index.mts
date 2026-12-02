#!/usr/bin/env node
// Claude Code PreToolUse hook — options-param-naming-guard.
//
// Blocks Edit/Write tool calls that introduce a function whose options-bag
// param is named `opts` into a `.ts` / `.mts` / `.cts` / `.js` / `.mjs` /
// `.cjs` file. The vowen options convention names the PARAM `options` and the
// normalized local it produces `opts` (`const opts = { __proto__: null,
// ...options }`). A param named `opts` makes the raw input wear the "safe"
// name, conflating it with its null-proto-safe form.
//
// This is the edit-time half of the defense-in-depth pair; the lint half is
// `vowen/options-param-naming`, which also autofixes the rename. The guard
// catches the anti-pattern at write time, before lint runs.
//
// What's enforced:
//   - A function (declaration / expression / arrow) with a param that is a
//     plain Identifier named `opts`. Detected by AST, parsed via the vendored
//     acorn-wasm in `_shared/ast/` — which fully parses TypeScript, so a
//     typed `opts?: { … }` param is matched on its Identifier name, never on
//     a regex over the type-annotation text.
//   - Destructured params (`{ opts }`), rest params, and a `.opts` PROPERTY or
//     `{ opts: number }` type member are NOT flagged — they are not a param
//     binding named `opts`.
//   - `.d.ts` mirrors, external-package signatures, and test files are exempt.
//   - A line carrying `// oxlint-disable-next-line vowen/options-param-naming` (same line
//     as the param or the line before the function) is exempt for one-offs.
//
// Bypass phrase: `Allow options-param-naming bypass`, whole session.
//
// Fragment tolerance: Edit's `new_string` is a snippet that may not parse
// standalone. `tryParse` returns undefined on parse failure and the hook stays
// fail-open. The hook fails OPEN on its own bugs (exit 0 + stderr log) so a
// bad deploy can't brick the session.

import { suppressionCoversLine } from '../_shared/markers.mts'
import { offsetToLineCol, tryParse } from '../_shared/ast/core.mts'
import type { AcornNode } from '../_shared/ast/core.mts'
import { block, defineHook, editGuard, runHook } from '../_shared/guard.mts'
import { verdictLine } from '../_shared/verdict.mts'

const ALLOW_MARKER = '// oxlint-disable-next-line vowen/options-param-naming'
const BANNED_PARAM_NAME = 'opts'

// File extensions where the convention applies. `.d.ts` is handled separately
// it mirrors external signatures and is always exempt.
const APPLICABLE_EXTS = new Set(['.cjs', '.cts', '.js', '.mjs', '.mts', '.ts'])

const FUNCTION_NODE_TYPES = new Set([
  'ArrowFunctionExpression',
  'FunctionDeclaration',
  'FunctionExpression',
])

export interface Offense {
  line: number
}

export function isApplicable(filePath: string): boolean {
  if (filePath.endsWith('.d.ts') || filePath.endsWith('.d.mts')) {
    return false
  }
  if (
    /\.test\.[cm]?[jt]sx?$/.test(filePath) ||
    /[/\\]test[/\\]/.test(filePath)
  ) {
    return false
  }
  const dot = filePath.lastIndexOf('.')
  if (dot === -1) {
    return false
  }
  return APPLICABLE_EXTS.has(filePath.slice(dot))
}

// Walk the AST and collect the source offset of every function param that is a
// plain Identifier named `opts`. Destructured / rest params and any `opts`
// that is a property or type member are not param Identifiers, so they never
// appear here. Pure AST — no regex over source structure.
export function findOptsParams(source: string): number[] {
  // No options: the `_shared/ast/core.mts` defaults already enable TypeScript and the
  // vowen's ES2026 floor, which is exactly what a hook parsing `.ts`/`.mts`
  // source wants.
  const ast = tryParse(source)
  if (!ast) {
    return []
  }
  const offsets: number[] = []
  const visit = (node: AcornNode | undefined): void => {
    if (!node || typeof node !== 'object') {
      return
    }
    pushOptsParamOffsets(node, offsets)
    visitAstChildren(node, visit)
  }
  visit(ast)
  return offsets
}

/**
 * Append the source offset of every plain-Identifier `opts` param this node
 * declares. A node that is not a function declares none.
 */
export function pushOptsParamOffsets(node: AcornNode, offsets: number[]): void {
  const type = (node as { type?: string | undefined }).type
  if (typeof type !== 'string' || !FUNCTION_NODE_TYPES.has(type)) {
    return
  }
  const params = (node as { params?: AcornNode[] | undefined }).params
  /* c8 ignore next - acorn always emits params as an array on function nodes; defensive type-guard */
  if (!Array.isArray(params)) {
    return
  }
  for (let i = 0, { length } = params; i < length; i += 1) {
    const p = params[i] as
      | {
          type?: string | undefined
          name?: string | undefined
          start?: number | undefined
        }
      | undefined
    if (p?.type === 'Identifier' && p.name === BANNED_PARAM_NAME) {
      /* c8 ignore next - acorn always sets start on Identifier nodes; defensive fallback */
      offsets.push(p.start ?? 0)
    }
  }
}

/**
 * Hand every child node of `node` to `visit`, walking both the array-valued
 * and the single-node properties acorn emits.
 */
export function visitAstChildren(
  node: AcornNode,
  visit: (child: AcornNode) => void,
): void {
  const keyList = Object.keys(node)
  for (let j = 0, { length: jlen } = keyList; j < jlen; j += 1) {
    const key = keyList[j]!
    /* c8 ignore start - acorn never emits a parent back-reference; defensive guard for enriched ASTs */
    if (key === 'parent') {
      continue
    }
    /* c8 ignore stop */
    const child = (node as Record<string, unknown>)[key]
    if (Array.isArray(child)) {
      for (let i = 0, { length } = child; i < length; i += 1) {
        visit(child[i] as AcornNode)
      }
    } else if (child !== null && typeof child === 'object') {
      visit(child as AcornNode)
    }
  }
}

// Drop offenses whose param line, or the line immediately above the enclosing
// function, carries the per-line allow marker.
export function applyAllowMarkerFilter(
  source: string,
  offsets: number[],
): Offense[] {
  const lines = source.split(/\r?\n/)
  const out: Offense[] = []
  for (let i = 0, { length } = offsets; i < length; i += 1) {
    const { line } = offsetToLineCol(source, offsets[i]!)
    // `line` is 1-based; the reader indexes the array, and it knows which
    // spelling covers the line itself versus the one above.
    if (suppressionCoversLine(lines, line - 1, 'options-param-naming')) {
      continue
    }
    out.push({ line })
  }
  return out
}

export const check = editGuard((filePath, content) => {
  if (!isApplicable(filePath)) {
    return undefined
  }
  const proposed = content ?? ''
  const offenses = applyAllowMarkerFilter(proposed, findOptsParams(proposed))
  if (offenses.length === 0) {
    return undefined
  }
  const lineList = offenses.map(o => o.line).join(', ')
  return block(
    [
      verdictLine(
        'block',
        'options-param-naming-guard',
        `${offenses.length} function param${offenses.length === 1 ? '' : 's'} named \`opts\` in ${filePath} - the options-bag param is named \`options\`; \`opts\` is the normalized local it produces.`,
      ),
      `where: ${filePath}, line${offenses.length === 1 ? '' : 's'} ${lineList}`,
      'fix: rename the param to `options` (the `vowen/options-param-naming` lint rule autofixes); one-off: ' +
        `\`${ALLOW_MARKER}\` on the param line or the line above the function.`,
      '',
    ].join('\n'),
  )
})

export const hook = defineHook({
  bypass: ['options-param-naming'],
  bypassOptional: true,
  check,
  event: 'PreToolUse',
  matcher: ['Edit', 'Write', 'MultiEdit'],
  type: 'guard',
})
void runHook(hook, import.meta.url)
