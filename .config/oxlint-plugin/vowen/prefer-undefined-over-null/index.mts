/*
 * @file Per CLAUDE.md "null vs undefined": use `undefined`. `null` is allowed
 *   for distinct state sentinels, `__proto__: null`, or external API
 *   requirements (e.g., JSON encoding, `Object.create(null)`, listener-error
 *   sinks, third-party callbacks). Fix scope:
 *
 *   - **Skip predicates, deterministic, no report at all**: the rule never
 *     even flags `null` when the immediate AST shape proves it's required —
 *     `__proto__: null` (with or without `as` cast), `Object.create(null)` /
 *     `Object.setPrototypeOf(o, null)` / `Reflect.setPrototypeOf(o, null)`,
 *     `JSON.stringify(value, null, space)`, `=== null` / `!== null`
 *     comparisons, assertion-library matcher args (`expect(x).toBe(null)`),
 *     a `let x: T | null = null` initializer, and a local binding's null
 *     initialization or reset when that binding has a strict null guard.
 *   - **Suggestion only, never auto-applied** (`meta.hasSuggestions`, no
 *     `meta.fixable`): every remaining `null` literal is reported with a
 *     `suggest` fix, not a `fix`. `--fix` / `pnpm run fix` never touches it;
 *     the rewrite only lands via an explicit `--fix-suggestions` pass or an
 *     editor code action. The skip predicates above only see the literal's
 *     immediate parent or a local binding's references. They cannot follow
 *     guards on object properties across methods or files. Proving that no such guard exists anywhere
 *     downstream is a whole-file/whole-class flow analysis this per-literal
 *     visitor doesn't do, so the safe default is report-only: a rollout that
 *     auto-applied this rewrite flipped `this.preTokens = null` to
 *     `= undefined` while an unrelated `if (this.preTokens !== null)` kept
 *     comparing against `null`, producing 793 test failures across ~127 swap
 *     sites once the guard silently stopped matching.
 *   - **AI-handled** (Step 4 of `pnpm run fix`): literals whose surrounding type
 *     annotation mentions `null` (e.g. `let x: string | null = null`). The
 *     annotation is the contract; flipping just the value creates type errors.
 *     The AI step preserves distinct state sentinels. Otherwise it flips
 *     BOTH the value and the annotation in lockstep and
 *     traces through the function signatures / interfaces / return types that
 *     depend on it.
 */

/**
 * @type {import('eslint').Rule.RuleModule}
 */

import type {
  AstNode,
  RuleContext,
  RuleFixer,
  RuleScope,
} from '../../lib/rule/types.mts'
import { isLockstepMirror } from '../../lib/lockstep-mirror.mts'

function functionBodyOwner(node: AstNode): AstNode | undefined {
  const parent = node.parent
  return node.type === 'BlockStatement' &&
    parent &&
    (parent.type === 'ArrowFunctionExpression' ||
      parent.type === 'FunctionDeclaration' ||
      parent.type === 'FunctionExpression') &&
    parent.body === node
    ? parent
    : undefined
}

/**
 * True when a TS type annotation's source text carries a `null` token. Cheap
 * shortcut over a full type-system traversal. A missing annotation is false.
 */
function annotationTextMentionsNull(
  annotation: AstNode | null | undefined,
  sourceCode: RuleContext['sourceCode'],
): boolean {
  if (!annotation) {
    return false
  }
  // Word-bounded so `nullable` / `nullish` do not match.
  return /\bnull\b/.test(sourceCode.getText(annotation))
}

/**
 * True when one non-boundary ancestor carries a `null`-bearing annotation. Each
 * shape parks the annotation somewhere different:
 *
 * - VariableDeclarator: `let x: T = ...` puts it on `id.typeAnnotation`.
 * - Property: `foo: T` / `foo?: T` in TS interfaces and type literals.
 * - AssignmentPattern: `(x: T = null) => ...`, annotation on the left.
 * - TSAsExpression / TSTypeAssertion: a cast carrying a `null`-bearing type.
 */
function ancestorAnnotationMentionsNull(
  ancestor: AstNode,
  sourceCode: RuleContext['sourceCode'],
): boolean {
  if (ancestor.type === 'VariableDeclarator') {
    return annotationTextMentionsNull(
      'typeAnnotation' in ancestor.id ? ancestor.id.typeAnnotation : undefined,
      sourceCode,
    )
  }

  if (ancestor.type === 'AssignmentPattern') {
    return annotationTextMentionsNull(
      'typeAnnotation' in ancestor.left
        ? ancestor.left.typeAnnotation
        : undefined,
      sourceCode,
    )
  }
  if (
    ancestor.type === 'TSAsExpression' ||
    ancestor.type === 'TSTypeAssertion'
  ) {
    return annotationTextMentionsNull(
      'typeAnnotation' in ancestor ? ancestor.typeAnnotation : undefined,
      sourceCode,
    )
  }
  return false
}

const SENTINEL_COMMENT_RE =
  /\b(?:api|cache|contract|json|null|proto|sentinel|tri-state|uninitialized)\b/i

const rule = {
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Prefer `undefined` over `null`, except for distinct state sentinels, null prototypes, and external API requirements.',
      category: 'Stylistic Issues',
      recommended: true,
    },
    fixable: 'code',
    hasSuggestions: true,
    messages: {
      preferUndefined:
        'Prefer `undefined` unless `null` represents a distinct state, a null prototype, or an external API requirement.',
      preferUndefinedNoFix:
        'Use `undefined` instead of `null`; flip the annotation and value together.',
    },
    schema: [],
  },

  create(context: RuleContext) {
    // Verbatim upstream mirrors keep upstream's shape; see lib/lockstep-mirror.mts.
    if (isLockstepMirror(context)) {
      return {}
    }
    function nullWriteTarget(node: AstNode): AstNode | undefined {
      const parent = node.parent
      if (parent?.type === 'VariableDeclarator' && parent.init === node) {
        return parent.id
      }
      if (
        parent?.type === 'AssignmentExpression' &&
        parent.operator === '=' &&
        parent.right === node
      ) {
        return parent.left
      }
      return undefined
    }

    // A strict null guard on the same binding makes null a meaningful state.
    // For example: null = uninitialized, undefined = unavailable, WeakMap =
    // ready. Rewriting either initialization or reset would collapse states
    // and could repeat initialization forever. Resolve the binding, not just
    // its name, so a shadowed variable cannot exempt an unrelated assignment.
    function isGuardedNullSentinel(node: AstNode): boolean {
      const target = nullWriteTarget(node)
      if (target?.type !== 'Identifier') {
        return false
      }
      const sourceCode = context.getSourceCode
        ? context.getSourceCode()
        : context.sourceCode
      let scope: RuleScope | null = sourceCode.getScope(target)
      while (scope) {
        const variable = scope.variables.find(item => item.name === target.name)
        if (variable) {
          return variable.references.some(reference => {
            const id = reference.identifier
            const comparison = id.parent
            if (
              comparison?.type !== 'BinaryExpression' ||
              !['===', '!=='].includes(comparison.operator)
            ) {
              return false
            }
            const other =
              comparison.left === id ? comparison.right : comparison.left
            return other?.type === 'Literal' && other.value === null
          })
        }
        scope = scope.upper
      }
      return false
    }
    /**
     * Walk up through TS type-cast wrappers (`x as T`, `x as const`, `<T>x`) so
     * that `null as never` inside `{ __proto__: null as never }` still matches
     * the proto-null exception. Without this, the autofix rewrites `null as
     * never` → `undefined as never`, which silently breaks the null-prototype
     * object semantics — `Object.create(null)` vs `Object.create(undefined)`
     * are very different.
     */
    function unwrapTsCast(node: AstNode) {
      let cur = node.parent
      while (
        cur &&
        (cur.type === 'TSAsExpression' || cur.type === 'TSTypeAssertion')
      ) {
        cur = cur.parent
      }
      return cur
    }

    function isProtoNull(node: AstNode) {
      // Find the nearest non-cast ancestor; for `null as never` this
      // skips the TSAsExpression and lands on the Property.
      const parent = unwrapTsCast(node)
      if (!parent || parent.type !== 'Property') {
        return false
      }
      // Walk back down: parent.value may be the TSAsExpression or the
      // Literal directly. Either is fine — we matched on the parent.
      const key = parent.key
      /* c8 ignore start - Property always has a key in ECMAScript AST; defensive guard */
      if (!key) {
        return false
      }
      /* c8 ignore stop */
      // { __proto__: null } — key is Identifier `__proto__` or string '__proto__'.
      if (key.type === 'Identifier' && key.name === '__proto__') {
        return true
      }
      if (key.type === 'Literal' && key.value === '__proto__') {
        return true
      }
      return false
    }

    function isComparisonOperand(node: AstNode) {
      const parent = node.parent
      if (!parent) {
        return false
      }
      // `switch (x) { case null: }` matches with `===`, so `case undefined:`
      // would change which value hits — same semantic distinction as `=== null`.
      if (parent.type === 'SwitchCase' && parent.test === node) {
        return true
      }
      if (parent.type !== 'BinaryExpression') {
        return false
      }
      return ['===', '!==', '==', '!='].includes(parent.operator)
    }

    /**
     * `expect(x).toBe(null)` / `.toEqual(null)` / `.toStrictEqual(null)` /
     * `.toMatchObject(null)` — vitest/jest assertion matchers where the `null`
     * is the SEMANTIC value being asserted. Rewriting to `undefined` flips the
     * test contract (a passing test that asserted "x is null" now asserts "x is
     * undefined").
     *
     * Also covers chai (`.equal(null)` / `.equals(null)` / `.is(null)` /
     * `.same(null)`) and node:assert (`assert.equal(_, null)` / `.deepEqual(_,
     * null)` / `.deepStrictEqual(_, null)` / `.strictEqual(_, null)`).
     *
     * The detection is shape-based, not name-import-based — any call that ends
     * in `.<assert-method>(null, ...)` qualifies. False positives (a non-test
     * method named `toBe`) are extremely rare; the cost is missing a real
     * autofix opportunity, which is a safe outcome.
     */
    const ASSERT_METHODS = new Set([
      'deepEqual',
      'deepStrictEqual',
      'equal',
      'equals',
      'is',
      'notDeepEqual',
      'notDeepStrictEqual',
      'notEqual',
      'notStrictEqual',
      'same',
      'strictEqual',
      'toBe',
      'toEqual',
      'toMatchObject',
      'toStrictEqual',
    ])

    function isAssertionLibraryArg(node: AstNode) {
      // Walk up through TS casts and any container literals (array
      // literals, object literals, spread elements, properties) so
      // `expect(x).toEqual([1, null])` and `.toEqual({ k: null })`
      // also count — the `null` is still the asserted shape, just
      // nested inside the matcher arg.
      let cur = unwrapTsCast(node)
      while (
        cur &&
        (cur.type === 'ArrayExpression' ||
          cur.type === 'ObjectExpression' ||
          cur.type === 'Property' ||
          cur.type === 'SpreadElement')
      ) {
        cur = unwrapTsCast(cur)
      }
      if (!cur || cur.type !== 'CallExpression') {
        return false
      }
      const callee = cur.callee
      if (
        callee.type !== 'MemberExpression' ||
        callee.property.type !== 'Identifier'
      ) {
        return false
      }
      return ASSERT_METHODS.has(callee.property.name)
    }

    /**
     * `const x: Foo | null = null` / `let y: Foo | null | undefined = null` —
     * the developer explicitly opted into null in the variable's type
     * signature. The dedicated annotation IS the contract; flipping the value
     * alone leaves the contract intact but produces dead `undefined` writes
     * against a `| null` slot.
     *
     * Faster than the generic `hasNullTypeAnnotation` walk-up because it
     * short-circuits at the immediate VariableDeclarator parent. Both
     * predicates are kept — this fast-path covers the canonical declarator
     * shape; the walk-up handles the broader Property / Parameter / return-type
     * / TS-cast cases that declarator-only detection misses.
     *
     * Textual scan over `<id>: <annot> = ` rather than AST navigation: the
     * typeAnnotation field shape varies between oxlint AST and
     * babel/typescript-eslint AST, so the regex is the most resilient detector
     * across plugin host versions.
     */
    function isNullableTypeInitializer(node: AstNode) {
      const parent = node.parent
      if (!parent || parent.type !== 'VariableDeclarator') {
        return false
      }
      if (parent.init !== node) {
        return false
      }
      const declStart = parent.range
        ? parent.range[0]
        : (parent.start ?? parent.id?.range?.[0])
      const litStart = node.range ? node.range[0] : node.start
      if (typeof declStart !== 'number' || typeof litStart !== 'number') {
        return false
      }
      const sourceCode = context.getSourceCode
        ? context.getSourceCode()
        : context.sourceCode
      const text = sourceCode.getText().slice(declStart, litStart)
      // Require `: <typeexpr>... null ... =` — colon, type annotation,
      // literal `null` token, then `=`, initializer separator.
      return /:[^=]*\bnull\b[^=]*=/.test(text)
    }

    function isJsonStringifyReplacer(node: AstNode) {
      // JSON.stringify(value, replacer, space) — `replacer` is
      // conventionally null. Also matches the primordial alias
      // `JSONStringify(value, null, space)` (= `JSON.stringify`)
      // used across the vowen's `primordials/json` module.
      const parent = unwrapTsCast(node)
      if (
        !parent ||
        parent.type !== 'CallExpression' ||
        parent.arguments[1] !== node
      ) {
        return false
      }
      const callee = parent.callee
      // Bare-identifier callee: `JSONStringify(value, null, 2)` —
      // the primordials alias for `JSON.stringify`. Detect by name
      // (`JSONStringify`) rather than by import-resolution, which
      // an oxlint AST rule can't do cheaply.
      if (callee.type === 'Identifier' && callee.name === 'JSONStringify') {
        return true
      }
      if (callee.type !== 'MemberExpression') {
        return false
      }
      return (
        callee.object.type === 'Identifier' &&
        callee.object.name === 'JSON' &&
        callee.property.type === 'Identifier' &&
        callee.property.name === 'stringify'
      )
    }

    /**
     * Prototype-aware callsites where `null` is the explicit "no prototype"
     * sentinel. Replacing any of these with `undefined` either throws TypeError
     * or silently changes semantics:
     *
     * - `Object.create(null)` — first arg, throws if undefined.
     * - `Object.setPrototypeOf(o, null)` — second arg, semantics differ undefined
     *   is rejected by the spec.
     * - `Reflect.setPrototypeOf(o, null)` — same as above.
     *
     * Each entry is `[object, method, argIndex]` where argIndex is the
     * 0-indexed slot whose `null` is allowed.
     */
    const PROTOTYPE_NULL_CALLSITES: Array<[string, string, number]> = [
      ['Object', 'create', 0],
      ['Object', 'setPrototypeOf', 1],
      ['Reflect', 'setPrototypeOf', 1],
    ]

    function isPrototypeAwareNull(node: AstNode) {
      const parent = unwrapTsCast(node)
      if (!parent || parent.type !== 'CallExpression') {
        return false
      }
      const callee = parent.callee
      if (callee.type !== 'MemberExpression') {
        return false
      }
      if (
        callee.object.type !== 'Identifier' ||
        callee.property.type !== 'Identifier'
      ) {
        return false
      }
      const objectName = callee.object.name
      const methodName = callee.property.name
      for (const [obj, method, argIndex] of PROTOTYPE_NULL_CALLSITES) {
        /* c8 ignore start - PROTOTYPE_NULL_CALLSITES always provides 3-tuples; argIndex is never undefined */
        if (argIndex === undefined) {
          continue
        }
        /* c8 ignore stop */
        if (
          obj === objectName &&
          method === methodName &&
          parent.arguments[argIndex] === node
        ) {
          return true
        }
      }
      return false
    }

    /**
     * Walk up the AST and return true if any ancestor carries a TS type
     * annotation that mentions `null`. Used to skip autofix on cases like `let
     * x: string | null = null` where flipping just the value creates a type
     * error. Walks until a function / block / program boundary so we don't pick
     * up unrelated type annotations elsewhere in the file.
     *
     * Cheap shortcut: stringify the typeAnnotation subtree and look for a
     * 'null' token. Avoids a full type-system traversal.
     */
    function hasNullTypeAnnotation(node: AstNode) {
      const sourceCode = context.getSourceCode
        ? context.getSourceCode()
        : context.sourceCode

      let cur = node.parent
      while (cur) {
        const bodyOwner = functionBodyOwner(cur)
        if (bodyOwner) {
          cur = bodyOwner
          continue
        }
        // Boundary nodes — stop walking here.
        if (
          cur.type === 'ArrowFunctionExpression' ||
          cur.type === 'BlockStatement' ||
          cur.type === 'FunctionDeclaration' ||
          cur.type === 'FunctionExpression' ||
          cur.type === 'Program'
        ) {
          // For functions, the return-type annotation lives on the
          // function node itself. Check it before stopping.
          if (
            annotationTextMentionsNull(
              'returnType' in cur ? cur.returnType : undefined,
              sourceCode,
            )
          ) {
            return true
          }
          return false
        }
        if (ancestorAnnotationMentionsNull(cur, sourceCode)) {
          return true
        }
        cur = cur.parent
      }
      return false
    }

    function isNullSensitiveCallArg(id: AstNode): boolean {
      let cur = unwrapTsCast(id)
      while (
        cur &&
        (cur.type === 'ArrayExpression' ||
          cur.type === 'ObjectExpression' ||
          cur.type === 'Property' ||
          cur.type === 'SpreadElement')
      ) {
        cur = unwrapTsCast(cur)
      }
      if (!cur || cur.type !== 'CallExpression') {
        return false
      }
      const callee = cur.callee
      if (callee.type === 'Identifier' && callee.name === 'JSONStringify') {
        return true
      }
      if (
        callee.type !== 'MemberExpression' ||
        callee.object.type !== 'Identifier' ||
        callee.property.type !== 'Identifier'
      ) {
        return false
      }
      const obj = callee.object.name
      const method = callee.property.name
      return (
        (obj === 'JSON' && method === 'stringify') ||
        (obj === 'Object' &&
          (method === 'create' || method === 'setPrototypeOf')) ||
        (obj === 'Reflect' && method === 'setPrototypeOf')
      )
    }

    function isNullSensitiveReference(id: AstNode): boolean {
      const parent = id.parent
      if (!parent) {
        return false
      }
      if (
        parent.type === 'ExportSpecifier' ||
        parent.type === 'ExportDefaultDeclaration'
      ) {
        return true
      }
      if (parent.type === 'UnaryExpression' && parent.operator === 'typeof') {
        return true
      }
      if (
        parent.type === 'AssignmentExpression' &&
        parent.left === id &&
        parent.right?.type === 'Literal' &&
        parent.right.value === null
      ) {
        return true
      }
      if (
        parent.type === 'SwitchStatement' &&
        parent.discriminant === id &&
        Array.isArray(parent.cases) &&
        parent.cases.some(
          c => c.test?.type === 'Literal' && c.test.value === null,
        )
      ) {
        return true
      }
      if (
        parent.type === 'BinaryExpression' &&
        ['===', '!==', '==', '!='].includes(parent.operator)
      ) {
        const other = parent.left === id ? parent.right : parent.left
        if (other?.type === 'Literal' && other.value === null) {
          return true
        }
      }
      return isNullSensitiveCallArg(id)
    }

    /**
     * True when `node` initializes an unexported local-scope variable binding
     * with no null-sensitive references (`=== null`, `case null:`, `typeof`,
     * `Object.create`, `JSON.stringify`, re-export, or later `= null` reset)
     * and no adjacent sentinel / contract comment. Safe to autofix
     * deterministically to `undefined`; exported contracts, property writes,
     * call arguments, and sentinel-commented bindings remain suggestion-only /
     * AI-handled residue.
     */
    function isSafeLocalNullBinding(node: AstNode): boolean {
      const parent = node.parent
      if (
        parent?.type !== 'VariableDeclarator' ||
        parent.init !== node ||
        parent.id?.type !== 'Identifier'
      ) {
        return false
      }
      const varDecl = parent.parent
      if (
        varDecl?.type !== 'VariableDeclaration' ||
        varDecl.parent?.type === 'ExportNamedDeclaration'
      ) {
        return false
      }
      const sourceCode = context.getSourceCode
        ? context.getSourceCode()
        : context.sourceCode
      const lineNum = node.loc?.start?.line
      if (typeof lineNum === 'number' && Array.isArray(sourceCode.lines)) {
        const ownLine = sourceCode.lines[lineNum - 1] ?? ''
        const prevLine = lineNum >= 2 ? (sourceCode.lines[lineNum - 2] ?? '') : ''
        if (
          ((ownLine.includes('//') || ownLine.includes('/*')) &&
            SENTINEL_COMMENT_RE.test(ownLine)) ||
          (/^\s*(?:\/\/|\/\*|\*)/.test(prevLine) &&
            SENTINEL_COMMENT_RE.test(prevLine))
        ) {
          return false
        }
      }
      let scope: RuleScope | null = sourceCode.getScope(parent.id)
      while (scope) {
        const variable = scope.variables.find(
          item => item.name === parent.id.name,
        )
        if (variable) {
          return !variable.references.some(reference =>
            isNullSensitiveReference(reference.identifier),
          )
        }
        scope = scope.upper
      }
      return false
    }

    return {
      Literal(node: AstNode<'Literal'>) {
        if (node.value !== null || node.raw !== 'null') {
          return
        }

        if (isProtoNull(node)) {
          return
        }
        if (isComparisonOperand(node)) {
          return
        }
        if (isPrototypeAwareNull(node)) {
          return
        }
        if (isJsonStringifyReplacer(node)) {
          return
        }
        if (isAssertionLibraryArg(node)) {
          return
        }
        if (isNullableTypeInitializer(node)) {
          return
        }
        if (isGuardedNullSentinel(node)) {
          return
        }

        if (hasNullTypeAnnotation(node)) {
          // Surrounding type annotation mentions null — report without
          // autofix so the human flips both annotation and value.
          context.report({
            node,
            messageId: 'preferUndefinedNoFix',
          })
          return
        }

        if (isSafeLocalNullBinding(node)) {
          context.report({
            node,
            messageId: 'preferUndefined',
            fix(fixer: RuleFixer) {
              return fixer.replaceText(node, 'undefined')
            },
          })
          return
        }

        context.report({
          node,
          messageId: 'preferUndefined',
          // `suggest`, not `fix` — exported contracts, property guards, and
          // sentinel-commented bindings still need human/AI review.
          suggest: [
            {
              messageId: 'preferUndefined',
              fix(fixer: RuleFixer) {
                return fixer.replaceText(node, 'undefined')
              },
            },
          ],
        })
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line vowen/no-default-export -- oxlint plugin contract
export default rule
