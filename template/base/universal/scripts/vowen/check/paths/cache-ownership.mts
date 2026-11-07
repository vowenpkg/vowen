/**
 * @file Rule H detection for repository-local cache ownership. Keel runtime
 *   state belongs under `.cache/vowen/`; repository tooling state belongs
 *   under `.cache/repo/`.
 */

import { pushFinding } from './state.mts'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

const CACHE_TOKEN = '.cache'
const CACHE_OWNERS = new Set(['keel', 'repo'])
// External shell or GitHub roots can include descendants before the cache.
const EXTERNAL_VARIABLE_ROOT_RE =
  /(?:\$(?:RUNNER_TEMP|TMPDIR|XDG_CACHE_HOME)|\$\{(?:RUNNER_TEMP|TMPDIR|XDG_CACHE_HOME)\}|\$\{\{\s*runner\.temp\s*\}\})[\\/](?:[^\s"'`]+[\\/])?$/i

export type UnownedCachePath = {
  child: string
  path: string
}

function isPathSeparator(value: string | undefined): boolean {
  return value === '/' || value === '\\'
}

function isGlobSegment(value: string): boolean {
  return value.startsWith('*') || value.startsWith('?') || value.startsWith('[')
}

function stripShellComment(line: string): string {
  let quote = ''
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i]!
    if (char === '\\' && quote === '"') {
      i += 1
      continue
    }
    if (char === "'" || char === '"') {
      quote = quote === char ? '' : quote || char
      continue
    }
    if (char === '#' && quote === '') {
      return line.slice(0, i)
    }
  }
  return line
}

function pathTokenStart(line: string, cacheIndex: number): number {
  let start = cacheIndex
  while (start > 0 && !/[\s'"`=,:;]/.test(line[start - 1]!)) {
    start -= 1
  }
  return start
}

function isExternalCachePrefix(prefix: string, leadingSource: string): boolean {
  const normalized = normalizePath(prefix)
  return (
    normalized.startsWith('/') ||
    normalized.startsWith('~/') ||
    normalized.startsWith('$HOME/') ||
    normalized.startsWith('${HOME}/') ||
    EXTERNAL_VARIABLE_ROOT_RE.test(leadingSource) ||
    /^[A-Za-z]:\//.test(normalized)
  )
}

function isYamlDescription(line: string): boolean {
  // A scalar name or description, optionally within a YAML list, is prose.
  return /^\s*(?:-\s*)?(?:description|name)\s*:/i.test(line)
}

export function scanCacheOwnershipLines(
  lines: readonly string[],
  relPath: string,
  options: { yaml?: boolean | undefined } = {},
): void {
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    if (options.yaml && isYamlDescription(line)) {
      continue
    }
    const cachePaths = findUnownedCachePaths(line)
    for (let j = 0; j < cachePaths.length; j += 1) {
      const cachePath = cachePaths[j]!
      pushFinding({
        rule: 'H',
        file: relPath,
        line: i + 1,
        snippet: line.trim(),
        message: `Repository cache has no keel or repo owner: ${cachePath.path}`,
        fix: `Move the cache under .cache/vowen/${cachePath.child} for keel runtime state or .cache/repo/${cachePath.child} for repository tooling state.`,
      })
    }
  }
}

export function findUnownedCachePaths(line: string): UnownedCachePath[] {
  const source = stripShellComment(line)
  const results: UnownedCachePath[] = []
  let searchFrom = 0
  while (searchFrom < source.length) {
    const cacheIndex = source.indexOf(CACHE_TOKEN, searchFrom)
    if (cacheIndex === -1) {
      break
    }
    searchFrom = cacheIndex + CACHE_TOKEN.length
    const before = source[cacheIndex - 1]
    const after = source[cacheIndex + CACHE_TOKEN.length]
    const hasInvalidPrefix =
      before !== undefined &&
      !isPathSeparator(before) &&
      !/[\s'"`=(:]/.test(before)
    if (hasInvalidPrefix || !isPathSeparator(after)) {
      continue
    }
    let childStart = cacheIndex + CACHE_TOKEN.length
    while (isPathSeparator(source[childStart])) {
      childStart += 1
    }
    let childEnd = childStart
    while (
      childEnd < source.length &&
      !isPathSeparator(source[childEnd]) &&
      !/[\s'"`),:;]/.test(source[childEnd]!)
    ) {
      childEnd += 1
    }
    const child = source.slice(childStart, childEnd)
    if (child.length === 0 || CACHE_OWNERS.has(child) || isGlobSegment(child)) {
      continue
    }
    const tokenStart = pathTokenStart(source, cacheIndex)
    const prefix = source.slice(tokenStart, cacheIndex)
    if (isExternalCachePrefix(prefix, source.slice(0, cacheIndex))) {
      continue
    }
    results.push({
      child,
      path: source.slice(tokenStart, childEnd),
    })
  }
  return results
}
