/**
 * @file Primordials import/require emission for the codemod. Pure functions
 *   over source strings: locate the insertion point below leading
 *   shebang/JSDoc, merge-or-insert the `import { … } from '<specifier>'` (ESM)
 *   or `const { … } = require('<specifier>')` (CJS) block, and apply a batch of
 *   collected rewrite spans before emitting that block. Split out from
 *   `source-text.mts` so the AST/byte mechanics and the import-block authoring
 *   stay in separate domains.
 */

import { stripTypeScriptTypes } from 'node:module'
import { parse } from './acorn-wasm.mts'
import { buildByteToCharMap, skipTrivia } from './source-text.mts'

/**
 * Output format for the inserted primordials import block. `specifier` is
 * either a static string or a `(absFile) => string` function that computes a
 * per-file relative path. When `splitByLeaf` is set, one block is emitted per
 * leaf and the top-level `specifier` is ignored.
 */
export interface PrimordialsImportStyle {
  kind: 'cjs' | 'esm'
  specifier?: string | ((absFile: string) => string) | undefined
  aliasPrefix?: string | undefined
  splitByLeaf?:
    | {
        exportToLeaf: Map<string, string>
        leafSpecifier: (absFile: string, leaf: string) => string
      }
    | undefined
}

/**
 * The single-block form of {@link PrimordialsImportStyle}: the specifier is
 * already resolved to a string for the file being rewritten.
 */
export interface ResolvedImportStyle {
  kind: 'cjs' | 'esm'
  specifier: string
  aliasPrefix?: string | undefined
}

/**
 * Apply collected rewrites to `source`, then emit the primordials import block.
 *
 * Dedupes rewrite spans by `[start, end]` (acorn-wasm's compact_serialize can
 * surface the same node multiple times in the JSON tree), sorts them
 * back-to-front so applied positions stay valid, splices each replacement into
 * the source, and finally inserts the import / require block for every
 * primordial introduced, merging into an existing block when there is one.
 *
 * When `importStyle.splitByLeaf` is set, one import is emitted per leaf with
 * the leaf-resolved specifier; otherwise a single barrel import is emitted with
 * the resolved specifier, which is either a string or a per-file function.
 *
 * Returns the rewritten source plus whether an import was added.
 */
export function applyPrimordialsImports(
  source: string,
  rewrites: Array<{ start: number; end: number; replacement: string }>,
  usedPrimordials: Set<string>,
  importStyle: PrimordialsImportStyle,
  absPath: string,
): { newSource: string; importAdded: boolean } {
  const aliasPrefix = importStyle?.aliasPrefix ?? ''
  // Dedupe rewrites by [start, end] span. acorn-wasm's compact_serialize
  // can emit the same node object multiple times in the JSON tree
  // (children pointed at by sequential indices and by heap structs are
  // the same logical node), so a single physical Buffer.from(…) call
  // can show up 4× in the walk. Applying the same rewrite span 4×
  // works the first time (span [a, b] replaced once) but the 2nd, 3rd,
  // 4th iterations re-apply [a, b] in the already-rewritten string,
  // eating bytes past the new identifier and corrupting the file.
  // Dedupe before applying, then sort back-to-front.
  const seen = new Set<string>()
  const deduped: typeof rewrites = []
  for (let i = 0, { length } = rewrites; i < length; i += 1) {
    const r = rewrites[i]!
    const key = `${r.start}:${r.end}`
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    deduped.push(r)
  }
  deduped.sort((a, b) => b.start - a.start)
  let out = source
  for (let i = 0, { length } = deduped; i < length; i += 1) {
    const r = deduped[i]!
    out = out.slice(0, r.start) + r.replacement + out.slice(r.end)
  }

  // Add the import/require block. Find the last existing import (or
  // require, in CJS mode) and insert after it; if none, prepend.
  let newSource = out
  let importAdded = false
  if (importStyle.splitByLeaf) {
    // Group identifiers by leaf, emit one import per leaf with the
    // leaf-resolved specifier.
    const { exportToLeaf, leafSpecifier } = importStyle.splitByLeaf
    const byLeaf = new Map<string, string[]>()
    const idents = [...usedPrimordials].toSorted()
    for (let i = 0, { length } = idents; i < length; i += 1) {
      const id = idents[i]!
      const leaf = exportToLeaf.get(id)
      if (!leaf) {
        // A used primordial not in the leaf map means the surface
        // catalog and the leaf map drifted — skip it (the codemod
        // already filtered to `exported`, so this is an internal-
        // consistency error if it fires).
        continue
      }
      let arr = byLeaf.get(leaf)
      if (!arr) {
        arr = []
        byLeaf.set(leaf, arr)
      }
      arr.push(id)
    }
    // Sort leaves so emitted blocks are deterministic.
    const leaves = [...byLeaf.keys()].toSorted()
    for (let i = 0, { length } = leaves; i < length; i += 1) {
      const leaf = leaves[i]!
      const leafIdents = byLeaf.get(leaf)!.toSorted()
      const leafSpec = leafSpecifier(absPath, leaf)
      const out2 = ensureImports(newSource, leafIdents, {
        kind: importStyle.kind,
        specifier: leafSpec,
        aliasPrefix,
      })
      newSource = out2.newSource
      if (out2.importAdded) {
        importAdded = true
      }
    }
  } else {
    const resolvedSpecifier =
      typeof importStyle.specifier === 'function'
        ? importStyle.specifier(absPath)
        : importStyle.specifier!
    const result2 = ensureImports(newSource, [...usedPrimordials].toSorted(), {
      kind: importStyle.kind,
      specifier: resolvedSpecifier,
      aliasPrefix,
    })
    newSource = result2.newSource
    importAdded = result2.importAdded
  }
  return { newSource, importAdded }
}

/**
 * Insert the primordials import statement, or merge into an existing one.
 *
 * In ESM mode emits `import { X, Y } from '<specifier>'`. In CJS mode emits
 * `const { X, Y } = require('<specifier>')`. If a matching import (same shape,
 * same specifier) already exists in `source`, the new identifiers are merged
 * into its destructure list while retaining existing entries; otherwise the new
 * statement is inserted after the last existing import/require, or prepended if
 * neither exists.
 *
 * Returns the rewritten source and a boolean indicating whether anything was
 * added or changed, as opposed to the import already being present and
 * complete.
 */
export function ensureImports(
  source: string,
  identifiers: readonly string[],
  importStyle: ResolvedImportStyle,
): { newSource: string; importAdded: boolean } {
  const { kind, specifier } = importStyle
  const aliasPrefix: string = importStyle.aliasPrefix ?? ''
  const renderEntry = (name: string): string =>
    aliasPrefix
      ? kind === 'esm'
        ? `${name} as ${aliasPrefix}${name}`
        : `${name}: ${aliasPrefix}${name}`
      : name
  const { body, toChar } = moduleStatements(source)
  for (const statement of body) {
    const target =
      kind === 'esm'
        ? namedImportTarget(source, statement, specifier, toChar)
        : requireImportTarget(statement, specifier, toChar)
    if (!target) {
      continue
    }
    const { entries, insertAt, hasEntries } = target
    const missing = identifiers.filter(
      name =>
        !entries.some(
          entry =>
            entry.imported === name && entry.local === aliasPrefix + name,
        ),
    )
    if (missing.length === 0) {
      return { newSource: source, importAdded: false }
    }
    const additions = missing.toSorted().map(renderEntry).join(', ')
    const separator = hasEntries ? ', ' : ''
    return {
      newSource:
        source.slice(0, insertAt) +
        additions +
        separator +
        source.slice(insertAt),
      importAdded: true,
    }
  }

  // No matching import — insert after the last existing import-or-require.
  // We match either ESM imports or CJS require-shaped declarations so the
  // inserted block lands alongside the existing module-loading prologue.
  const lastEnd = findInsertionPoint(source)
  const list = identifiers.map(renderEntry).join(', ')
  const newStmt =
    kind === 'esm'
      ? `import { ${list} } from '${specifier}'\n`
      : `const { ${list} } = require('${specifier}')\n`
  if (lastEnd === 0) {
    return { newSource: newStmt + source, importAdded: true }
  }
  return {
    newSource:
      source.slice(0, lastEnd) + '\n' + newStmt + source.slice(lastEnd),
    importAdded: true,
  }
}

/**
 * Escape a string for use inside a regex character class / pattern.
 */
export function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Find the character offset right after the last import / require statement at
 * module scope. Returns the character offset right after the leading file-level
 * JSDoc / shebang block when no import/require is found, so callers prepend
 * BELOW the `@fileoverview` block instead of clobbering it.
 */
export function findInsertionPoint(source: string): number {
  const { body, toChar } = moduleStatements(source)
  let lastEnd = 0
  for (const statement of body) {
    if (
      statement.type === 'ImportDeclaration' ||
      (statement.type === 'VariableDeclaration' &&
        statement.declarations?.some(declaration =>
          isRequireCall(declaration.init),
        ))
    ) {
      lastEnd = Math.max(lastEnd, toChar(statement.end))
    }
  }
  return lastEnd || leadingCommentEnd(source)
}

interface ModuleEntry {
  type: string
  start: number
  end: number
  name?: string
  value?: unknown
  computed?: boolean
  imported?: ModuleEntry
  local?: { name: string }
  key?: ModuleEntry
  left?: ModuleEntry
  source?: { value: unknown }
  specifiers?: ModuleEntry[]
  properties?: ModuleEntry[]
  declarations?: Array<{ id: ModuleEntry; init?: ModuleEntry }>
  callee?: ModuleEntry
  arguments?: ModuleEntry[]
}

interface MergeTarget {
  entries: Array<{ imported: string; local: string }>
  insertAt: number
  hasEntries: boolean
}

function namedImportTarget(
  source: string,
  statement: ModuleEntry,
  specifier: string,
  toChar: (offset: number) => number,
): MergeTarget | undefined {
  if (
    statement.type !== 'ImportDeclaration' ||
    statement.source?.value !== specifier
  ) {
    return undefined
  }
  const named = (statement.specifiers ?? []).filter(
    entry => entry.type === 'ImportSpecifier',
  )
  if (named.length) {
    return {
      entries: named.map(entry => ({
        imported: entry.imported!.name ?? String(entry.imported!.value),
        local: entry.local!.name,
      })),
      insertAt: toChar(named[0]!.start),
      hasEntries: true,
    }
  }
  if ((statement.specifiers ?? []).length === 0) {
    const opening = skipTrivia(
      source,
      toChar(statement.start) + 'import'.length,
    )
    if (source[opening] === '{') {
      return { entries: [], insertAt: opening + 1, hasEntries: false }
    }
  }
  return undefined
}

function isRequireCall(init: ModuleEntry | undefined): boolean {
  return (
    init?.type === 'CallExpression' &&
    init.callee?.type === 'Identifier' &&
    init.callee.name === 'require'
  )
}

function requireImportTarget(
  statement: ModuleEntry,
  specifier: string,
  toChar: (offset: number) => number,
): MergeTarget | undefined {
  if (statement.type !== 'VariableDeclaration') {
    return undefined
  }
  for (const declaration of statement.declarations ?? []) {
    const init = declaration.init
    if (
      declaration.id.type !== 'ObjectPattern' ||
      !isRequireCall(init) ||
      init!.arguments?.length !== 1 ||
      init!.arguments[0]?.value !== specifier
    ) {
      continue
    }
    const properties = declaration.id.properties ?? []
    // Adding a key to this pattern would change the existing rest object's value.
    if (properties.some(property => property.type === 'RestElement')) {
      continue
    }
    return {
      entries: properties
        .filter(property => property.type === 'Property' && !property.computed)
        .map(property => ({
          imported: property.key!.name ?? String(property.key!.value),
          local: propertyLocalName(property),
        })),
      insertAt: properties.length
        ? toChar(properties[0]!.start)
        : toChar(declaration.id.start) + 1,
      hasEntries: properties.length > 0,
    }
  }
  return undefined
}

function propertyLocalName(property: ModuleEntry): string {
  const value = property.value as ModuleEntry | undefined
  return value?.type === 'Identifier' ? value.name! : (value?.left?.name ?? '')
}

/**
 * Parse only actual module statements; type stripping preserves offsets.
 */
function moduleStatements(source: string): {
  body: ModuleEntry[]
  toChar: (offset: number) => number
} {
  const options = {
    ecmaVersion: 'latest',
    sourceType: 'module',
    ranges: true,
    allowHashBang: true,
    allowAwaitOutsideFunction: true,
  }
  let ast: { body: ModuleEntry[] }
  try {
    ast = parse(source, options) as typeof ast
  } catch {
    ast = parse(
      stripTypeScriptTypes(source, { mode: 'strip' }),
      options,
    ) as typeof ast
  }
  const offsets = buildByteToCharMap(source)
  return { body: ast.body, toChar: offset => offsets?.[offset] ?? offset }
}

export function leadingCommentEnd(source: string): number {
  // No imports/requires — skip past leading shebang + leading JSDoc /
  // line-comment block so the inserted import lands BELOW the
  // `@fileoverview` doc, not above it.
  let pos = 0
  // Shebang line.
  if (source.startsWith('#!')) {
    const nl = source.indexOf('\n', pos)
    pos = nl === -1 ? source.length : nl + 1
  }
  // Leading whitespace.
  while (pos < source.length && /\s/.test(source[pos]!)) {
    pos++
  }
  // Leading block comment (`/** … */` or `/* … */`).
  if (source.startsWith('/*', pos)) {
    const close = source.indexOf('*/', pos)
    if (close !== -1) {
      pos = close + 2
      // Consume the trailing newline so the inserted import goes on a
      // fresh line.
      if (source.charCodeAt(pos) === 10 /* '\n' */) {
        pos++
      }
    } else {
      // Unterminated — fall back to prepend.
      pos = 0
    }
  } else if (source.startsWith('//', pos)) {
    // Leading line-comment block.
    while (source.startsWith('//', pos)) {
      const nl = source.indexOf('\n', pos)
      pos = nl === -1 ? source.length : nl + 1
    }
  } else {
    // No leading comment — prepend at top.
    pos = 0
  }
  return pos
}
