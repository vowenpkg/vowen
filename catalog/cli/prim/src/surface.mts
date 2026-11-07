import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs'
import path from 'node:path'
import { stripTypeScriptTypes } from 'node:module'
import { parse } from './acorn-wasm.mts'
import { buildByteToCharMap } from './source-text.mts'
import { isPathWithinRoot } from '../lib/paths/predicates.mjs'

import { GLOBAL_RECORD } from './globals.mts'

/**
 * A global read off `globalThis` by name. Only its prototype is inspected, so
 * that is all this names.
 */
export interface GlobalWithPrototype {
  prototype?: unknown | undefined
}

/**
 * @param {string} sourcePath - Path to a primordials source file (.ts or .js).
 *
 * @returns {Set<string>}
 */
// Globals whose static + prototype methods get reflectively copied
// into Node's bootstrap primordials. Sourced from
// `lib/internal/per_context/primordials.js` in the Node tree. Keep
// this list in sync with what `prim` should consider "available" when
// scanning Node bootstrap code.
const NODE_PRIMORDIAL_GLOBALS = [
  'AggregateError',
  'Array',
  'ArrayBuffer',
  'BigInt',
  'BigInt64Array',
  'BigUint64Array',
  'Boolean',
  'DataView',
  'Date',
  'Error',
  'EvalError',
  'FinalizationRegistry',
  'Float32Array',
  'Float64Array',
  'Function',
  'Int16Array',
  'Int32Array',
  'Int8Array',
  'Map',
  'Number',
  'Object',
  'Promise',
  'RangeError',
  'ReferenceError',
  'RegExp',
  'Set',
  'String',
  'Symbol',
  'SyntaxError',
  'TypeError',
  'URIError',
  'Uint16Array',
  'Uint32Array',
  'Uint8Array',
  'Uint8ClampedArray',
  'WeakMap',
  'WeakRef',
  'WeakSet',
]

// Namespace objects whose static methods get copied as `<Name><Method>`.
const NODE_PRIMORDIAL_NAMESPACES = [
  'Atomics',
  'JSON',
  'Math',
  'Proxy',
  'Reflect',
]

export function capitalize(s: string): string {
  if (!s) {
    return s
  }
  return s[0]!.toUpperCase() + s.slice(1)
}

export function collectNamespacePrimordials(exports: Set<string>): void {
  for (let i = 0, { length } = NODE_PRIMORDIAL_NAMESPACES; i < length; i += 1) {
    const ns = NODE_PRIMORDIAL_NAMESPACES[i]!
    const original = GLOBAL_RECORD[ns]
    if (!original) {
      continue
    }
    for (const propName of Object.getOwnPropertyNames(original)) {
      if (propName === 'constructor' || propName === 'prototype') {
        continue
      }
      const descriptor = Object.getOwnPropertyDescriptor(original, propName)
      if (descriptor && 'value' in descriptor) {
        exports.add(`${ns}${capitalize(propName)}`)
      }
    }
  }
}

/**
 * Compute the full set of primordials Node's bootstrap installs by enumerating
 * the static + prototype methods of the upstream globals. This mirrors what
 * `lib/internal/per_context/primordials.js` does at runtime via
 * `copyPropsRenamed` + `copyPrototype` helpers — names like `ArrayPrototypeMap`
 * aren't directly assigned in the source but installed by reflection, so
 * name-only regex parsing misses them.
 */
export function deriveNodeBootstrapSurface() {
  const exports = new Set<string>()

  collectNamespacePrimordials(exports)

  for (let i = 0, { length } = NODE_PRIMORDIAL_GLOBALS; i < length; i += 1) {
    const name = NODE_PRIMORDIAL_GLOBALS[i]!
    const original = GLOBAL_RECORD[name] as GlobalWithPrototype | undefined
    if (!original) {
      continue
    }
    // Static side: `<Name>` itself + `<Name><Method>` for each static
    // method.
    exports.add(name)
    for (const propName of Object.getOwnPropertyNames(original)) {
      if (
        propName === 'length' ||
        propName === 'name' ||
        propName === 'prototype'
      ) {
        continue
      }
      exports.add(`${name}${capitalize(propName)}`)
    }
    // Prototype side: `<Name>Prototype<Method>` for each prototype method.
    if (original.prototype) {
      for (const propName of Object.getOwnPropertyNames(original.prototype)) {
        if (propName === 'constructor') {
          continue
        }
        exports.add(`${name}Prototype${capitalize(propName)}`)
      }
    }
  }

  // Safe* wrappers Node installs via makeSafe.
  for (const safe of [
    'SafeMap',
    'SafeWeakMap',
    'SafeSet',
    'SafeWeakSet',
    'SafeFinalizationRegistry',
    'SafeWeakRef',
    'SafeArrayIterator',
    'SafeStringIterator',
    'SafePromisePrototypeFinally',
    'SafePromiseAll',
    'SafePromiseAllReturnVoid',
    'SafePromiseAllReturnArrayLike',
    'SafePromiseAllSettled',
    'SafePromiseAllSettledReturnVoid',
    'SafePromiseAny',
    'SafePromiseRace',
    'SafePromisePrototypeCatch',
  ]) {
    exports.add(safe)
  }

  // Misc helpers Node exposes directly.
  for (const helper of [
    'uncurryThis',
    'applyBind',
    'makeSafe',
    'IteratorPrototype',
    'AsyncIteratorPrototype',
    'globalThis',
  ]) {
    exports.add(helper)
  }

  return exports
}

/**
 * Find a usable primordials source.
 *
 * Explicit sources remain inside the target. Otherwise use its installed
 * package.
 *
 * @param {string} targetRoot - The repo being audited.
 * @param {string} [surfacePath] - Explicit path to a primordials source file.
 *
 * @returns {{ source: string; exports: Set<string> }}
 */
export function loadPrimordialsSurface(
  targetRoot: string,
  surfacePath?: string | undefined,
) {
  if (surfacePath) {
    const resolved = path.resolve(targetRoot, surfacePath)
    if (
      !existsSync(resolved) ||
      !isPathWithinRoot(realpathSync(resolved), realpathSync(targetRoot))
    ) {
      throw new Error(
        `Primordials surface is unavailable or external. Where: ${resolved}. Saw a missing or external source; wanted a source inside ${targetRoot}. Fix: provide a contained --surface path.`,
      )
    }
    return { __proto__: null, source: resolved, ...parseExports(resolved) }
  }
  for (const relative of [
    'scripts/vowen/lib/primordials',
    'scripts/vowen/utilities/primordials',
  ]) {
    const local = path.join(targetRoot, relative)
    if (existsSync(local)) {
      return { __proto__: null, source: local, ...parseExports(local) }
    }
  }
  throw new Error(
    'No local primordial surface. Inline the primordial helpers or pass a contained --surface directory.',
  )
}

export interface ParsedPrimordialsSurface {
  exports: Set<string>
  nullable: Set<string>
  exportToLeaf: Map<string, string>
}

export function surfaceFiles(sourcePath: string): string[] {
  if (statSync(sourcePath).isFile()) {
    return [sourcePath]
  }
  return readdirSync(sourcePath)
    .toSorted()
    .filter(
      name =>
        ['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts'].includes(
          path.extname(name),
        ) && !name.endsWith('.d.ts'),
    )
    .map(name => {
      const file = path.join(sourcePath, name)
      if (!isPathWithinRoot(realpathSync(file), realpathSync(sourcePath))) {
        throw new Error('Primordial leaf escapes its source directory')
      }
      return file
    })
    .filter(file => statSync(file).isFile())
}
type SurfaceNode = {
  type?: string
  name?: string
  value?: SurfaceNode | string
  argument?: SurfaceNode
  left?: SurfaceNode
  right?: SurfaceNode
  object?: SurfaceNode
  property?: SurfaceNode
  computed?: boolean
  properties?: SurfaceNode[] | null
  elements?: SurfaceNode[] | null
  id?: SurfaceNode
  init?: SurfaceNode
  end?: number
  start?: number
  expression?: SurfaceNode
  declaration?: SurfaceNode
  declarations?: SurfaceNode[]
  specifiers?: SurfaceNode[]
  exported?: SurfaceNode
  body?: SurfaceNode[]
}
type SurfaceProgram = { body: SurfaceNode[] }

function exportedBindings(
  pattern: SurfaceNode | undefined,
  result: Set<string>,
): void {
  if (!pattern) {
    return
  }
  if (pattern.type === 'Identifier') {
    if (pattern.name) {
      result.add(pattern.name)
    }
    return
  }
  if (pattern.type === 'Property') {
    if (typeof pattern.value !== 'string') {
      exportedBindings(pattern.value, result)
    }
    return
  }
  if (pattern.type === 'RestElement') {
    exportedBindings(pattern.argument, result)
    return
  }
  if (pattern.type === 'AssignmentPattern') {
    exportedBindings(pattern.left, result)
    return
  }
  for (const child of pattern.properties || pattern.elements || []) {
    exportedBindings(child, result)
  }
}
function collectAssignmentName(
  statement: SurfaceNode,
  names: Set<string>,
): void {
  const assignment =
    statement.type === 'ExpressionStatement' ? statement.expression : undefined
  if (
    assignment?.type === 'AssignmentExpression' &&
    assignment.left?.type === 'MemberExpression' &&
    assignment.left.object?.name === 'primordials' &&
    !assignment.left.computed &&
    assignment.left.property?.name
  ) {
    names.add(assignment.left.property.name)
  }
}

function collectVariableExports(
  declarations: SurfaceNode[],
  text: string,
  toChar: (offset: number) => number,
  nullable: Set<string>,
  names: Set<string>,
): void {
  for (const item of declarations) {
    exportedBindings(item.id, names)
    if (item.id?.type !== 'Identifier' || !item.id.name || !item.init) {
      continue
    }
    const type = text
      .slice(toChar(item.id.end || 0), toChar(item.init.start || 0))
      .replace(/['"][^'"]*['"]/g, '')
    if (/^\s*:[\s\S]*\bundefined\b/.test(type)) {
      nullable.add(item.id.name)
    }
  }
}

function collectExportSpecifiers(
  statement: SurfaceNode,
  names: Set<string>,
): void {
  for (const item of statement.specifiers || []) {
    const exportedName =
      item.exported?.name ||
      (typeof item.exported?.value === 'string'
        ? item.exported.value
        : undefined)
    if (exportedName) {
      names.add(exportedName)
    }
  }
}

function collectExportNames(
  statement: SurfaceNode,
  text: string,
  toChar: (offset: number) => number,
  nullable: Set<string>,
  names: Set<string>,
): void {
  if (statement.type !== 'ExportNamedDeclaration') {
    return
  }
  const declaration = statement.declaration
  if (declaration?.type === 'VariableDeclaration') {
    collectVariableExports(
      declaration.declarations || [],
      text,
      toChar,
      nullable,
      names,
    )
  } else if (declaration?.id?.name) {
    names.add(declaration.id.name)
  }
  collectExportSpecifiers(statement, names)
}

function parseLeaf(file: string, nullable: Set<string>): Set<string> {
  const text = readFileSync(file, 'utf8')
  const source = ['.ts', '.mts', '.cts'].includes(path.extname(file))
    ? stripTypeScriptTypes(text)
    : text
  const program = parse(source, {
    ecmaVersion: 'latest',
    sourceType: 'module',
  }) as SurfaceProgram
  const names = new Set<string>()
  const offsets = buildByteToCharMap(source)
  const toChar = (offset: number) => offsets?.[offset] ?? offset
  for (const statement of program.body) {
    collectAssignmentName(statement, names)
    collectExportNames(statement, text, toChar, nullable, names)
  }
  return names
}
export function parseExports(sourcePath: string): ParsedPrimordialsSurface {
  const exports = new Set<string>(),
    nullable = new Set<string>(),
    exportToLeaf = new Map<string, string>()
  for (const file of surfaceFiles(sourcePath)) {
    for (const name of parseLeaf(file, nullable)) {
      exports.add(name)
      exportToLeaf.set(name, path.basename(file))
    }
  }
  if (
    sourcePath.includes('per_context/primordials') ||
    sourcePath.endsWith('/bootstrap-surface.mjs')
  ) {
    for (const name of deriveNodeBootstrapSurface()) {
      exports.add(name)
    }
  }
  return { __proto__: null, exports, nullable, exportToLeaf }
}
export function readSurfaceSources(
  sourcePath: string,
  exportToLeaf: Map<string, string>,
): string {
  const surface = parseExports(sourcePath)
  for (const [name, leaf] of surface.exportToLeaf) {
    exportToLeaf.set(name, leaf)
  }
  return surfaceFiles(sourcePath)
    .map(file => readFileSync(file, 'utf8'))
    .join('\n')
}
