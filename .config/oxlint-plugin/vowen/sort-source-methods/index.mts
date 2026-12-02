/*
 * @file Top-level function declarations should be ordered by visibility group
 *   then alphanumerically within each group:
 *
 *   1. Private (un-exported) functions, sorted alphanumerically.
 *   2. Exported functions (`export function ...`), sorted alphanumerically.
 *   3. The script entrypoint (`main()` for runners) must stay last
 *      regardless of name. Rationale: a reader scanning the file should be able
 *      to predict where any function lives. Mixed-visibility ordering makes it
 *      hard to find the public surface; alphabetical inside each group is
 *      cheap, deterministic, and matches the rest of the vowen's sorting
 *      conventions (CLAUDE.md "Sorting" rule). Autofix: emits a single fix that
 *      re-orders top-level function declarations into canonical order. Function
 *      declarations are hoisted, so reordering them is safe for runtime
 *      semantics; the leading JSDoc / line-comment block above each declaration
 *      travels with the function. The rule only autofixes when every function
 *      in the file has a name, anonymous default exports are skipped, and when
 *      there are no top-level non-function statements interleaved between
 *      functions — interleaved statements can carry side-effects or rely on
 *      declaration order, so we don't reshuffle around them.
 *
 *   Escape hatch: a file whose functions are intentionally grouped by call-flow
 *   / theme, a multi-step pipeline that reads top-to-bottom, opts out with a
 *   single `// oxlint-disable-next-line vowen/sort-source-methods` comment anywhere in it —
 *   reordering such a file to alphabetical degrades its deliberate structure for
 *   no real findability gain. Mirrors `allow object-property-order`.
 */

import { suppressionWaives } from '../../../../packages/ai/catalog/hooks/vowen/_shared/suppression-rules.mts'
import { stringComparator } from '../../lib/comparators.mts'

import type { AstNode, RuleContext, RuleFixer } from '../../lib/rule/types.mts'
import { isLockstepMirror } from '../../lib/lockstep-mirror.mts'

const SCRIPT_ENTRY_NAMES = new Set(['main'])

/**
 * Type-only top-level statements that can travel with the function they sit
 * above. Reordering them is safe because they're erased at compile time (no
 * runtime side effects, no declaration-order semantics).
 */
export function isTypeOnlyStatement(node: AstNode) {
  if (!node) {
    return false
  }
  if (
    node.type === 'TSInterfaceDeclaration' ||
    node.type === 'TSTypeAliasDeclaration'
  ) {
    return true
  }
  if (
    node.type === 'ExportNamedDeclaration' &&
    node.declaration &&
    (node.declaration.type === 'TSInterfaceDeclaration' ||
      node.declaration.type === 'TSTypeAliasDeclaration')
  ) {
    return true
  }
  // `export type { ... }` re-exports — typically grouped at top with
  // imports, but if one slipped between functions it's safe to move.
  if (
    node.type === 'ExportNamedDeclaration' &&
    node.exportKind === 'type' &&
    !node.declaration
  ) {
    return true
  }
  return false
}

export function declVisibility(node: AstNode) {
  // ExportNamedDeclaration wrapping a FunctionDeclaration.
  if (
    node.type === 'ExportNamedDeclaration' &&
    node.declaration &&
    node.declaration.type === 'FunctionDeclaration'
  ) {
    return { __proto__: null, visibility: 'export', fn: node.declaration }
  }
  // export default function ...
  if (
    node.type === 'ExportDefaultDeclaration' &&
    node.declaration &&
    node.declaration.type === 'FunctionDeclaration'
  ) {
    return { __proto__: null, visibility: 'export', fn: node.declaration }
  }
  if (node.type === 'FunctionDeclaration') {
    return { __proto__: null, visibility: 'private', fn: node }
  }
  return undefined
}

/**
 * Compute the sort key for a function entry. Private functions sort before
 * exports; within each group, alphanumerical by name. The script entrypoint
 * (`main`) is pinned to the end regardless of group.
 */
interface FunctionEntry {
  isEntrypoint: boolean
  name: string
  visibility: 'private' | 'export'
  node: AstNode
  start: number
  end: number
}

export function sortKey(entry: FunctionEntry): string {
  if (entry.isEntrypoint) {
    // Private and export groups use 0/1 prefixes; entrypoints are the explicit
    // third group. Do not rely on punctuation ordering: naturalCompare ignores
    // some punctuation, which previously made `~~entrypoint` sort first.
    return '2entrypoint'
  }
  return `${entry.visibility === 'private' ? '0' : '1'}${entry.name}`
}

/**
 * Locate the byte-range start of a function entry, including any leading JSDoc
 * / line-comment block that's contiguous with it (a block separated by a blank
 * line is treated as a free-standing comment and stays put). Falls back to the
 * node's own start when there are no leading comments.
 */
export function leadingCommentStart(
  sourceCode: RuleContext['sourceCode'],
  node: AstNode,
): number {
  const comments = sourceCode.getCommentsBefore
    ? sourceCode.getCommentsBefore(node)
    : []
  if (!comments || comments.length === 0) {
    return node.range[0]
  }
  // Walk from the last comment back, accepting any comment that's
  // separated from the next one by no more than a single newline
  // (allows a tight stack of `// foo\n// bar\n/** ... */`).
  const tokenText = sourceCode.text
  let earliest = node.range[0]
  for (let i = comments.length - 1; i >= 0; i--) {
    const c = comments[i]!
    const between = tokenText.slice(c.range[1], earliest)
    // Reject if there's a blank line between this comment and the
    // next block — that means it's a free-standing comment.
    if (/\n\s*\n/.test(between)) {
      break
    }
    earliest = c.range[0]
  }
  return earliest
}

/**
 * Locate the byte-range end of a function entry, including any trailing comment
 * that's contiguous, no blank line between, and exclusive of the next function.
 * Useful for capturing c8-ignore-stop markers that pair with a start above the
 * function — those need to travel with the function when reordered.
 */
export function trailingCommentEnd(
  sourceCode: RuleContext['sourceCode'],
  node: AstNode,
  nextNodeStart: number | undefined,
): number {
  const tokenText = sourceCode.text
  const comments = sourceCode.getCommentsAfter
    ? sourceCode.getCommentsAfter(node)
    : []
  let latest = node.range[1]
  if (!comments || comments.length === 0) {
    return latest
  }
  for (let i = 0, { length } = comments; i < length; i += 1) {
    const c = comments[i]!
    if (nextNodeStart !== undefined && c.range[0] >= nextNodeStart) {
      break
    }
    const between = tokenText.slice(latest, c.range[0])
    // Reject if there's a blank line between this function and the
    // comment — that means it's a free-standing comment.
    if (/\n\s*\n/.test(between)) {
      break
    }
    latest = c.range[1]
  }
  return latest
}

/**
 * @type {import('eslint').Rule.RuleModule}
 */
// File-level escape hatch: a `// oxlint-disable-next-line vowen/sort-source-methods` comment
// anywhere in the file opts it OUT of function-order enforcement — for files whose
// top-level functions are intentionally grouped by call-flow / theme rather than
// alphabet (e.g. a multi-step pipeline that reads top-to-bottom, like the dep-0
// `bootstrap/vowen.mjs` fetcher). Mirrors sort-object-literal-properties'
// `allow object-property-order` marker; reordering such a file degrades the
// deliberate structure for no real findability gain.

function waivesHere(text: string): boolean {
  return suppressionWaives(text, 'vowen/sort-source-methods')
}

interface OrderViolation {
  node: AstNode
  messageId: string
  data: Record<string, string | undefined>
}

/**
 * Widen a function entry's start to absorb the contiguous type-only statements
 * sitting immediately above it. They're erased at compile time, have no runtime
 * side effects, and are conventionally placed next to the function that
 * consumes them, so they travel with it on sort. Absorption stops at the
 * previous function's end so two functions never claim the same statement.
 */
function absorbLeadingTypeOnlyStart(
  sourceCode: RuleContext['sourceCode'],
  bodyByIndex: AstNode[],
  index: number,
  entries: FunctionEntry[],
): number {
  let start = leadingCommentStart(sourceCode, bodyByIndex[index]!)
  let j = index - 1
  while (j >= 0 && isTypeOnlyStatement(bodyByIndex[j]!)) {
    const prevEntry = entries[entries.length - 1]
    if (prevEntry && prevEntry.end > bodyByIndex[j]!.range[0]) {
      break
    }
    start = leadingCommentStart(sourceCode, bodyByIndex[j]!)
    j -= 1
  }
  return start
}

/**
 * Collect every top-level function declaration in body order, with the byte
 * range each one owns for a reorder.
 */
function collectFunctionEntries(
  programNode: AstNode<'Program'>,
  sourceCode: RuleContext['sourceCode'],
): FunctionEntry[] {
  const entries: FunctionEntry[] = []
  const bodyByIndex = programNode.body
  for (let i = 0; i < bodyByIndex.length; i++) {
    const node = bodyByIndex[i]!
    const info = declVisibility(node)
    if (!info || !info.fn.id || info.fn.id.type !== 'Identifier') {
      continue
    }
    const name = info.fn.id.name
    const start = absorbLeadingTypeOnlyStart(
      sourceCode,
      bodyByIndex,
      i,
      entries,
    )
    const nextStart =
      i + 1 < bodyByIndex.length
        ? leadingCommentStart(sourceCode, bodyByIndex[i + 1]!)
        : undefined
    entries.push({
      node,
      name,
      visibility: info.visibility as 'private' | 'export',
      isEntrypoint: SCRIPT_ENTRY_NAMES.has(name),
      start,
      end: trailingCommentEnd(sourceCode, node, nextStart),
    })
  }
  return entries
}

/**
 * Report a function that sits after a later visibility group, or out of
 * alphanumeric order within its own group. Entrypoints are their own group and
 * are handled by collectEntrypointViolations.
 */
function collectOrderViolations(entries: FunctionEntry[]): OrderViolation[] {
  const violations: OrderViolation[] = []
  let lastVisibilityRank = -1
  let lastNameInGroup: string | undefined
  let currentVisibility: string | undefined
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const entry = entries[i]!
    if (entry.isEntrypoint) {
      continue
    }
    const { name } = entry
    const rank = entry.visibility === 'private' ? 0 : 1
    if (rank < lastVisibilityRank) {
      violations.push({
        node: declVisibility(entry.node)!.fn.id!,
        messageId: 'groupOutOfOrder',
        data: { name, visibility: entry.visibility },
      })
      continue
    }
    if (rank !== lastVisibilityRank || lastNameInGroup === undefined) {
      currentVisibility = entry.visibility
      lastVisibilityRank = rank
      lastNameInGroup = name
      continue
    }
    if (stringComparator(name, lastNameInGroup!) < 0) {
      violations.push({
        node: declVisibility(entry.node)!.fn.id!,
        messageId: 'alphaOutOfOrder',
        data: { name, visibility: currentVisibility, prev: lastNameInGroup },
      })
    } else {
      lastNameInGroup = name
    }
  }
  return violations
}

/**
 * Entrypoints are a third, final visibility group. The sort key already pins
 * them last; report when the source does not, so the fixer can run.
 */
function collectEntrypointViolations(
  entries: FunctionEntry[],
): OrderViolation[] {
  const violations: OrderViolation[] = []
  for (let i = 0, last = entries.length - 1; i < last; i += 1) {
    const entry = entries[i]!
    if (!entry.isEntrypoint) {
      continue
    }
    const info = declVisibility(entry.node)
    violations.push({
      node: info?.fn.id ?? entry.node,
      messageId: 'entrypointOutOfOrder',
      data: { name: entry.name },
    })
  }
  return violations
}

/**
 * True when a runtime statement lives between the first and last function.
 * Re-ordering would skip over it and lose its side effects or declaration-order
 * semantics, so the autofix must not run. Type-only statements are erased at
 * compile time and are already absorbed into the preceding function's range.
 */
function hasSandwichedRuntimeStatement(
  programNode: AstNode<'Program'>,
  entries: FunctionEntry[],
  rangeStart: number,
  rangeEnd: number,
): boolean {
  for (const stmt of programNode.body) {
    const isFn = entries.some(e => e.node === stmt)
    if (isFn || isTypeOnlyStatement(stmt)) {
      continue
    }
    if (stmt.range[0] >= rangeStart && stmt.range[1] <= rangeEnd) {
      return true
    }
  }
  return false
}

function reportEveryViolation(
  context: RuleContext,
  violations: OrderViolation[],
): void {
  for (let i = 0, { length } = violations; i < length; i += 1) {
    context.report(violations[i]!)
  }
}

const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Top-level functions sorted by visibility (private→export) and alphanumerically within each group.',
      category: 'Stylistic Issues',
      recommended: true,
    },
    fixable: 'code',
    messages: {
      entrypointOutOfOrder:
        'Script entrypoint `{{name}}` must be the final top-level function.',
      groupOutOfOrder:
        '`{{name}}` ({{visibility}}) is after a function from the next visibility group; order private, then exported.',
      alphaOutOfOrder:
        '`{{name}}` ({{visibility}}) is out of alphanumeric order; expected before `{{prev}}`.',
    },
    schema: [],
  },

  create(context: RuleContext) {
    // Verbatim upstream mirrors keep upstream's shape; see lib/lockstep-mirror.mts.
    if (isLockstepMirror(context)) {
      return {}
    }
    const sourceCode = context.getSourceCode
      ? context.getSourceCode()
      : context.sourceCode

    // File-level bypass (see BYPASS_RE): a single marker comment disables the
    // rule for the whole file. Comment-aware where the shim exposes comments,
    // with a raw-text fallback. Returning no visitors makes the rule a no-op.
    const allComments = sourceCode.getAllComments
      ? sourceCode.getAllComments()
      : []
    const bypassed = allComments.length
      ? allComments.some(c => waivesHere(String(c.value ?? '')))
      : waivesHere(sourceCode.text ?? '')
    if (bypassed) {
      return {}
    }

    return {
      Program(programNode: AstNode<'Program'>) {
        const entries = collectFunctionEntries(programNode, sourceCode)
        const violations = [
          ...collectOrderViolations(entries),
          ...collectEntrypointViolations(entries),
        ]

        if (violations.length === 0) {
          return
        }

        // Build the fix once, applied via the first violation. ESLint
        // dedupes overlapping fixes, so attaching it once is enough.
        const sorted = entries
          .slice()
          .toSorted((a, b) => stringComparator(sortKey(a), sortKey(b)))

        // A violation can fire (e.g. the entrypoint-position check, which is
        // positional rather than name-based) while the natural sort order
        // already matches the source order — bail before attaching a fix
        // that would only replace the text with itself.
        if (sorted.every((entry, i) => entry === entries[i])) {
          reportEveryViolation(context, violations)
          return
        }

        const orderedByPosition = entries
          .slice()
          .toSorted((a, b) => a.start - b.start)
        const sourceText = sourceCode.text
        const rangeStart = orderedByPosition[0]!.start
        const rangeEnd = orderedByPosition[orderedByPosition.length - 1]!.end

        // Bail if any runtime statement lives between the first and
        // last function — re-ordering would skip over them and lose
        // their side-effects / declaration-order semantics. Type-only
        // statements (TSTypeAliasDeclaration / TSInterfaceDeclaration
        // and their exported forms) are erased at compile time and are
        // already absorbed into the preceding function's range above,
        // so they don't trigger the bail.
        if (
          hasSandwichedRuntimeStatement(
            programNode,
            entries,
            rangeStart,
            rangeEnd,
          )
        ) {
          reportEveryViolation(context, violations)
          return
        }

        const sortedTexts = sorted.map(e => sourceText.slice(e.start, e.end))
        const replacement = sortedTexts.join('\n\n')

        // Attach the fix to the first violation only; the rest are
        // reported without a fix so the user sees what's wrong even
        // when applying without --fix.
        let fixerAttached = false
        for (let i = 0, { length } = violations; i < length; i += 1) {
          const v = violations[i]!
          if (!fixerAttached) {
            context.report({
              ...v,
              fix(fixer: RuleFixer) {
                return fixer.replaceTextRange(
                  [rangeStart, rangeEnd],
                  replacement,
                )
              },
            })
            fixerAttached = true
          } else {
            context.report(v)
          }
        }
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line vowen/no-default-export -- oxlint plugin contract
export default rule
