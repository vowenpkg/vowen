import { realpathSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { whichSync } from './which.mts'

export interface SanitizedExecutableOptions {
  env?: NodeJS.ProcessEnv | undefined
  excludeShadowBins?: boolean | undefined
  pathExt?: string | undefined
  untrustedRoot?: string | undefined
  untrustedFallback?: 'all' | 'none' | 'shadowBins' | undefined
  useOutermostGitRoot?: boolean | undefined
}

export interface SanitizedExecutableResult {
  binPath: string | undefined
  env: NodeJS.ProcessEnv
  searchPath: string
  trusted: boolean
  unsafeEntries: string[]
}

function readRealPath(value: string): string | undefined {
  try {
    return realpathSync(value)
  } catch {
    return undefined
  }
}

function normalized(value: string): string {
  const result = path.resolve(value).replaceAll('\\', '/')
  return process.platform === 'win32' ? result.toLowerCase() : result
}

function withinRoot(candidate: string, root: string): boolean {
  const target = normalized(candidate)
  const base = normalized(root)
  return target === base || target.startsWith(`${base.replace(/\/$/u, '')}/`)
}

function isPath(value: string): boolean {
  return (
    value === '.' ||
    value === '..' ||
    path.isAbsolute(value) ||
    /^[a-z]:[\\/]/iu.test(value) ||
    value.startsWith('\\\\') ||
    (/[\\/]/u.test(value) && !/^@[^/]+\/[^/]+$/u.test(value))
  )
}

function isShadowBin(value: string | undefined): boolean {
  return Boolean(value && normalized(value).includes('/node_modules/.bin'))
}

function pathEnvKey(env: NodeJS.ProcessEnv): string | undefined {
  if (env.PATH !== undefined) {
    return 'PATH'
  }
  return Object.keys(env).find(key => key.toLowerCase() === 'path')
}

function replacePath(
  env: NodeJS.ProcessEnv,
  searchPath: string,
  key: string | undefined,
): NodeJS.ProcessEnv {
  const next = { ...env }
  for (const candidate of Object.keys(next)) {
    if (candidate.toLowerCase() === 'path') {
      delete next[candidate]
    }
  }
  next[key ?? 'PATH'] = searchPath
  return next
}

function resolveUntrustedRoot(
  root: string,
  useOutermostGitRoot: boolean,
): string | undefined {
  const real = readRealPath(root)
  if (!real) {
    return undefined
  }
  let widened = real
  if (useOutermostGitRoot) {
    let current = real
    while (true) {
      try {
        // A .git file is valid for linked worktrees as well as a .git directory.
        realpathSync(path.join(current, '.git'))
        widened = current
      } catch {
        // Continue walking; the outermost marker is the last one found.
      }
      const parent = path.dirname(current)
      if (parent === current) {
        break
      }
      current = parent
    }
  }
  return path.dirname(widened) === widened ? undefined : widened
}

export function isTrustedTarget(
  target: string,
  untrustedRoot: string | undefined,
): boolean {
  if (!untrustedRoot) {
    return true
  }
  const real = readRealPath(target)
  return !real || !withinRoot(real, untrustedRoot)
}

export function probePathEntries(
  command: string,
  entries: readonly string[],
  untrustedRoot: string | undefined,
  poisoned: Set<string>,
  pathExt: string | undefined,
): string | undefined {
  for (const entry of entries) {
    const found = whichSync(command, {
      all: true,
      path: entry,
      ...(pathExt ? { pathExt } : {}),
    })
    const hits = Array.isArray(found)
      ? found
      : typeof found === 'string'
        ? [found]
        : []
    for (const hit of hits) {
      if (normalized(path.dirname(hit)) !== normalized(entry)) {
        continue
      }
      const real = readRealPath(hit)
      if (!real) {
        continue
      }
      if (untrustedRoot && withinRoot(real, untrustedRoot)) {
        poisoned.add(entry)
        break
      }
      return hit
    }
  }
  return undefined
}

interface ClassifiedPathEntries {
  searchable: string[]
  trusted: string[]
  unsafe: string[]
}

function classifyPathEntries(
  rawPath: string,
  untrustedRoot: string | undefined,
  excludeShadowBins: boolean,
): ClassifiedPathEntries {
  const searchable: string[] = []
  const trusted: string[] = []
  const unsafe: string[] = []
  for (const rawEntry of rawPath.split(path.delimiter)) {
    const entry = rawEntry.replace(/^['"]|['"]$/gu, '')
    if (!entry || entry === '.' || !path.isAbsolute(entry)) {
      unsafe.push(rawEntry)
      continue
    }
    searchable.push(entry)
    const real = readRealPath(entry)
    if (
      !real ||
      (untrustedRoot && withinRoot(real, untrustedRoot)) ||
      (excludeShadowBins && (isShadowBin(entry) || isShadowBin(real)))
    ) {
      unsafe.push(rawEntry)
      continue
    }
    trusted.push(entry)
  }
  return { searchable, trusted, unsafe }
}

interface ResolvedCandidate {
  binPath: string | undefined
  poisoned: Set<string>
  trusted: boolean
}

function findTrustedCandidate(
  command: string,
  trustedEntries: string[],
  searchableEntries: string[],
  untrustedRoot: string | undefined,
  fallback: SanitizedExecutableOptions['untrustedFallback'],
  pathExt: string | undefined,
): ResolvedCandidate {
  const poisoned = new Set<string>()
  if (isPath(command)) {
    const binPath = path.resolve(command)
    return {
      binPath,
      poisoned,
      trusted: isTrustedTarget(binPath, untrustedRoot),
    }
  }
  let binPath = probePathEntries(
    command,
    trustedEntries,
    untrustedRoot,
    poisoned,
    pathExt,
  )
  let trusted = true
  if (!binPath && fallback !== 'none') {
    binPath = probePathEntries(
      command,
      searchableEntries.filter(
        entry =>
          !poisoned.has(entry) &&
          (fallback === 'all' ||
            isShadowBin(entry) ||
            isShadowBin(readRealPath(entry))),
      ),
      undefined,
      new Set<string>(),
      pathExt,
    )
    trusted = false
  }
  if (!binPath) {
    trusted = false
  }
  return { binPath, poisoned, trusted }
}

export function resolveSanitizedExecutable(
  command: string,
  options?: SanitizedExecutableOptions | undefined,
): SanitizedExecutableResult {
  const opts = options ?? {}
  const env = opts.env ?? process.env
  const pathKey = pathEnvKey(env)
  const rawPath = (pathKey ? env[pathKey] : undefined) ?? ''
  const untrustedRoot = resolveUntrustedRoot(
    opts.untrustedRoot ?? process.cwd(),
    opts.useOutermostGitRoot ?? false,
  )
  const entries = classifyPathEntries(
    rawPath,
    untrustedRoot,
    opts.excludeShadowBins !== false,
  )
  const candidate = findTrustedCandidate(
    command,
    entries.trusted,
    entries.searchable,
    untrustedRoot,
    opts.untrustedFallback ?? 'none',
    opts.pathExt,
  )
  const searchPath = entries.trusted
    .filter(entry => !candidate.poisoned.has(entry))
    .join(path.delimiter)
  return {
    binPath: candidate.binPath,
    env: replacePath(env, searchPath, pathKey),
    searchPath,
    trusted: candidate.trusted,
    unsafeEntries: [...entries.unsafe, ...candidate.poisoned],
  }
}
