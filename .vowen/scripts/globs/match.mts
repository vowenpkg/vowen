import { globSync as nodeGlobSync, statSync } from 'node:fs'
import { glob as nodeGlob, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import type { Options } from 'fast-glob'
import type FastGlob from 'fast-glob'

export type FastGlobOptions = Options & { objectMode?: false; stats?: false }

let cachedFastGlob: typeof FastGlob | undefined
function loadFastGlob(): typeof FastGlob {
  if (!cachedFastGlob) {
    cachedFastGlob = createRequire(import.meta.url)(
      'fast-glob',
    ) as typeof FastGlob
  }
  return cachedFastGlob
}

function normalizeIgnore(ignore: string[] | undefined): string[] | undefined {
  return ignore?.map(pattern =>
    pattern.length > 1 && pattern.endsWith('/')
      ? pattern.slice(0, -1)
      : pattern,
  )
}

function normalizeResults(entries: string[]): string[] {
  return entries.map(entry => entry.replaceAll('\\', '/'))
}

export function canUseNodeFsGlob(options?: FastGlobOptions): boolean {
  return (
    !options ||
    Object.keys(options).every(key => key === 'cwd' || key === 'ignore')
  )
}

/**
 * Match files, preserving the original native fast path and fast-glob options.
 */
export async function glob(
  patterns: string | string[],
  options?: FastGlobOptions,
): Promise<string[]> {
  const opts = { ...options }
  const ignore = normalizeIgnore(opts.ignore)
  if (!canUseNodeFsGlob(opts)) {
    return normalizeResults(
      await loadFastGlob()(patterns, {
        ...opts,
        ...(ignore ? { ignore } : {}),
      }),
    )
  }
  const results: string[] = []
  for await (const entry of nodeGlob(patterns, {
    cwd: opts.cwd,
    exclude: ignore,
  })) {
    try {
      if (!(await stat(path.resolve(opts.cwd ?? '.', entry))).isDirectory()) {
        results.push(entry)
      }
    } catch {
      // A file can disappear between enumeration and inspection.
    }
  }
  return normalizeResults(results)
}

export function globSync(
  patterns: string | string[],
  options?: FastGlobOptions,
): string[] {
  const opts = { ...options }
  const ignore = normalizeIgnore(opts.ignore)
  if (!canUseNodeFsGlob(opts)) {
    return normalizeResults(
      loadFastGlob().sync(patterns, {
        ...opts,
        ...(ignore ? { ignore } : {}),
      }),
    )
  }
  const results = nodeGlobSync(patterns, {
    cwd: opts.cwd,
    exclude: ignore,
  }).filter(entry => {
    try {
      return !statSync(path.resolve(opts.cwd ?? '.', entry)).isDirectory()
    } catch {
      return false
    }
  })
  return normalizeResults(results)
}
