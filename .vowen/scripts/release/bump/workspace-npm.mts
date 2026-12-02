/**
 * @file Npm (`package.json` and `pnpm-workspace.yaml`) workspace discovery,
 *   directory glob expansion, and package node parsing.
 */

import { existsSync, globSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

import { parse as parseYaml } from 'yaml'

import { isStrictSemver } from './workspace-ranges.mts'

import type {
  BumpDependencyKind,
  WorkspaceNode,
  WorkspaceVersionPointer,
} from './workspace-ranges.mts'

const NPM_DEP_FIELDS: ReadonlyArray<
  readonly [field: string, kind: BumpDependencyKind]
> = [
  ['dependencies', 'runtime'],
  ['peerDependencies', 'runtime'],
  ['optionalDependencies', 'runtime'],
  ['devDependencies', 'dev'],
]

export function parseJsonManifest(filePath: string): Record<string, unknown> {
  let value: unknown
  try {
    value = JSON.parse(readFileSync(filePath, 'utf8').replace(/^\uFEFF/u, ''))
  } catch (error) {
    throw new Error(
      `Invalid JSON in "${filePath}": ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    )
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`"${filePath}" must hold a JSON object`)
  }
  return { ...(value as Record<string, unknown>) }
}

/**
 * Workspace member globs declared by `package.json` or `pnpm-workspace.yaml`.
 */
export function discoverNpmWorkspaceGlobs(root: string): string[] | undefined {
  let found: string[] | undefined
  const append = (list: unknown): void => {
    if (!Array.isArray(list)) {
      return
    }
    const items = list.filter(
      (item): item is string => typeof item === 'string',
    )
    found = [...(found ?? []), ...items]
  }

  const pkgPath = path.join(root, 'package.json')
  if (existsSync(pkgPath)) {
    const manifest = parseJsonManifest(pkgPath)
    const { workspaces } = manifest
    append(
      Array.isArray(workspaces)
        ? workspaces
        : workspaces !== null && typeof workspaces === 'object'
          ? Reflect.get(workspaces, 'packages')
          : undefined,
    )
  }

  const pnpmWorkspacePath = path.join(root, 'pnpm-workspace.yaml')
  if (existsSync(pnpmWorkspacePath)) {
    const parsed: unknown = parseYaml(readFileSync(pnpmWorkspacePath, 'utf8'))
    if (parsed !== null && typeof parsed === 'object') {
      append(Reflect.get(parsed, 'packages'))
    }
  }

  return found
}

/**
 * Read a `package.json` node in `dir`, if present.
 */
export function readNpmPackageNode(
  dir: string,
  warn: (message: string) => void,
): WorkspaceNode | undefined {
  const file = path.join(dir, 'package.json')
  if (!existsSync(file)) {
    return undefined
  }
  const value = parseJsonManifest(file)
  if (typeof value['name'] !== 'string' || !value['name']) {
    warn(`Missing "name" field in "${file}"`)
    return undefined
  }

  let version: WorkspaceVersionPointer | undefined
  if (value['version'] !== undefined) {
    if (
      typeof value['version'] !== 'string' ||
      !isStrictSemver(value['version'])
    ) {
      throw new Error(
        `Invalid version ${JSON.stringify(value['version'])} in "${file}"`,
      )
    }
    version = { value: value['version'], file, path: ['version'] }
  }

  const node: WorkspaceNode = {
    name: value['name'],
    ecosystem: 'npm',
    dir,
    file,
    version,
    publish: value['private'] !== true,
    deps: [],
    ranges: [],
  }

  for (const [field, kind] of NPM_DEP_FIELDS) {
    const deps = value[field]
    if (deps === null || typeof deps !== 'object' || Array.isArray(deps)) {
      continue
    }
    for (const [depName, spec] of Object.entries(
      deps as Record<string, unknown>,
    )) {
      if (typeof spec !== 'string' || spec.startsWith('npm:')) {
        continue
      }
      node.deps.push({ name: depName, kind })
      node.ranges.push({
        file,
        path: [field, depName],
        field,
        dependency: depName,
        from: spec,
        package: node.name,
      })
    }
  }

  return node
}

export function expandWorkspaceDirectories(
  root: string,
  includeGlobs: readonly string[],
  excludeGlobs: readonly string[] = [],
): string[] {
  const positive: string[] = []
  const negative: string[] = [...excludeGlobs]
  for (const pattern of includeGlobs) {
    if (pattern.startsWith('!')) {
      negative.push(pattern.slice(1))
    } else {
      positive.push(pattern)
    }
  }

  const excluded = new Set<string>()
  for (const pattern of negative) {
    const matches =
      pattern === '.'
        ? [root]
        : globSync(pattern, { cwd: root }).map((entry: string) =>
            path.resolve(root, entry),
          )
    for (const dir of matches) {
      excluded.add(dir)
    }
  }

  const dirs = new Set<string>()
  for (const pattern of positive) {
    const matches =
      pattern === '.'
        ? [root]
        : globSync(pattern, { cwd: root }).map((entry: string) =>
            path.resolve(root, entry),
          )
    for (const dir of matches) {
      if (excluded.has(dir)) {
        continue
      }
      if (existsSync(dir) && statSync(dir).isDirectory()) {
        dirs.add(dir)
      }
    }
  }
  return [...dirs].toSorted()
}
