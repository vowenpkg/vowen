import { realpathSync } from 'node:fs'
import { readdir, readFile, realpath } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { mergeScriptCovs } from './coverage-v8.mjs'
import convert from 'ast-v8-to-istanbul'
import { globSync } from '@fleet/lib-stable/globs/match'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { parseAstAsync } from 'vitest/node'

import { mergeFileFinal } from './coverage-merge.mts'

import type { Profiler } from 'node:inspector'
import type { Options } from 'ast-v8-to-istanbul'
import type { CoverageFileFinal } from './coverage-merge.mts'

type ChildSourceMap = NonNullable<Options['sourceMap']>
interface ChildCoverageDocument {
  result: Profiler.ScriptCoverage[]
  'source-map-cache'?:
    | Record<string, { data?: ChildSourceMap | undefined }>
    | undefined
}

export interface ChildCoverageReport {
  [filename: string]: CoverageFileFinal
}

export interface ChildCoverageConfig {
  rawDir: string
  root: string
  include?: string[] | undefined
  exclude?: string[] | undefined
  ignoreClassMethods?: string[] | undefined
}

export async function convertChildCoverage(
  config: ChildCoverageConfig,
): Promise<ChildCoverageReport> {
  const opts = { __proto__: null, ...config }
  const scripts = new Map<string, Profiler.ScriptCoverage>()
  const maps = new Map<string, ChildSourceMap>()
  const root = await realpath(opts.root)
  const sources = new Set(
    globSync(opts.include ?? ['**/*'], {
      cwd: root,
      ignore: opts.exclude ?? [],
      dot: true,
      onlyFiles: true,
    }).map(filename => canonicalSourcePath(path.resolve(root, filename))),
  )
  const membership = new Map<string, boolean>()
  const included = (filename: string): boolean => {
    if (isCoverageExcludedPath(filename, root, opts.exclude ?? [])) {
      return false
    }
    const cached = membership.get(filename)
    if (cached !== undefined) {
      return cached
    }
    const result =
      sources.has(filename) || sources.has(canonicalSourcePath(filename))
    membership.set(filename, result)
    return result
  }
  await collectChildScripts(opts.rawDir, included, scripts, maps)
  const report: ChildCoverageReport = {}
  for (const [url, script] of scripts) {
    const filename = fileURLToPath(url)
    const original = await readFile(filename, 'utf8')
    const code = /\.[cm]?ts$/u.test(filename)
      ? stripTypeScriptTypes(original, { mode: 'strip' })
      : original
    const sourceMap = maps.get(url)
    const converted: ChildCoverageReport = await convert({
      code,
      ast: await parseAstAsync(code),
      coverage: script,
      ...(sourceMap
        ? {
            sourceMap: {
              ...sourceMap,
              sourceRoot: '',
              sources: mappedSources(url, sourceMap).map(
                source => pathToFileURL(source).href,
              ),
            },
          }
        : {}),
      ...(opts.ignoreClassMethods
        ? { ignoreClassMethods: opts.ignoreClassMethods }
        : {}),
    })
    for (const [source, entry] of Object.entries(converted)) {
      if (included(source)) {
        report[source] = mergeFileFinal(report[source], entry)
      }
    }
  }
  return report
}

export function isCoverageExcludedPath(
  filename: string,
  root: string,
  patterns: readonly string[],
): boolean {
  const relativePath = normalizePath(path.relative(root, filename))
  for (let i = 0, { length } = patterns; i < length; i += 1) {
    if (path.matchesGlob(relativePath, normalizePath(patterns[i]!))) {
      return true
    }
  }
  return false
}

function mappedSources(url: string, map: ChildSourceMap | undefined): string[] {
  return (map?.sources ?? []).map(source => {
    if (source === null) {
      throw new Error(
        `Invalid child coverage source map at ${url}: null source; regenerate source maps with string sources.`,
      )
    }
    const root = new URL(
      map?.sourceRoot ? `${map.sourceRoot.replace(/\/$/u, '')}/` : '.',
      url,
    )
    return canonicalSourcePath(fileURLToPath(new URL(source, root)))
  })
}

function canonicalSourcePath(filename: string): string {
  try {
    return realpathSync(filename)
  } catch {
    return filename
  }
}

async function collectChildScripts(
  rawDir: string,
  included: (filename: string) => boolean,
  scripts: Map<string, Profiler.ScriptCoverage>,
  maps: Map<string, ChildSourceMap>,
): Promise<void> {
  const filenames = (await readdir(rawDir))
    .filter(name => name.endsWith('.json'))
    .toSorted()
  for (let i = 0, { length } = filenames; i < length; i += 1) {
    const name = filenames[i]!
    const document: ChildCoverageDocument = JSON.parse(
      await readFile(path.join(rawDir, name), 'utf8'),
    )
    for (const script of document.result) {
      if (!script.url.startsWith('file:')) {
        continue
      }
      const sourceMap =
        document['source-map-cache']?.[script.url]?.data ?? maps.get(script.url)
      const filename = fileURLToPath(script.url)
      if (
        !included(filename) &&
        !mappedSources(script.url, sourceMap).some(included)
      ) {
        continue
      }
      if (sourceMap) {
        maps.set(script.url, sourceMap)
      }
      const previous = scripts.get(script.url)
      const merged = mergeScriptCovs(previous ? [previous, script] : [script])
      if (merged) {
        scripts.set(script.url, merged)
      }
    }
  }
}
