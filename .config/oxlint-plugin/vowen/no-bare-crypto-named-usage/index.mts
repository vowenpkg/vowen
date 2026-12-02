/**
 * @file Per vowen style: `import crypto from 'node:crypto'` is the canonical
 *   default form (enforced by `prefer-node-builtin-imports`). When a file has
 *   the default import, bare references to named exports (`createHash`,
 *   `randomBytes`, etc.) are undefined identifiers — `ReferenceError` at
 *   runtime. This rule catches the half-converted state that
 *   `prefer-node-builtin-imports` leaves behind when it rewrites the import but
 *   not the call sites. Detects bare references to known `node:crypto` named
 *   exports in a file that imports `crypto` with the default form (`import
 *   crypto from 'node:crypto'`). Autofix: rewrites `createHash(` →
 *   `crypto.createHash(`, etc. Skipped: files that don't import `node:crypto`
 *   at all, files that use the named-import form (`import { createHash } from
 *   'node:crypto'`) — those are caught by `prefer-node-builtin-imports`.
 */

import type { AstNode, RuleContext, RuleFixer } from '../../lib/rule/types.mts'

// Stable subset of node:crypto named exports we want to catch. Add more as
// vowen usage grows; missing entries are silent rather than wrong.
const CRYPTO_NAMED_EXPORTS = new Set([
  'createCipher',
  'createCipheriv',
  'createDecipher',
  'createDecipheriv',
  'createDiffieHellman',
  'createECDH',
  'createHash',
  'createHmac',
  'createPrivateKey',
  'createPublicKey',
  'createSecretKey',
  'createSign',
  'createVerify',
  'diffieHellman',
  'generateKeyPair',
  'generateKeyPairSync',
  'getCiphers',
  'getCurves',
  'getDiffieHellman',
  'getHashes',
  'hash',
  'hkdf',
  'hkdfSync',
  'pbkdf2',
  'pbkdf2Sync',
  'privateDecrypt',
  'privateEncrypt',
  'publicDecrypt',
  'publicEncrypt',
  'randomBytes',
  'randomFillSync',
  'randomInt',
  'randomUUID',
  'scrypt',
  'scryptSync',
  'sign',
  'subtle',
  'timingSafeEqual',
  'verify',
  'webcrypto',
])

/**
 * Add every identifier bound by an `{ a, b: c }` destructuring pattern.
 */
export function collectObjectPatternNames(
  pattern: AstNode,
  out: Set<string>,
): void {
  const props = pattern.type === 'ObjectPattern' ? pattern.properties : []
  for (let i = 0, { length } = props; i < length; i += 1) {
    const property = props[i]
    const val = property?.type === 'Property' ? property.value : undefined
    if (val?.type === 'Identifier' && typeof val.name === 'string') {
      out.add(val.name)
    }
  }
}

/**
 * Add every identifier bound by an `[a, b]` destructuring pattern.
 */
export function collectArrayPatternNames(
  pattern: AstNode,
  out: Set<string>,
): void {
  const els = pattern.type === 'ArrayPattern' ? pattern.elements : []
  for (let i = 0, { length } = els; i < length; i += 1) {
    const el = els[i]
    if (el?.type === 'Identifier' && typeof el.name === 'string') {
      out.add(el.name)
    }
  }
}

/**
 * Add the names bound by one declarator target: a plain identifier, or a
 * simple object / array destructuring pattern.
 */
export function collectBindingPatternNames(
  id: AstNode,
  out: Set<string>,
): void {
  if (id?.type === 'Identifier' && typeof id.name === 'string') {
    out.add(id.name)
    return
  }
  if (id?.type === 'ObjectPattern') {
    collectObjectPatternNames(id, out)
    return
  }
  if (id?.type === 'ArrayPattern') {
    collectArrayPatternNames(id, out)
  }
}

/**
 * Add the names bound by every declarator of a `const` / `let` / `var`
 * statement.
 */
export function collectVariableDeclaredNames(
  stmt: AstNode,
  out: Set<string>,
): void {
  const decls = stmt.type === 'VariableDeclaration' ? stmt.declarations : []
  for (let i = 0, { length } = decls; i < length; i += 1) {
    collectBindingPatternNames(decls[i]!.id, out)
  }
}

/**
 * Collect the names bound by a single statement-list element, a declaration.
 * Covers the forms that can shadow a crypto export name in practice: `const` /
 * `let` / `var` declarators (incl. simple destructuring), function + class
 * declarations. Not exhaustive ESTree binding analysis — just enough to tell a
 * local variable named `hash` apart from a bare `node:crypto` export
 * reference.
 */
export function collectDeclaredNames(
  stmt: AstNode | undefined,
  out: Set<string>,
): void {
  if (!stmt || typeof stmt.type !== 'string') {
    return
  }
  // Unwrap `export const/function/class …` (and `export default function …`)
  // so an EXPORTED local binding is still recognized as declared — otherwise a
  // user's `export const randomBytes = …` is missed and its call sites get
  // rewritten to the crypto builtin.
  if (
    (stmt.type === 'ExportDefaultDeclaration' ||
      stmt.type === 'ExportNamedDeclaration') &&
    stmt.declaration
  ) {
    collectDeclaredNames(stmt.declaration, out)
    return
  }
  if (stmt.type === 'VariableDeclaration') {
    collectVariableDeclaredNames(stmt, out)
    return
  }
  if (
    (stmt.type === 'ClassDeclaration' || stmt.type === 'FunctionDeclaration') &&
    stmt.id?.type === 'Identifier' &&
    typeof stmt.id.name === 'string'
  ) {
    out.add(stmt.id.name)
  }
}

/**
 * Add the parameter names of a function-like node to `out`. Handles plain
 * identifier params and the common `{ a }` / `[a]` / `a = default` / `...rest`
 * wrappers — enough to recognize a param shadowing a crypto export name.
 */
export function collectParamNames(fn: AstNode, out: Set<string>): void {
  const params = 'params' in fn ? fn.params : []
  for (let i = 0, { length } = params; i < length; i += 1) {
    let p: AstNode | undefined = params[i]
    if (p?.type === 'AssignmentPattern') {
      p = p.left
    }
    if (p?.type === 'RestElement') {
      p = p.argument
    }
    if (p?.type === 'Identifier' && typeof p.name === 'string') {
      out.add(p.name)
    }
  }
}

/**
 * Walk the ancestor chain from `node` and return true if `name` resolves to a
 * binding declared in an enclosing scope (a local variable, function/class
 * name, or function parameter) rather than to the bare `node:crypto` export.
 * This is what stops the rule flagging a `const hash = ...; hash.update()`
 * local as if `hash` were the crypto `hash` export.
 */
export function resolvesToLocalBinding(node: AstNode, name: string): boolean {
  let current: AstNode = node
  while (current) {
    const parent = current.parent
    if (!parent) {
      break
    }
    // Block / program / module scope: scan sibling statements for a binding.
    if (
      parent.type === 'BlockStatement' ||
      parent.type === 'Program' ||
      parent.type === 'StaticBlock'
    ) {
      const body = Array.isArray(parent.body) ? parent.body : []
      const declared = new Set<string>()
      for (let i = 0, { length } = body; i < length; i += 1) {
        collectDeclaredNames(body[i], declared)
      }
      if (declared.has(name)) {
        return true
      }
    }
    // Function scope: its params bind names for the whole body.
    if (
      parent.type === 'ArrowFunctionExpression' ||
      parent.type === 'FunctionDeclaration' ||
      parent.type === 'FunctionExpression'
    ) {
      const declared = new Set<string>()
      collectParamNames(parent, declared)
      if (declared.has(name)) {
        return true
      }
    }
    current = parent
  }
  return false
}

/**
 * True when the identifier sits where its text is a member or object key, not
 * a value reference: an import specifier, `obj.hash`, or `{ hash: … }`.
 */
export function isMemberOrObjectKeyPosition(
  node: AstNode,
  parent: AstNode,
): boolean {
  if (parent.type === 'ImportSpecifier') {
    return true
  }
  if (
    parent.type === 'MemberExpression' &&
    (parent as { property?: AstNode | undefined }).property === node &&
    !(parent as { computed?: boolean | undefined }).computed
  ) {
    return true
  }
  return (
    parent.type === 'Property' &&
    (parent as { key?: AstNode | undefined }).key === node &&
    !(parent as { computed?: boolean | undefined }).computed
  )
}

/**
 * True when the identifier names a TS type/interface member, a class member,
 * or an enum member. Those are declaration positions — `hash: string` in a
 * type literal or `sign() {}` in a class is not a value reference, and
 * rewriting one produces invalid syntax (`crypto.hash: string`).
 */
export function isTypeMemberKeyPosition(
  node: AstNode,
  parent: AstNode,
): boolean {
  if (
    (parent.type === 'AccessorProperty' ||
      parent.type === 'MethodDefinition' ||
      parent.type === 'PropertyDefinition' ||
      parent.type === 'TSMethodSignature' ||
      parent.type === 'TSPropertySignature') &&
    (parent as { key?: AstNode | undefined }).key === node &&
    !(parent as { computed?: boolean | undefined }).computed
  ) {
    return true
  }
  return (
    parent.type === 'TSEnumMember' &&
    (parent as { id?: AstNode | undefined }).id === node
  )
}

/**
 * True when the identifier IS the binding name being introduced: the target of
 * a variable declarator, or a function parameter.
 */
export function isBindingNamePosition(node: AstNode, parent: AstNode): boolean {
  if (
    parent.type === 'VariableDeclarator' &&
    (parent as { id?: AstNode | undefined }).id === node
  ) {
    return true
  }
  return (
    (parent.type === 'ArrowFunctionExpression' ||
      parent.type === 'FunctionDeclaration' ||
      parent.type === 'FunctionExpression') &&
    Array.isArray((parent as { params?: AstNode[] | undefined }).params) &&
    (parent as { params: AstNode[] }).params.includes(node)
  )
}

const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        "Bare reference to a node:crypto named export with `import crypto from 'node:crypto'` in scope — runtime ReferenceError. Use `crypto.<name>(...)`.",
      category: 'Possible Errors',
      recommended: true,
    },
    fixable: 'code',
    messages: {
      bareNamed:
        '`{{name}}` is a node:crypto named export but the import is default - use `crypto.{{name}}` or a named import.',
    },
    schema: [],
  },

  create(context: RuleContext) {
    let hasDefaultCryptoImport = false

    return {
      ImportDeclaration(node: AstNode<'ImportDeclaration'>) {
        if (
          (node as { source?: { value?: string | undefined } | undefined })
            .source?.value !== 'node:crypto'
        ) {
          return
        }
        const specs =
          (node as { specifiers?: AstNode[] | undefined }).specifiers ?? []
        for (let i = 0, { length } = specs; i < length; i += 1) {
          const spec = specs[i]!
          if (
            spec.type === 'ImportDefaultSpecifier' &&
            (spec as { local?: { name?: string | undefined } | undefined })
              .local?.name === 'crypto'
          ) {
            hasDefaultCryptoImport = true
            return
          }
        }
      },
      Identifier(node: AstNode<'Identifier'>) {
        if (!hasDefaultCryptoImport) {
          return
        }
        const name = (node as { name?: string | undefined }).name
        if (!name || !CRYPTO_NAMED_EXPORTS.has(name)) {
          return
        }
        const parent = (node as unknown as { parent?: AstNode | undefined })
          .parent
        if (!parent) {
          return
        }
        if (
          isMemberOrObjectKeyPosition(node, parent) ||
          isTypeMemberKeyPosition(node, parent) ||
          isBindingNamePosition(node, parent)
        ) {
          return
        }
        // A local variable / param / function named like a crypto export (e.g.
        // `const hash = crypto.createHash(...); hash.update(...)`) is a
        // reference to that binding, not a bare export — don't flag or rewrite.
        if (resolvesToLocalBinding(node, name)) {
          return
        }
        context.report({
          node,
          messageId: 'bareNamed',
          data: { name },
          fix(fixer: RuleFixer) {
            return fixer.replaceText(node, `crypto.${name}`)
          },
        })
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line vowen/no-default-export -- oxlint plugin contract
export default rule
