/*
 * @file Catch the silent-no-op bug where the vowen's canonical cached-length
 *   `for` loop is applied to a Set / Map / Iterable instead of an array. The
 *   bug shape: const s: Set<string> = new Set() … for (let i = 0, { length } =
 *   s; i < length; i += 1) { const item = s[i]! // s isn't indexable; type is
 *   undefined … // body never runs, length is undefined } `Set` / `Map` /
 *   `WeakSet` / `WeakMap` / generic `Iterable` don't expose `.length`, and
 *   `s[i]` isn't a defined access either. The destructure `{ length } = s`
 *   reads `s.length === undefined`, the test `i < undefined` is `false`, and
 *   the loop body never executes. No type error, no runtime error — the
 *   iteration just silently does nothing. Production code shipped with this
 *   pattern across 4 files in vowen before the vowen hand-fix; this
 *   rule blocks regression. Why it happens: the vowen's
 *   `vowen/prefer-cached-for-loop` rule rewrites array `.forEach` and array
 *   `for...of` into the cached- length shape. Devs then apply the same shape by
 *   hand to Set / Map iteration without remembering that those collections
 *   aren't integer-indexable. Detection (no TypeScript type-checker available
 *   in the plugin):
 *
 *   1. Walk every `VariableDeclarator` and `Parameter` in scope to build a
 *      per-file map `identifierName -> kind` where `kind` ∈ {set, map,
 *      iterable, array, unknown}. Recognized signals:
 *
 *   - `new Set(...)` / `new Map(...)` / `new WeakSet(...)` / `new WeakMap(...)` →
 *     set/map kind
 *   - `: Set<...>` / `: ReadonlySet<...>` / `: Map<...>` / `: ReadonlyMap<...>` /
 *     `: WeakSet<...>` / `: WeakMap<...>` annotations → set/map kind
 *   - `: Iterable<...>` / `: AsyncIterable<...>` annotations → iterable kind
 *   - `[…]` array literal / `: T[]` / `: Array<...>` / `: ReadonlyArray<...>` →
 *     array kind (negative — do NOT flag)
 *   - everything else → unknown kind (skip)
 *
 *   2. On `ForStatement`, inspect the `init` for the canonical shape: let i = 0, {
 *      length } = X i.e. `VariableDeclaration` with ≥ 2 declarators, the second
 *      of which has an `ObjectPattern` LHS with a single `length` property and
 *      an `Identifier` RHS `X`. Look up `X` in the scope map — if it resolves
 *      to `set` / `map` / `iterable`, report. False-negative bias on purpose:
 *      when the kind is `unknown` we skip silently. Better to miss a bug than
 *      to nag every cached-for loop in the codebase. The 4 vowen incidents that
 *      motivated the rule all had a clear `new Set(...)` / `: Set<T>`
 *      annotation in scope; the high-signal cases are the ones we catch.
 *      Canonical fix: `for (const item of X) { … }`. This is THE fix for sets /
 *      maps / iterables in this codebase — short, no extra allocation, and
 *      reads as "iterate the set." Do NOT materialize with `Array.from(X)` just
 *      to keep the cached-length shape going: that's a workaround, not a fix,
 *      and it allocates a throwaway array on every call. No autofix: while
 *      `for...of` is almost always correct, the rule can't safely rewrite when
 *      the loop body mutates the collection mid-iteration or relies on a frozen
 *      snapshot. Report-only; the canonical replacement is one line and the
 *      diagnostic message names it explicitly.
 */

import { createKindResolver, FLAGGED_KINDS } from '../../lib/iterable-kind.mts'
import type { AstNode, RuleContext } from '../../lib/rule/types.mts'

/**
 * The cached-for-loop init shape we're looking for:
 *
 * Let i = 0, { length } = X.
 *
 * Returns the identifier `X` if the shape matches and `X` is a bare Identifier,
 * otherwise undefined.
 */
/**
 * The identifier `X` when `decl` is exactly `{ length } = X`, otherwise
 * undefined.
 */
function matchLengthDestructureSource(
  decl: AstNode<'VariableDeclarator'> | undefined,
): string | undefined {
  if (
    decl?.id &&
    decl.id.type === 'ObjectPattern' &&
    decl.id.properties &&
    decl.id.properties.length === 1 &&
    decl.id.properties[0]!.type === 'Property' &&
    decl.id.properties[0]!.key &&
    decl.id.properties[0]!.key.type === 'Identifier' &&
    decl.id.properties[0]!.key.name === 'length' &&
    decl.init &&
    decl.init.type === 'Identifier'
  ) {
    return decl.init.name
  }
  return undefined
}

function matchCachedForInit(
  init: AstNode | null | undefined,
): string | undefined {
  if (!init || init.type !== 'VariableDeclaration') {
    return undefined
  }
  const decls = init.declarations
  if (!decls || decls.length < 2) {
    return undefined
  }
  // The `{ length } = X` declarator. Could be at any position after
  // the counter, but the canonical vowen shape puts it second.
  for (let i = 0, { length: declsLen } = decls; i < declsLen; i += 1) {
    const source = matchLengthDestructureSource(decls[i])
    if (source !== undefined) {
      return source
    }
  }
  return undefined
}

/**
 * `setVar.length` — a direct, non-computed `.length` property read.
 */
function isLengthPropertyRead(node: AstNode<'MemberExpression'>): boolean {
  return Boolean(
    !node.computed &&
    node.property &&
    node.property.type === 'Identifier' &&
    node.property.name === 'length',
  )
}

/**
 * The destructure shape `{ length } = setVar`, which the ForStatement visitor
 * already reports on. The member access doesn't reach MemberExpression in any
 * oxlint version seen so far, but cover it so the rule can't double-fire.
 */
function isLengthDestructureTarget(node: AstNode): boolean {
  return Boolean(
    node.parent &&
    node.parent.type === 'AssignmentPattern' &&
    node.parent.left === node,
  )
}

/**
 * `setVar[<idx>]` where the index reads as array-style: a number literal or a
 * conventional counter identifier. A bare `setVar[someKey]` could be a Map-key
 * lookup misshaping a `get()`, so stay conservative and skip it.
 */
function isNumericIndexedAccess(node: AstNode<'MemberExpression'>): boolean {
  if (!node.computed || !node.property) {
    return false
  }
  const p = node.property
  return (
    (p.type === 'Literal' && typeof p.value === 'number') ||
    (p.type === 'Identifier' &&
      typeof p.name === 'string' &&
      /^(?:cur|cursor|i|idx|index|j|k|n|pos)$/.test(p.name))
  )
}

const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        "Don't apply the cached-length `for (let i = 0, { length } = X; …)` pattern to Sets, Maps, or generic Iterables — it silently no-ops (X has no `.length` and isn't integer-indexable).",
      category: 'Correctness',
      recommended: true,
    },
    fixable: undefined,
    messages: {
      noCachedForOnIterable:
        '`{{name}}` is a {{kind}} - cached-length `for` no-ops. Use `for (const item of {{name}})`, not `Array.from({{name}})`.',
      lengthOnIterable:
        '`{{name}}.length` reads `undefined` - {{kind}} has `.size`, not `.length`. Rename, or convert to an array first.',
      indexedAccessOnIterable:
        '`{{name}}[...]` returns undefined — {{kind}} is not integer-indexable; use `for (const item of {{name}})`.',
    },
    schema: [],
  },

  create(context: RuleContext) {
    // Scope-aware kind resolver. Shared with prefer-cached-for-loop
    // via lib/iterable-kind.mts so both rules agree on what "this
    // binding is a Set/Map/Iterable" means — including under
    // shadowing (a function-local `const closure = new Map()`
    // does NOT taint an outer-scope `const closure = await fn()`
    // array binding).
    const resolveKind = createKindResolver()

    // Track ForStatements that already fired `noCachedForOnIterable`
    // for a given iterable name. When a MemberExpression visitor
    // later sees `iterName[i]` or `iterName.length` *inside* one
    // of these loops, we suppress the secondary finding — the
    // single root cause, the loop shape, is already reported, and
    // emitting both findings creates one noise-per-iteration of
    // body access for the user to ignore. The body fix follows
    // from fixing the loop, so the secondary report is redundant.
    //
    // Keyed by the ForStatement AST node identity (Map<AstNode,
    // string>); lookup walks the use-site's parent chain to find
    // an enclosing flagged loop with the matching iterName.
    const flaggedLoops = new Map<AstNode, string>()

    // Check whether `useNode` is nested inside a ForStatement that
    // was reported with `iterName`. Walks the parent chain.
    function insideFlaggedLoopFor(useNode: AstNode, iterName: string): boolean {
      let cur: AstNode | null | undefined = useNode.parent
      while (cur) {
        if (cur.type === 'ForStatement') {
          const flaggedName = flaggedLoops.get(cur)
          if (flaggedName === iterName) {
            return true
          }
        }
        cur = cur.parent
      }
      return false
    }

    return {
      ForStatement(node: AstNode<'ForStatement'>) {
        const iterName = matchCachedForInit(node.init)
        if (!iterName || !node.init) {
          return
        }
        const kind = resolveKind(node, iterName)
        if (!FLAGGED_KINDS.has(kind)) {
          return
        }
        flaggedLoops.set(node, iterName)
        context.report({
          node: node.init,
          messageId: 'noCachedForOnIterable',
          data: { name: iterName, kind },
        })
      },
      MemberExpression(node: AstNode<'MemberExpression'>) {
        // Only flag when the object is a bare Identifier resolving
        // to a known Set/Map/Iterable. Anything else (member chain,
        // call result) is too noisy without type info.
        if (!node.object || node.object.type !== 'Identifier') {
          return
        }
        const name = node.object.name as string
        const kind = resolveKind(node, name)
        if (!FLAGGED_KINDS.has(kind)) {
          return
        }
        // Suppress when inside an enclosing flagged for-loop that
        // matched this same iterable name — the cached-for finding
        // already covers the root cause; the body access is just
        // a downstream symptom that gets fixed by fixing the loop.
        //
        // NOTE: this depends on visitor order. Oxlint walks the
        // tree top-down, so the enclosing ForStatement is visited
        // before its body's MemberExpressions. The flaggedLoops
        // map is populated in time for the body's lookups. If a
        // future oxlint version changes traversal order, this
        // suppression becomes a no-op (we'd dual-fire again, which
        // is the current noisy behavior — not a correctness
        // regression).
        if (insideFlaggedLoopFor(node, name)) {
          return
        }
        // `setVar.length` — direct property read; always undefined.
        // Skip when used as the LHS of an assignment (extremely
        // unlikely on a Set but cheap to be safe) or when used
        // inside a member chain we can't reason about.
        if (isLengthPropertyRead(node)) {
          if (isLengthDestructureTarget(node)) {
            return
          }
          context.report({
            node,
            messageId: 'lengthOnIterable',
            data: { name, kind },
          })
          return
        }
        if (isNumericIndexedAccess(node)) {
          context.report({
            node,
            messageId: 'indexedAccessOnIterable',
            data: { name, kind },
          })
        }
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line vowen/no-default-export -- oxlint plugin contract
export default rule
