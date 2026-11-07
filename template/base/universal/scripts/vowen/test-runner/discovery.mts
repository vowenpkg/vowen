import { lstatSync } from 'node:fs'
import path from 'node:path'

import { globSync } from '@fleet/lib-stable/globs/match'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { isGeneratedPath } from '../constants/generated-globs.mts'

function sourcePathStatus(
  repoRoot: string,
  relative: string,
): 'authored' | 'invalid' | 'missing' {
  const segments = relative.split('/')
  let current = repoRoot
  for (let index = 0; index < segments.length; index += 1) {
    current = path.join(current, segments[index]!)
    const stats = lstatSync(current, { throwIfNoEntry: false })
    if (!stats) {
      return 'missing'
    }
    if (stats.isSymbolicLink()) {
      return 'invalid'
    }
    if (index === segments.length - 1) {
      return stats.isFile() ? 'authored' : 'invalid'
    }
    if (!stats.isDirectory()) {
      return 'invalid'
    }
  }
  return 'missing'
}

function buildSourceStatus(
  repoRoot: string,
  prefix: string,
  suffix: string,
): 'authored' | 'invalid' | 'missing' {
  let hasInvalidSource = false
  for (const namespace of ['keel', 'repo']) {
    const source = `${prefix}scripts/${namespace}/build/${suffix}.mts`
    if (isGeneratedPath(source)) {
      hasInvalidSource = true
      continue
    }
    for (const base of ['', 'template/base/universal/']) {
      const status = sourcePathStatus(repoRoot, `${base}${source}`)
      if (status === 'authored') {
        return 'authored'
      }
      if (status === 'invalid') {
        hasInvalidSource = true
      }
    }
  }
  return hasInvalidSource ? 'invalid' : 'missing'
}

function authoredBuildTestSourceCandidates(suffix: string): string[] {
  const segments = suffix.split('/')
  const basename = segments.pop()!
  const candidates = [suffix]
  let separator = basename.lastIndexOf('-')
  while (separator > 0) {
    candidates.push([...segments, basename.slice(0, separator)].join('/'))
    separator = basename.lastIndexOf('-', separator - 1)
  }
  return candidates
}

export function isAuthoredBuildTestPath(
  filename: string,
  repoRoot: string,
): boolean {
  const normalized = normalizePath(filename)
  const relative = path.isAbsolute(normalized)
    ? normalizePath(path.relative(repoRoot, normalized))
    : normalized
  const match =
    // Optional workspace prefix, keel or repo test lane, and matching build source stem.
    /^(.*?)test\/(?:keel|repo)\/(?:e2e|integration|unit)\/build\/(.+)\.test\.mts$/.exec(
      relative,
    )
  if (!match || relative.split('/').includes('..')) {
    return false
  }
  const prefix = match[1]!
  const suffix = match[2]!
  if (prefix && !prefix.endsWith('/')) {
    return false
  }
  const candidates = authoredBuildTestSourceCandidates(suffix)
  const exactStatus = buildSourceStatus(repoRoot, prefix, candidates[0]!)
  if (exactStatus === 'authored') {
    return true
  }
  if (exactStatus === 'invalid') {
    return false
  }
  const authoredCandidates: string[] = []
  const candidateCount = candidates.length
  for (let index = 1; index < candidateCount; index += 1) {
    const candidate = candidates[index]!
    const status = buildSourceStatus(repoRoot, prefix, candidate)
    if (status === 'invalid') {
      break
    }
    if (status === 'authored') {
      authoredCandidates.push(candidate)
    }
  }
  return authoredCandidates.length === 1
}

export function isGeneratedTestPath(
  filename: string,
  repoRoot: string,
): boolean {
  return (
    isGeneratedPath(filename) && !isAuthoredBuildTestPath(filename, repoRoot)
  )
}

export function resolveGeneratedTestExcludes(config: {
  repoRoot: string
  include: readonly string[]
  exclude: readonly string[]
}): string[] {
  const { repoRoot, include, exclude } = config
  const buildGlob = '**/build/**'
  if (!exclude.includes(buildGlob)) {
    return [...exclude]
  }
  const candidateExcludes = exclude.filter(pattern => pattern !== buildGlob)
  const candidates = globSync([...include], {
    cwd: repoRoot,
    ignore: candidateExcludes,
    onlyFiles: true,
  }).map(filename => normalizePath(filename))
  if (
    !candidates.some(filename => isAuthoredBuildTestPath(filename, repoRoot))
  ) {
    return [...exclude]
  }
  return [
    ...candidateExcludes,
    ...candidates
      .filter(filename => isGeneratedTestPath(filename, repoRoot))
      .map(filename =>
        filename.replace(/[*?[\]{}()!+@]/g, character => `[${character}]`),
      ),
  ]
}
