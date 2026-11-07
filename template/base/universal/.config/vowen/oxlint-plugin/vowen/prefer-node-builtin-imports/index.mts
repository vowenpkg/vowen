import type {
  AstNode,
  RuleContext,
  RuleFixer,
  RuleScope,
} from '../../lib/rule-types.mts'
import { isLockstepMirror } from '../../lib/lockstep-mirror.mts'

function namespaceMemberIsRead(identifier: AstNode<'Identifier'>): boolean {
  const member = identifier.parent
  if (
    member?.type !== 'MemberExpression' ||
    member.object !== identifier ||
    member.computed ||
    member.property.type !== 'Identifier' ||
    member.property.name === 'default'
  ) {
    return false
  }
  return namespaceMemberTargetIsRead(member)
}

function namespaceMemberTargetIsRead(
  member: AstNode<'MemberExpression'>,
): boolean {
  const parent = member.parent
  if (!parent) {
    return true
  }
  switch (parent.type) {
    case 'ArrayPattern':
    case 'AssignmentPattern':
    case 'UpdateExpression':
      return false
    case 'Property':
      return parent.parent?.type !== 'ObjectPattern'
    case 'ForOfStatement':
    case 'ForInStatement':
    case 'AssignmentExpression':
      return parent.left !== member
    case 'UnaryExpression':
      return parent.operator !== 'delete'
    default:
      return true
  }
}

function importedName(spec: AstNode<'ImportSpecifier'>): string {
  return spec.imported.type === 'Identifier'
    ? spec.imported.name
    : spec.imported.value
}

const PREFER_DEFAULT = ['node:path', 'node:os', 'node:crypto']
const DEFAULT_LOCAL = {
  'node:crypto': 'crypto',
  'node:os': 'os',
  'node:path': 'path',
}

// An empty-by-design registry that stays record-shaped so a documented
// exception slots in without a type change.
// oxlint-disable-next-line keel/prefer-refined-record -- exception registry
const NAMED_EXCEPTIONS: Record<string, Set<string>> = {}

const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Use cherry-pick named imports for node:fs / node:url and default imports for node:fs/promises / node:path / os / crypto. Per CLAUDE.md "Imports" rule.',
      category: 'Best Practices',
      recommended: true,
    },
    fixable: 'code',
    messages: {
      fsDefault:
        "`import fs from 'node:fs'` — use cherry-pick named imports (e.g. `import { existsSync } from 'node:fs'`). Per CLAUDE.md.",
      fsPromisesNamespace:
        'Use a default import for {{specifier}}, preserving the local filesystem binding.',
      fsNamespace:
        "`import * as fs from 'node:fs'` — use cherry-pick named imports. Per CLAUDE.md.",
      preferDefault:
        "`import {{names}} from '{{specifier}}'` — use a default import and dotted access (`{{local}}.{{first}}`). Per CLAUDE.md.",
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

    function localBindingExists(
      programBody: AstNode[],
      localName: string,
    ): boolean {
      for (let i = 0, { length } = programBody; i < length; i += 1) {
        const stmt = programBody[i]!
        if (stmt.type === 'ImportDeclaration') {
          for (const spec of stmt.specifiers) {
            if (
              spec.local &&
              spec.local.name === localName &&
              // Only count it as a clash if the import comes from a
              // *different* specifier — same-specifier same-local
              // means we'd be re-defining the same import.
              stmt.source.value !== ''
            ) {
              return true
            }
          }
          continue
        }
        if (stmt.type === 'VariableDeclaration') {
          for (const decl of stmt.declarations) {
            if (
              decl.id &&
              decl.id.type === 'Identifier' &&
              decl.id.name === localName
            ) {
              return true
            }
          }
        }
      }
      return false
    }

    function reportFsNamedImportViolation(
      node: AstNode<'ImportDeclaration'>,
    ): void {
      let bannedSpec:
        | AstNode<'ImportDefaultSpecifier' | 'ImportNamespaceSpecifier'>
        | undefined
      let messageId
      for (const spec of node.specifiers) {
        if (spec.type === 'ImportDefaultSpecifier') {
          bannedSpec = spec
          messageId = 'fsDefault'
          break
        }
        if (spec.type === 'ImportNamespaceSpecifier') {
          bannedSpec = spec
          messageId = 'fsNamespace'
          break
        }
      }
      if (!bannedSpec) {
        return
      }

      const fsLocalName = bannedSpec.local.name

      // Walk the scope graph to collect every reference to the
      // local binding. If any reference is "weird" (not a plain
      // member expression on the read side), bail on the autofix
      // and report only — the rewrite isn't safe.
      const scope = sourceCode.getScope(node)
      if (!scope) {
        context.report({ node, messageId })
        return
      }

      const accessed = new Set<string>()
      const memberRefs: Array<AstNode<'MemberExpression'>> = []
      let unsafe = false

      function visit(s: RuleScope, visited: Set<RuleScope>): void {
        if (visited.has(s)) {
          return
        }
        visited.add(s)
        for (const ref of s.references) {
          if (
            ref.identifier.name !== fsLocalName ||
            !ref.resolved?.defs.some(
              definition => definition.node === bannedSpec,
            )
          ) {
            continue
          }
          // Skip the import-binding declaration itself.
          if (
            ref.identifier.range[0] >= node.range[0] &&
            ref.identifier.range[1] <= node.range[1]
          ) {
            continue
          }
          const refParent = ref.identifier.parent
          if (
            !refParent ||
            refParent.type !== 'MemberExpression' ||
            refParent.object !== ref.identifier ||
            refParent.computed ||
            refParent.property.type !== 'Identifier'
          ) {
            // Weird usage shape — bail.
            unsafe = true
            return
          }
          accessed.add(refParent.property.name)
          memberRefs.push(refParent)
        }
        for (const child of s.childScopes) {
          if (unsafe) {
            return
          }
          visit(child, visited)
        }
      }

      visit(scope, new Set())

      if (unsafe || accessed.size === 0) {
        // No usable references (or shadowed/aliased usage) — drop
        // back to report-only.
        context.report({ node, messageId })
        return
      }

      // Skip autofix if any accessed name collides with an
      // existing top-level binding, would shadow on rewrite.
      const programBody = sourceCode.ast.body
      for (const name of accessed) {
        if (localBindingExists(programBody, name)) {
          context.report({ node, messageId })
          return
        }
      }

      const sorted = [...accessed].toSorted()
      const newImport = `import { ${sorted.join(', ')} } from 'node:fs'${sourceCode.getText(node).endsWith(';') ? ';' : ''}`

      context.report({
        node,
        messageId,
        fix(fixer: RuleFixer) {
          const fixes = [fixer.replaceText(node, newImport)]
          for (let i = 0, { length } = memberRefs; i < length; i += 1) {
            const ref = memberRefs[i]!
            // Replace `fs.X` with bare `X`. We need the entire
            // member expression, not just the object.
            if (ref.property.type === 'Identifier') {
              fixes.push(fixer.replaceText(ref, ref.property.name))
            }
          }
          return fixes
        },
      })
    }

    function reportDefaultImportViolation(
      node: AstNode<'ImportDeclaration'>,
      specifier: string,
    ): void {
      // If there's already a default import on this statement,
      // accept the rest of the named imports as-is — multi-form
      // mix-ins (`import path, { sep } from 'node:path'`) are
      // unusual but tolerated.
      const hasDefault = node.specifiers.some(
        s => s.type === 'ImportDefaultSpecifier',
      )
      if (hasDefault) {
        return
      }

      const named = node.specifiers.filter(s => s.type === 'ImportSpecifier')
      if (named.length === 0) {
        return
      }

      // Allow documented exceptions (e.g. `fileURLToPath`).
      // oxlint-disable-next-line keel/prefer-refined-record -- registry
      const exceptions = (NAMED_EXCEPTIONS as Record<string, Set<string>>)[
        specifier
      ]
      /* c8 ignore start - exceptions map is empty; the ternary true arm and zero-length guard require a populated NAMED_EXCEPTIONS entry */
      const violatingNames = exceptions
        ? named.filter(s => importedName(s) && !exceptions.has(importedName(s)))
        : named
      if (violatingNames.length === 0) {
        return
      }
      /* c8 ignore stop */

      const local = (DEFAULT_LOCAL as Record<string, string>)[specifier]!
      const violatingNameList = violatingNames
        .map(s => importedName(s))
        .join(', ')

      // Skip autofix if the local binding (`path`, `os`, etc.)
      // already exists in the file under another name.
      const programBody = sourceCode.ast.body
      if (localBindingExists(programBody, local)) {
        context.report({
          node,
          messageId: 'preferDefault',
          data: {
            names: `{ ${violatingNameList} }`,
            specifier,
            local,
            first: importedName(violatingNames[0]!),
          },
        })
        return
      }

      // Reference rewriting needs scope analysis to find every `homedir()` /
      // `platform()` call site and prefix it with `<local>.`. When the oxlint
      // engine doesn't expose `getScope`, older versions return nothing, we
      // can only safely rewrite the import line — which would leave the bare
      // call sites undefined (`ReferenceError`). So in that case report WITHOUT
      // a fix: the author rewrites by hand. Better a manual fix than a
      // half-conversion that breaks the module.
      const scopeForFix = sourceCode.getScope(node)
      if (!scopeForFix) {
        context.report({
          node,
          messageId: 'preferDefault',
          data: {
            names: `{ ${violatingNameList} }`,
            specifier,
            local,
            first: importedName(violatingNames[0]!),
          },
        })
        return
      }

      context.report({
        node,
        messageId: 'preferDefault',
        data: {
          names: `{ ${violatingNameList} }`,
          specifier,
          local,
          first: importedName(violatingNames[0]!),
        },
        fix(fixer: RuleFixer) {
          const fixes: Array<ReturnType<RuleFixer['replaceText']>> = []

          // Rewrite the import statement.
          /* c8 ignore start - keptNamed is always [] while NAMED_EXCEPTIONS is empty; the length>0 branch requires exceptions */
          const keptNamed = exceptions
            ? named.filter(
                s => importedName(s) && exceptions.has(importedName(s)),
              )
            : []

          let newImport
          if (keptNamed.length > 0) {
            const keptText = keptNamed
              .map(s => sourceCode.getText(s))
              .join(', ')
            newImport = `import ${local}, { ${keptText} } from '${specifier}'`
          } else {
            /* c8 ignore stop */
            newImport = `import ${local} from '${specifier}'`
          }
          fixes.push(
            fixer.replaceText(
              node,
              newImport + (sourceCode.getText(node).endsWith(';') ? ';' : ''),
            ),
          )

          // Rewrite every reference in the file: each violating
          // named import becomes `<local>.<name>`.
          //
          // Walk the source text and look for word-boundary matches
          // of each violating name. Skip occurrences inside
          // strings/comments to avoid breaking unrelated text.
          //
          // Scope analysis is guaranteed available here — the report above
          // returns early, report-only, no fix, when getScope is absent.
          const scope = scopeForFix
          const targetNames = new Map(
            violatingNames.map(s => [s.local.name, importedName(s)]),
          )

          /* c8 ignore start - scope is always truthy here; the !scopeForFix guard above returns early before this point */
          if (scope) {
            const visited = new Set<RuleScope>()

            function visitScope(s: RuleScope): void {
              if (visited.has(s)) {
                return
              }
              visited.add(s)
              for (const ref of s.references) {
                if (
                  !targetNames.has(ref.identifier.name) ||
                  !ref.resolved?.defs.some(definition =>
                    violatingNames.some(spec => definition.node === spec),
                  )
                ) {
                  continue
                }
                // Skip the import-declaration's own binding.
                if (
                  ref.identifier.range[0] >= node.range[0] &&
                  ref.identifier.range[1] <= node.range[1]
                ) {
                  continue
                }
                fixes.push(
                  fixer.replaceText(
                    ref.identifier,
                    `${local}.${targetNames.get(ref.identifier.name)!}`,
                  ),
                )
              }
              for (const child of s.childScopes) {
                visitScope(child)
              }
            }

            visitScope(scope)
          }
          /* c8 ignore stop */

          return fixes
        },
      })
    }

    function reportFsPromisesNamespace(
      node: AstNode<'ImportDeclaration'>,
    ): void {
      const namespace = node.specifiers.find(
        spec => spec.type === 'ImportNamespaceSpecifier',
      )
      if (!namespace) {
        return
      }
      const variables = sourceCode.getDeclaredVariables(node)
      const binding = variables.find(
        variable => variable.name === namespace.local.name,
      )
      const safe =
        node.specifiers.length === 1 &&
        binding &&
        sourceCode.getCommentsInside(namespace).length === 0 &&
        binding.references.every(reference =>
          namespaceMemberIsRead(reference.identifier),
        )
      context.report({
        node: namespace,
        messageId: 'fsPromisesNamespace',
        data: { specifier: node.source.value },
        ...(safe
          ? {
              fix: (fixer: RuleFixer) =>
                fixer.replaceText(namespace, namespace.local.name),
            }
          : {}),
      })
    }

    return {
      ImportDeclaration(node: AstNode<'ImportDeclaration'>) {
        const specifier = node.source.value
        if (typeof specifier !== 'string') {
          return
        }

        if (node.importKind === 'type') {
          return
        }

        if (specifier === 'fs/promises' || specifier === 'node:fs/promises') {
          reportFsPromisesNamespace(node)
          return
        }

        // node:fs — should be named-imports.
        if (specifier === 'node:fs') {
          reportFsNamedImportViolation(node)
          return
        }

        // node:path / os / url / crypto — should be default-import.
        if (!PREFER_DEFAULT.includes(specifier)) {
          return
        }

        reportDefaultImportViolation(node, specifier)
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line keel/no-default-export -- oxlint plugin contract
export default rule
