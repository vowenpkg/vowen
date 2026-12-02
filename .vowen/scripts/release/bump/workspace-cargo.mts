/**
 * @file Cargo (`Cargo.toml`) workspace root resolution, path-dependency
 *   traversal, `[workspace.package]` version inheritance, and crate node
 *   parsing for mixed npm + Cargo release planning.
 */

import { existsSync, globSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { parse as parseToml } from 'smol-toml'

import { isStrictSemver } from './workspace-ranges.mts'

import type { SpanPath } from './span-edit.mts'
import type {
  BumpDependencyKind,
  WorkspaceNode,
  WorkspaceVersionPointer,
} from './workspace-ranges.mts'

type TomlTable = Record<string, unknown>

const CARGO_DEP_KINDS: ReadonlyArray<
  readonly [field: string, kind: BumpDependencyKind]
> = [
  ['dependencies', 'runtime'],
  ['build-dependencies', 'runtime'],
  ['dev-dependencies', 'dev'],
]

function asTable(value: unknown): TomlTable {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? { ...(value as TomlTable) }
    : {}
}

export function parseCargoToml(filePath: string): TomlTable {
  try {
    return asTable(
      parseToml(readFileSync(filePath, 'utf8').replace(/^\uFEFF/u, '')),
    )
  } catch (error) {
    throw new Error(
      `Invalid TOML in "${filePath}": ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    )
  }
}

function* cargoDependencyTables(
  manifest: TomlTable,
): Generator<
  readonly [
    field: string,
    kind: BumpDependencyKind,
    entries: TomlTable,
    spanPath: SpanPath,
  ]
> {
  for (const [key, kind] of CARGO_DEP_KINDS) {
    yield [key, kind, asTable(manifest[key]), [key]]
  }
  for (const [cfg, target] of Object.entries(asTable(manifest['target']))) {
    const targetTable = asTable(target)
    for (const [key, kind] of CARGO_DEP_KINDS) {
      yield [
        `target.'${cfg}'.${key}`,
        kind,
        asTable(targetTable[key]),
        ['target', cfg, key],
      ]
    }
  }
}

/**
 * Find the Cargo workspace root containing `dir`, stopping at `top`.
 */
export function findCargoWorkspaceRoot(
  dir: string,
  top: string,
): string | undefined {
  const manifest = parseCargoToml(path.join(dir, 'Cargo.toml'))
  const linkedWorkspace = asTable(manifest['package'])['workspace']
  if (typeof linkedWorkspace === 'string') {
    return path.resolve(dir, linkedWorkspace)
  }
  if (manifest['workspace']) {
    return dir
  }
  if (dir === top) {
    return undefined
  }
  const matchesList = (parent: string, rawPaths: unknown): boolean =>
    Array.isArray(rawPaths) &&
    rawPaths.some(entry => {
      if (typeof entry !== 'string') {
        return false
      }
      const candidates: string[] = /[*?[\]{}]/u.test(entry)
        ? globSync(entry, { cwd: parent }).map((match: string) =>
            path.resolve(parent, match),
          )
        : [path.resolve(parent, entry)]
      return candidates.some(
        base => dir === base || dir.startsWith(`${base}${path.sep}`),
      )
    })

  for (let parent = path.dirname(dir); ; parent = path.dirname(parent)) {
    const file = path.join(parent, 'Cargo.toml')
    const workspace = existsSync(file)
      ? parseCargoToml(file)['workspace']
      : undefined
    if (workspace) {
      const ws = asTable(workspace)
      if (
        matchesList(parent, ws['members']) ||
        !matchesList(parent, ws['exclude'])
      ) {
        return parent
      }
    }
    if (parent === top || parent === path.dirname(parent)) {
      return undefined
    }
  }
}

/**
 * Member and exclude globs declared by `[workspace]` in `<dir>/Cargo.toml`.
 */
export function discoverCargoWorkspaceMembers(
  dir: string,
):
  | { readonly include: readonly string[]; readonly exclude: readonly string[] }
  | undefined {
  const file = path.join(dir, 'Cargo.toml')
  if (!existsSync(file)) {
    return undefined
  }
  const manifest = parseCargoToml(file)
  if (!manifest['workspace']) {
    return undefined
  }
  const ws = asTable(manifest['workspace'])
  const toStrings = (value: unknown): string[] =>
    Array.isArray(value)
      ? value.filter((item): item is string => typeof item === 'string')
      : []
  const include = toStrings(ws['members'])
  if (manifest['package']) {
    include.push('.')
  }
  return { include, exclude: toStrings(ws['exclude']) }
}

/**
 * Path dependency directories referenced by `<dir>/Cargo.toml`, including
 * inherited workspace dependencies.
 */
export function cargoPathDependencies(dir: string, top: string): string[] {
  const manifest = parseCargoToml(path.join(dir, 'Cargo.toml'))
  const workspace = manifest['package']
    ? findCargoWorkspaceRoot(dir, top)
    : undefined
  const sharedDeps = workspace
    ? asTable(
        asTable(
          parseCargoToml(path.join(workspace, 'Cargo.toml'))['workspace'],
        )['dependencies'],
      )
    : {}
  const found: string[] = []
  for (const [, , entries] of cargoDependencyTables(manifest)) {
    for (const [key, entry] of Object.entries(entries)) {
      const spec = asTable(entry)
      const depPath =
        spec['workspace'] === true
          ? asTable(sharedDeps[key])['path']
          : spec['path']
      if (typeof depPath === 'string') {
        found.push(
          path.resolve(
            spec['workspace'] === true && workspace ? workspace : dir,
            depPath,
          ),
        )
      }
    }
  }
  return found
}

function resolveCargoCrateVersion(
  pkg: TomlTable,
  file: string,
  inherited: TomlTable,
  sharedFile: string | undefined,
): WorkspaceVersionPointer | undefined {
  if (typeof pkg['version'] === 'string') {
    if (!isStrictSemver(pkg['version'])) {
      throw new Error(`Invalid version "${pkg['version']}" in "${file}"`)
    }
    return { value: pkg['version'], file, path: ['package', 'version'] }
  }
  if (asTable(pkg['version'])['workspace'] !== true) {
    return undefined
  }
  const value = asTable(inherited['package'])['version']
  if (!sharedFile || typeof value !== 'string') {
    throw new Error(`Missing "workspace.package.version" field for "${file}"`)
  }
  if (!isStrictSemver(value)) {
    throw new Error(`Invalid version "${value}" in "${sharedFile}"`)
  }
  return {
    value,
    file: sharedFile,
    path: ['workspace', 'package', 'version'],
  }
}

function appendCargoCrateDependencies(
  crate: WorkspaceNode,
  manifest: TomlTable,
  inherited: TomlTable,
  sharedFile: string | undefined,
): void {
  for (const [field, kind, entries, tablePath] of cargoDependencyTables(
    manifest,
  )) {
    for (const [key, entry] of Object.entries(entries)) {
      if (typeof entry === 'string') {
        crate.deps.push({ name: key, kind })
        crate.ranges.push({
          file: crate.file,
          path: [...tablePath, key],
          field,
          dependency: key,
          from: entry,
          package: crate.name,
        })
        continue
      }
      const spec = asTable(entry)
      if (spec['workspace'] === true && sharedFile) {
        const base = asTable(inherited['dependencies'])[key]
        const name =
          typeof base === 'string'
            ? key
            : String(asTable(base)['package'] ?? key)
        const from = typeof base === 'string' ? base : asTable(base)['version']
        crate.deps.push({ name, kind })
        if (typeof from === 'string') {
          const spanPath: SpanPath =
            typeof base === 'string'
              ? ['workspace', 'dependencies', key]
              : ['workspace', 'dependencies', key, 'version']
          crate.ranges.push({
            file: sharedFile,
            path: spanPath,
            field: 'workspace.dependencies',
            dependency: name,
            from,
          })
        }
        continue
      }
      const name = typeof spec['package'] === 'string' ? spec['package'] : key
      crate.deps.push({ name, kind })
      if (typeof spec['version'] === 'string') {
        crate.ranges.push({
          file: crate.file,
          path: [...tablePath, key, 'version'],
          field,
          dependency: name,
          from: spec['version'],
          package: crate.name,
        })
      }
    }
  }
}

/**
 * Read a Cargo crate node from `<dir>/Cargo.toml`. Virtual workspace manifests
 * (with `[workspace]` and no `[package]`) return `undefined`.
 */
export function readCargoCrateNode(
  dir: string,
  top: string,
  warn: (message: string) => void,
): WorkspaceNode | undefined {
  const file = path.join(dir, 'Cargo.toml')
  if (!existsSync(file)) {
    return undefined
  }
  const manifest = parseCargoToml(file)
  if (!manifest['package'] && manifest['workspace']) {
    return undefined
  }

  const pkg = asTable(manifest['package'])
  if (typeof pkg['name'] !== 'string' || !pkg['name']) {
    warn(`Missing "package.name" field in "${file}"`)
    return undefined
  }

  const workspace = findCargoWorkspaceRoot(dir, top)
  const sharedFile = workspace ? path.join(workspace, 'Cargo.toml') : undefined
  const inherited = sharedFile
    ? asTable(parseCargoToml(sharedFile)['workspace'])
    : {}
  const inheritsVersion = asTable(pkg['version'])['workspace'] === true
  const version = resolveCargoCrateVersion(pkg, file, inherited, sharedFile)
  const publishField =
    asTable(pkg['publish'])['workspace'] === true
      ? asTable(inherited['package'])['publish']
      : pkg['publish']

  const crate: WorkspaceNode = {
    name: pkg['name'],
    ecosystem: 'cargo',
    dir,
    file,
    version,
    publish:
      publishField !== false &&
      !(Array.isArray(publishField) && publishField.length === 0),
    deps: [],
    ranges: [],
    inherits: inheritsVersion ? workspace : undefined,
    lock: workspace ?? dir,
  }

  appendCargoCrateDependencies(crate, manifest, inherited, sharedFile)
  return crate
}

export function discoverCargoNodes(
  root: string,
  top: string,
  warn: (message: string) => void,
  expandDirs: (
    rootDir: string,
    includeGlobs: readonly string[],
    excludeGlobs?: readonly string[],
  ) => string[],
  pushNode: (node: WorkspaceNode | undefined) => void,
): void {
  const cargoMembers = discoverCargoWorkspaceMembers(root)
  const cargoDirs = cargoMembers
    ? expandDirs(root, cargoMembers.include, cargoMembers.exclude)
    : existsSync(path.join(root, 'Cargo.toml'))
      ? [root]
      : []
  const cargoQueue = [...cargoDirs]
  const visitedCargo = new Set<string>()
  while (cargoQueue.length > 0) {
    const dir = cargoQueue.shift()!
    if (visitedCargo.has(dir)) {
      continue
    }
    visitedCargo.add(dir)
    const crate = readCargoCrateNode(dir, top, warn)
    if (!crate) {
      continue
    }
    pushNode(crate)
    for (const depDir of cargoPathDependencies(dir, top)) {
      if (
        !visitedCargo.has(depDir) &&
        existsSync(path.join(depDir, 'Cargo.toml')) &&
        (depDir === top || depDir.startsWith(`${top}${path.sep}`))
      ) {
        cargoQueue.push(depDir)
      }
    }
  }
}
