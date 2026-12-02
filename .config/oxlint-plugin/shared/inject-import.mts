/**
 * @file Shared helper for rule fixers that need to inject an `import { Name }
 *   from 'specifier'` statement (and optionally a matching hoisted `const`)
 *   into a file. Fixers call `summarizeImportTarget(programNode, importName)`
 *   to learn the file's current shape, then `appendImportFixes(...)` inside
 *   their `fix(fixer)` callback to add the missing pieces. ESLint's autofixer
 *   dedupes overlapping inserts at the same range, so multiple violations in
 *   the same file can each emit the import insertion safely — only one
 *   survives.
 */

import type { AstNode, RuleFix, RuleFixer } from '../lib/rule/types.mts'
import path from 'node:path'

export function vowenSourceSpecifier(
  filename: string,
  sourcePath: string,
): string {
  const source = path.resolve(process.cwd(), sourcePath)
  const relative = path
    .relative(path.dirname(path.resolve(filename)), source)
    .split(path.sep)
    .join('/')
  return relative.startsWith('.') ? relative : `./${relative}`
}

export interface ImportSummary {
  hasImport: boolean
  hasLocal: boolean
  lastImport: AstNode | undefined
  // The last named specifier of an existing value import from the SAME
  // specifier path, when the caller named one. Set only when a merge target
  // exists, so `appendImportFixes` can widen that statement instead of adding a
  // second import from the same module.
  sameSourceLastSpecifier: AstNode | undefined
}

export type FixerOp = RuleFix

/**
 * The last named value specifier of `stmt`, when `stmt` imports from exactly
 * `source` and can be widened. A type-only import is never a merge target:
 * widening it would make the injected value name type-only too, and the fixed
 * call would not resolve.
 */
function findMergeTargetSpecifier(
  stmt: AstNode<'ImportDeclaration'>,
  source: string,
): AstNode | undefined {
  if (
    stmt.importKind === 'type' ||
    !stmt.source ||
    stmt.source.value !== source ||
    !Array.isArray(stmt.specifiers)
  ) {
    return undefined
  }
  let lastSpecifier: AstNode | undefined
  for (const spec of stmt.specifiers) {
    if (spec.type === 'ImportSpecifier' && spec.importKind !== 'type') {
      lastSpecifier = spec
    }
  }
  return lastSpecifier
}

interface ImportBindingHits {
  hasImport: boolean
  hasLocal: boolean
}

/**
 * Whether an ImportDeclaration already brings in `importName` (from any
 * source) or already binds `localName` in module scope.
 */
function findImportBindingHits(
  stmt: AstNode<'ImportDeclaration'>,
  importName: string,
  localName: string | undefined,
): ImportBindingHits {
  let hasImport = false
  let hasLocal = false
  for (const spec of stmt.specifiers) {
    if (
      spec.type === 'ImportSpecifier' &&
      spec.imported.type === 'Identifier' &&
      spec.imported.name === importName
    ) {
      hasImport = true
    }
    if (
      localName &&
      spec.local &&
      spec.local.name === localName &&
      (spec.type === 'ImportDefaultSpecifier' ||
        spec.type === 'ImportNamespaceSpecifier' ||
        spec.type === 'ImportSpecifier')
    ) {
      hasLocal = true
    }
  }
  return { hasImport, hasLocal }
}

/**
 * Whether `stmt` is a top-level `function localName(){}` / `class localName{}`
 * (with or without `export`). Such a declaration collides with an injected
 * import — a file with its own `function existsSync(){}` must not get
 * `import { existsSync } from 'node:fs'` hoisted above it (TS2440).
 */
function declaresNamedFunctionOrClass(
  stmt: AstNode,
  localName: string,
): boolean {
  const declNode =
    stmt.type === 'ExportDefaultDeclaration' ||
    stmt.type === 'ExportNamedDeclaration'
      ? (stmt.declaration ?? stmt)
      : stmt
  return Boolean(
    (declNode.type === 'ClassDeclaration' ||
      declNode.type === 'FunctionDeclaration') &&
    declNode.id &&
    declNode.id.type === 'Identifier' &&
    declNode.id.name === localName,
  )
}

/**
 * Whether `stmt` is a top-level `const localName = ...` (with or without
 * `export`). The legacy walk only looked at a bare `VariableDeclaration`; an
 * `export const logger = ...` is an `ExportNamedDeclaration` whose
 * `.declaration` is the VariableDeclaration. Missing that branch made the
 * autofix inject a duplicate `const logger = ...` hoist into files that
 * already exported their own `logger`.
 */
function declaresNamedVariable(stmt: AstNode, localName: string): boolean {
  const varDecl =
    stmt.type === 'VariableDeclaration'
      ? stmt
      : stmt.type === 'ExportNamedDeclaration' &&
          stmt.declaration &&
          stmt.declaration.type === 'VariableDeclaration'
        ? stmt.declaration
        : undefined
  if (!varDecl) {
    return false
  }
  for (const decl of varDecl.declarations) {
    if (
      decl.id &&
      decl.id.type === 'Identifier' &&
      decl.id.name === localName
    ) {
      return true
    }
  }
  return false
}

/**
 * Walk a Program node body once and figure out: - the last top-level
 * ImportDeclaration node, or undefined - whether `importName` is already
 * imported (from ANY source) - whether a top-level `localName` identifier
 * already exists (any const/let/var or import-as-local with that name)
 *
 * Import detection ignores the specifier path: a file inside the lib package
 * itself imports `getDefaultLogger` from `'../logger'`, while a downstream repo
 * imports the same name from a Vowen source module.
 * Both resolve to the same identifier; either should count as "already
 * imported" so the autofix doesn't inject a duplicate (and broken — see issue
 * #64). The match is by `importName` + `localName`, so the specifier path is
 * not a parameter.
 *
 * `source` is separate and optional, and it is NOT used for detection. It only
 * names the module a merge would widen: when the file already imports something
 * from that exact path, adding a name belongs in that statement, not in a
 * second `import ... from` of the same module. Passing it wrong can only cost
 * the merge, never correctness.
 */
export function summarizeImportTarget(
  program: AstNode<'Program'>,
  importName: string,
  localName?: string | undefined,
  source?: string | undefined,
): ImportSummary {
  let lastImport: AstNode | undefined
  let hasImport = false
  let hasLocal = false
  let sameSourceLastSpecifier: AstNode | undefined
  for (const stmt of program.body) {
    if (stmt.type === 'ImportDeclaration') {
      lastImport = stmt
      if (source) {
        sameSourceLastSpecifier =
          findMergeTargetSpecifier(stmt, source) ?? sameSourceLastSpecifier
      }
      const hits = findImportBindingHits(stmt, importName, localName)
      hasImport = hasImport || hits.hasImport
      hasLocal = hasLocal || hits.hasLocal
      continue
    }
    if (!localName) {
      continue
    }
    if (declaresNamedFunctionOrClass(stmt, localName)) {
      hasLocal = true
      continue
    }
    if (declaresNamedVariable(stmt, localName)) {
      hasLocal = true
    }
  }
  return { hasImport, hasLocal, lastImport, sameSourceLastSpecifier }
}

/**
 * Build the fixer-side inserts for missing import + optional hoist. Returns an
 * array of fixer operations the caller appends to its own fix() return value.
 *
 * Summary — output of summarizeImportTarget() fixer — the fixer passed to
 * context.report({ fix }) importLine — the literal `import { ... } from '...'`
 * text hoistLine — optional; the literal `const x = ...()` text.
 *
 * `mergeName` is the bare name to add to an existing import from the same
 * module, when `summarizeImportTarget` was given a `source` and found one.
 * Widening that statement is preferred over appending a second import of the
 * same module: a duplicate-source import sorts wrong and reads as two module
 * graphs. Without `mergeName` the behavior is unchanged.
 */
export function appendImportFixes(
  summary: ImportSummary,
  fixer: RuleFixer,
  importLine: string,
  hoistLine?: string | undefined,
  mergeName?: string | undefined,
): FixerOp[] {
  const ops: FixerOp[] = []
  if (!summary.hasImport) {
    if (mergeName && summary.sameSourceLastSpecifier) {
      ops.push(
        fixer.insertTextAfter(
          summary.sameSourceLastSpecifier,
          `, ${mergeName}`,
        ),
      )
    } else if (summary.lastImport) {
      ops.push(fixer.insertTextAfter(summary.lastImport, `\n${importLine}`))
    } else {
      ops.push(fixer.insertTextBeforeRange([0, 0], `${importLine}\n`))
    }
  }
  if (hoistLine && !summary.hasLocal) {
    if (summary.lastImport) {
      ops.push(fixer.insertTextAfter(summary.lastImport, `\n\n${hoistLine}`))
    } else {
      ops.push(fixer.insertTextBeforeRange([0, 0], `${hoistLine}\n\n`))
    }
  }
  return ops
}
