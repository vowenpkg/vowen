/*
 * @file Forbid `import * as x from '…'`, a namespace import. The vowen uses
 *   named imports only. A namespace import pulls a module's WHOLE surface under
 *   one local binding, which:
 *
 *   - defeats per-name dead-code analysis — `import * as lib` reads as "uses
 *     everything," so tree-shaking and the vowen API-usage audit
 *     (scripts/repo/audit-api-usage.mts) can't tell which exports are live;
 *   - hides the actual dependency surface from a reader and from grep / "find
 *     references";
 *   - composes poorly with the vowen's named-export convention (see
 *     `vowen/no-default-export`).
 *
 *   Autofix scope:
 *   - **Deterministic**: rewrites `import * as x from '…'` + safe non-mutating
 *     static member reads `x.a` to `import { a } from '…'` + `a` when no
 *     computed/value/optional/reserved-word access, shadowing, or top-level
 *     binding collision exists.
 *   - **Report-only**: dynamic `x[key]`, value passes (`return x`), `x.default`,
 *     optional chaining (`x?.a`), reserved-word members (`x.delete`), mutations,
 *     type-only namespace imports, and colliding/shadowed bindings.
 *
 *   Exempt:
 *   - Test files (`*.test.*`, `/test/` trees) — mocking a whole module with
 *     `import * as mod from '…'` + `vi.spyOn(mod, 'fn')` is the canonical spy
 *     pattern and has no named-import equivalent.
 *   - `import * as x from 'node:…'` / a bare builtin — some builtins expose no
 *     useful named exports; the namespace form is idiomatic there and is not a
 *     vowen-surface concern.
 */

/**
 * @type {import('eslint').Rule.RuleModule}
 */

import { normalizePath } from '../../../../.vowen/scripts/paths/normalize.mts'

import type {
  AstNode,
  RuleContext,
  RuleFixer,
  RuleScope,
} from '../../lib/rule/types.mts'

// A test file: a `.test.` source extension at end of path (optional c/m prefix,
// j or t, optional s, optional x — covers .test.ts/.mts/.cts/.tsx/.js/…), or a
// `/test/` path segment anywhere.
const TEST_FILE_RE = /(?:\.test\.[cm]?[jt]sx?$|\/test\/)/

export function isTestFile(filename: string): boolean {
  return TEST_FILE_RE.test(normalizePath(filename))
}

// A `node:`-prefixed builtin or a bare builtin name (no `/` and no leading `.`
// or `@`). Namespace-importing these is idiomatic and out of scope — the rule
// targets the vowen's own + npm package surface, not builtins.
export function isBuiltinSpecifier(specifier: string): boolean {
  if (specifier.startsWith('node:')) {
    return true
  }
  return !specifier.startsWith('.') && !specifier.includes('/')
}

// Strict-mode reserved words that are legal as member names (`mod.delete`)
// but illegal as bare imported identifiers (`import { delete } from '...'`).
const RESERVED_IDENTIFIERS = new Set([
  'arguments',
  'await',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'eval',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'function',
  'if',
  'implements',
  'import',
  'in',
  'instanceof',
  'interface',
  'let',
  'new',
  'null',
  'package',
  'private',
  'protected',
  'public',
  'return',
  'static',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'typeof',
  'var',
  'void',
  'while',
  'with',
  'yield',
])

function memberReadIsSafe(member: AstNode<'MemberExpression'>): boolean {
  const parent = member.parent
  if (!parent) {
    return true
  }
  if (
    parent.type === 'AssignmentExpression' ||
    parent.type === 'ForInStatement' ||
    parent.type === 'ForOfStatement'
  ) {
    return parent.left !== member
  }
  if (parent.type === 'UnaryExpression') {
    return parent.operator !== 'delete'
  }
  if (
    parent.type === 'ArrayPattern' ||
    parent.type === 'AssignmentPattern' ||
    parent.type === 'UpdateExpression'
  ) {
    return false
  }
  return parent.type !== 'Property' || parent.parent?.type !== 'ObjectPattern'
}

function collectPatternNames(
  pattern: AstNode | null | undefined,
  names: Set<string>,
): void {
  if (!pattern) {
    return
  }
  if (pattern.type === 'Identifier') {
    names.add(pattern.name)
    return
  }
  if (pattern.type === 'RestElement') {
    collectPatternNames(pattern.argument, names)
    return
  }
  if (pattern.type === 'AssignmentPattern') {
    collectPatternNames(pattern.left, names)
    return
  }
  if (pattern.type === 'ArrayPattern') {
    for (const el of pattern.elements) {
      collectPatternNames(el, names)
    }
    return
  }
  if (pattern.type === 'ObjectPattern') {
    for (const prop of pattern.properties) {
      collectPatternNames(
        prop.type === 'RestElement' ? prop.argument : prop.value,
        names,
      )
    }
  }
}

const NAMED_DECLARATION_TYPES: ReadonlySet<string> = new Set([
  'ClassDeclaration',
  'FunctionDeclaration',
  'TSEnumDeclaration',
  'TSInterfaceDeclaration',
  'TSModuleDeclaration',
  'TSTypeAliasDeclaration',
])

function collectDeclarationBinding(
  decl: AstNode,
  names: Set<string>,
  ignoredSpec: AstNode<'ImportNamespaceSpecifier'>,
): void {
  if (decl.type === 'ImportDeclaration') {
    for (const spec of decl.specifiers) {
      if (spec !== ignoredSpec && spec.local?.name) {
        names.add(spec.local.name)
      }
    }
    return
  }
  if (decl.type === 'VariableDeclaration') {
    for (const item of decl.declarations) {
      collectPatternNames(item.id, names)
    }
    return
  }
  if (
    NAMED_DECLARATION_TYPES.has(decl.type) &&
    decl.id?.type === 'Identifier'
  ) {
    names.add(decl.id.name)
  }
}

function collectTopLevelBindings(
  programBody: readonly AstNode[],
  ignoredSpec: AstNode<'ImportNamespaceSpecifier'>,
): Set<string> {
  const names = new Set<string>()
  for (let i = 0, { length } = programBody; i < length; i += 1) {
    const stmt = programBody[i]!
    const target =
      (stmt.type === 'ExportNamedDeclaration' ||
        stmt.type === 'ExportDefaultDeclaration') &&
      stmt.declaration
        ? stmt.declaration
        : stmt
    collectDeclarationBinding(target, names, ignoredSpec)
  }
  return names
}

function isShadowedInScopeChain(
  scope: RuleScope,
  name: string,
  spec: AstNode<'ImportNamespaceSpecifier'>,
): boolean {
  let current: RuleScope | null | undefined = scope
  while (current && current.type !== 'global') {
    const variable = current.set?.get(name)
    if (
      variable &&
      !(
        variable.defs.length > 0 &&
        variable.defs.every(def => def.node === spec)
      )
    ) {
      return true
    }
    current = current.upper
  }
  return false
}

function isSafeNamespaceMemberRef(
  ref: {
    identifier: AstNode<'Identifier'>
    resolved?: { defs: Array<{ node: AstNode }> } | null
  },
  node: AstNode<'ImportDeclaration'>,
  spec: AstNode<'ImportNamespaceSpecifier'>,
): 'ignore' | 'unsafe' | AstNode<'MemberExpression'> {
  if (
    ref.identifier.name !== spec.local.name ||
    !ref.resolved?.defs.some(def => def.node === spec)
  ) {
    return 'ignore'
  }
  if (
    ref.identifier.range[0] >= node.range[0] &&
    ref.identifier.range[1] <= node.range[1]
  ) {
    return 'ignore'
  }
  const parent = ref.identifier.parent
  if (
    parent?.type !== 'MemberExpression' ||
    parent.object !== ref.identifier ||
    parent.computed ||
    parent.optional ||
    parent.property.type !== 'Identifier' ||
    RESERVED_IDENTIFIERS.has(parent.property.name) ||
    !memberReadIsSafe(parent)
  ) {
    return 'unsafe'
  }
  return parent
}

function collectSafeNamespaceRefs(
  node: AstNode<'ImportDeclaration'>,
  spec: AstNode<'ImportNamespaceSpecifier'>,
  scope: RuleScope,
): {
  accessed: Set<string>
  memberRefs: Array<AstNode<'MemberExpression'>>
  unsafe: boolean
} {
  const accessed = new Set<string>()
  const memberRefs: Array<AstNode<'MemberExpression'>> = []
  let unsafe = false
  const visited = new Set<RuleScope>()

  function visit(current: RuleScope): void {
    if (visited.has(current) || unsafe) {
      return
    }
    visited.add(current)
    for (const ref of current.references) {
      const verdict = isSafeNamespaceMemberRef(ref, node, spec)
      if (verdict === 'ignore') {
        continue
      }
      if (verdict === 'unsafe') {
        unsafe = true
        return
      }
      const propName = (verdict.property as AstNode<'Identifier'>).name
      if (isShadowedInScopeChain(current, propName, spec)) {
        unsafe = true
        return
      }
      accessed.add(propName)
      memberRefs.push(verdict)
    }
    for (const child of current.childScopes) {
      visit(child)
    }
  }

  visit(scope)
  return { accessed, memberRefs, unsafe }
}

function buildNamedImportFix(
  sourceCode: RuleContext['sourceCode'],
  node: AstNode<'ImportDeclaration'>,
  spec: AstNode<'ImportNamespaceSpecifier'>,
):
  | ((fixer: RuleFixer) => Array<ReturnType<RuleFixer['replaceText']>>)
  | undefined {
  if (node.importKind === 'type' || (node.specifiers?.length ?? 0) !== 1) {
    return undefined
  }
  const scope = sourceCode?.getScope?.(node)
  if (!scope) {
    return undefined
  }
  const { accessed, memberRefs, unsafe } = collectSafeNamespaceRefs(
    node,
    spec,
    scope,
  )
  const topLevelBindings = collectTopLevelBindings(sourceCode.ast.body, spec)
  if (
    unsafe ||
    accessed.size === 0 ||
    [...accessed].some(member => topLevelBindings.has(member))
  ) {
    return undefined
  }
  const sorted = [...accessed].toSorted()
  const rawSource = sourceCode.getText(node.source)
  const semi = sourceCode.getText(node).endsWith(';') ? ';' : ''
  const replacement = `import { ${sorted.join(', ')} } from ${rawSource}${semi}`
  return (fixer: RuleFixer) => {
    const fixes = [fixer.replaceText(node, replacement)]
    for (let i = 0, { length } = memberRefs; i < length; i += 1) {
      const ref = memberRefs[i]!
      fixes.push(
        fixer.replaceText(ref, (ref.property as AstNode<'Identifier'>).name),
      )
    }
    return fixes
  }
}

const rule = {
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Forbid `import * as x` — use named imports so the dependency surface is explicit and dead-code-analyzable.',
      category: 'Stylistic Issues',
      recommended: true,
    },
    fixable: 'code',
    schema: [],
    messages: {
      noNamespaceImport:
        'Avoid `import * as {{name}}`; use named imports to keep the used surface explicit.',
    },
  },
  create(context: RuleContext) {
    const filename = context.filename ?? context.getFilename?.() ?? ''
    if (isTestFile(filename)) {
      return {}
    }
    const sourceCode = context.getSourceCode
      ? context.getSourceCode()
      : context.sourceCode
    return {
      ImportDeclaration(node: AstNode<'ImportDeclaration'>) {
        const specifier: string = node.source?.value || ''
        if (isBuiltinSpecifier(specifier)) {
          return
        }
        const specifiers: AstNode[] = node.specifiers ?? []
        const spec = specifiers.find(
          (item): item is AstNode<'ImportNamespaceSpecifier'> =>
            item.type === 'ImportNamespaceSpecifier',
        )
        if (!spec) {
          return
        }
        const name = spec.local?.name ?? 'x'
        const fix = buildNamedImportFix(sourceCode, node, spec)
        context.report({
          node: spec,
          messageId: 'noNamespaceImport',
          data: { name },
          ...(fix ? { fix } : {}),
        })
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line vowen/no-default-export -- oxlint plugin contract
export default rule
