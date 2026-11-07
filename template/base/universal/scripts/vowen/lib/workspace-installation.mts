import { existsSync, lstatSync, readFileSync, readlinkSync } from 'node:fs'
import path from 'node:path'

import { globSync } from '@fleet/lib-stable/globs/match'

import { isForeignNodeModulesSymlink } from '../doctor/node-modules-symlink/gap.mts'
import { parseListBlock } from './workspace-yaml.mts'

export interface WorkspaceDependencyGap {
  where: string
  dependency: string
  reason: string
}

interface InstallationOptions {
  platform?: string | undefined
  arch?: string | undefined
}

function readObject(filename: string): Record<string, unknown> {
  const value: unknown = JSON.parse(readFileSync(filename, 'utf8'))
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid package metadata')
  }
  return value as Record<string, unknown>
}

function names(value: unknown): string[] {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.keys(value)
    : []
}

function supports(values: unknown, current: string): boolean {
  if (!Array.isArray(values)) {
    return true
  }
  const strings = values.filter(
    (value): value is string => typeof value === 'string',
  )
  return (
    !strings.includes(`!${current}`) &&
    (!strings.some(value => !value.startsWith('!')) ||
      strings.includes(current) ||
      strings.includes('any'))
  )
}

function hasHoistedLinker(modules: string): boolean {
  try {
    const text = readFileSync(path.join(modules, '.modules.yaml'), 'utf8')
    if (text.trimStart().startsWith('{')) {
      return (
        (JSON.parse(text) as { nodeLinker?: unknown | undefined })
          .nodeLinker === 'hoisted'
      )
    }
    return /^nodeLinker:\s*['"]?hoisted['"]?\s*(?:#.*)?$/mu.test(text)
  } catch {
    return false
  }
}

function dependencyMetadata(
  directory: string,
  root: string,
  dependency: string,
  config: { hoisted: boolean },
): string | undefined {
  const opts = { __proto__: null, ...config } as typeof config
  let current = directory
  while (true) {
    const candidate = path.join(
      current,
      'node_modules',
      dependency,
      'package.json',
    )
    if (existsSync(candidate)) {
      return candidate
    }
    if (!opts.hoisted || current === root) {
      return undefined
    }
    const parent = path.dirname(current)
    if (parent === current) {
      return undefined
    }
    current = parent
  }
}

function workspaceDependencyGaps(
  directory: string,
  root: string,
  config: InstallationOptions & { hoisted: boolean },
): WorkspaceDependencyGap[] {
  const opts = { __proto__: null, ...config } as typeof config
  const gaps: WorkspaceDependencyGap[] = []
  const manifest = path.join(directory, 'package.json')
  let metadata: Record<string, unknown>
  try {
    metadata = readObject(manifest)
  } catch {
    gaps.push({
      where: manifest,
      dependency: '',
      reason: 'invalid workspace manifest',
    })
    return gaps
  }
  if (
    !supports(metadata['os'], opts.platform ?? process.platform) ||
    !supports(metadata['cpu'], opts.arch ?? process.arch)
  ) {
    return gaps
  }
  const optional = new Set(names(metadata['optionalDependencies']))
  const required = new Set([
    ...names(metadata['dependencies']),
    ...names(metadata['devDependencies']),
  ])
  for (const dependency of required) {
    if (optional.has(dependency)) {
      continue
    }
    if (!/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/iu.test(dependency)) {
      gaps.push({
        where: manifest,
        dependency,
        reason: 'invalid dependency name',
      })
      continue
    }
    const installed = dependencyMetadata(directory, root, dependency, {
      hoisted: opts.hoisted,
    })
    if (!installed) {
      gaps.push({
        where: manifest,
        dependency,
        reason: 'missing dependency link or target metadata',
      })
      continue
    }
    try {
      readObject(installed)
    } catch {
      gaps.push({
        where: manifest,
        dependency,
        reason: 'invalid installed package metadata',
      })
    }
  }
  return gaps
}

export function findWorkspaceDependencyGaps(
  root: string,
  options: InstallationOptions = {},
): WorkspaceDependencyGap[] {
  const resolvedRoot = path.resolve(root)
  const rootManifest = path.join(resolvedRoot, 'package.json')
  const rootModules = path.join(resolvedRoot, 'node_modules')
  const gaps: WorkspaceDependencyGap[] = []
  try {
    readObject(rootManifest)
  } catch {
    return [
      {
        where: rootManifest,
        dependency: '',
        reason: 'missing or invalid root manifest',
      },
    ]
  }
  try {
    if (lstatSync(rootModules).isSymbolicLink()) {
      const target = path.resolve(resolvedRoot, readlinkSync(rootModules))
      if (isForeignNodeModulesSymlink(resolvedRoot, target)) {
        return [
          {
            where: rootModules,
            dependency: '',
            reason: 'foreign root node_modules symlink',
          },
        ]
      }
    }
  } catch {
    // Missing directories produce dependency-specific findings below.
  }
  const workspace = path.join(resolvedRoot, 'pnpm-workspace.yaml')
  const patterns = existsSync(workspace)
    ? parseListBlock(readFileSync(workspace, 'utf8'), { blockKey: 'packages' })
    : []
  const includes = patterns.filter(pattern => !pattern.startsWith('!'))
  const excludes = patterns
    .filter(pattern => pattern.startsWith('!'))
    .map(pattern => pattern.slice(1))
  const directories = new Set([resolvedRoot])
  if (includes.length) {
    const found = globSync(includes, {
      cwd: resolvedRoot,
      dot: true,
      onlyDirectories: true,
      ignore: ['**/node_modules/**', ...excludes],
    })
    for (const directory of found) {
      const absolute = path.resolve(resolvedRoot, directory)
      if (existsSync(path.join(absolute, 'package.json'))) {
        directories.add(absolute)
      }
    }
  }
  const hoisted = hasHoistedLinker(rootModules)
  for (const directory of directories) {
    gaps.push(
      ...workspaceDependencyGaps(directory, resolvedRoot, {
        ...options,
        hoisted,
      }),
    )
  }
  return gaps
}

export function assertWorkspaceDependenciesInstalled(root: string): void {
  const gaps = findWorkspaceDependencyGaps(root)
  if (!gaps.length) {
    return
  }
  const foreign = gaps.some(
    gap => gap.reason === 'foreign root node_modules symlink',
  )
  const details = gaps.map(
    gap => `  ${gap.where}: ${gap.dependency || '(workspace)'} — ${gap.reason}`,
  )
  const error = new Error(
    [
      'Workspace dependencies are not installed correctly.',
      `Where: ${path.resolve(root)}`,
      'Saw missing or invalid dependency links; wanted installed dependencies for every workspace.',
      ...details,
      foreign
        ? 'Fix: unlink only the foreign node_modules symlink (leave its target untouched), then run pnpm install --frozen-lockfile in this checkout.'
        : 'Fix: run pnpm install --frozen-lockfile in this checkout.',
    ].join('\n'),
  )
  Object.assign(error, { code: 'ERR_WORKSPACE_DEPENDENCY_GAPS' })
  throw error
}
