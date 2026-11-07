import path from 'node:path'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { sourceStem } from './source.mts'

export type TestPathTier = 'unit' | 'integration' | 'e2e'
export type TestSourceOwner = 'keel' | 'repo'

export interface TestSubjectSource {
  owner: TestSourceOwner
  path: string
  relativeStem: string
}

export interface TestPathClassification {
  kind: 'conforming' | 'move' | 'ambiguous' | 'unresolved'
  reason: string
  testPath: string
  sources: string[]
  subjectSources: string[]
  expectedPaths: string[]
}

export interface TestPathSummary {
  total: number
  applicable: number
  outsideScope: number
  conforming: number
  move: number
  ambiguous: number
  unresolved: number
}

export function summarizeTestPaths(
  paths: readonly TestPathClassification[],
): TestPathSummary {
  const summary: TestPathSummary = {
    total: paths.length,
    applicable: 0,
    outsideScope: 0,
    conforming: 0,
    move: 0,
    ambiguous: 0,
    unresolved: 0,
  }
  for (const result of paths) {
    if (result.subjectSources.length === 0) {
      summary.outsideScope += 1
    } else {
      summary.applicable += 1
      summary[result.kind] += 1
    }
  }
  return summary
}

export function normalizeTestSourcePath(source: string): string {
  return normalizePath(source).replace(
    /^template\/(?:(?:base|generated|preset)\/(?:universal|conditional\/[^/]+)|overrides\/[^/]+)\//,
    '',
  )
}

export function testSubjectSource(
  source: string,
): TestSubjectSource | undefined {
  const normalized = normalizeTestSourcePath(source)
  if (normalized.split('/').some(part => part === '.' || part === '..')) {
    return undefined
  }
  // Repository source belongs to repo tests. Scripts keep their declared
  // keel or repo owner.
  const sourceMatch = /^src\/(.+)$/.exec(normalized)
  // Capture the declared script owner and its path below that owner.
  const scriptMatch = /^scripts\/(keel|repo)\/(.+)$/.exec(normalized)
  const owner = sourceMatch ? 'repo' : scriptMatch?.[1]
  const relative = sourceMatch?.[1] ?? scriptMatch?.[2]
  if ((owner !== 'keel' && owner !== 'repo') || relative === undefined) {
    return undefined
  }
  const stem = sourceStem(relative)
  if (stem === undefined) {
    return undefined
  }
  return {
    owner,
    path: normalized,
    relativeStem: path.posix.join(path.posix.dirname(relative), stem),
  }
}

export function expectedTestPath(config: {
  source: string
  tier: TestPathTier
  behavior?: string | undefined
  suffix?: string | undefined
}): string | undefined {
  const source = testSubjectSource(config.source)
  const behavior = config.behavior ?? ''
  const suffix = config.suffix ?? '.test.mts'
  if (
    source === undefined ||
    !['unit', 'integration', 'e2e'].includes(config.tier) ||
    (behavior !== '' && !/^[a-z0-9][a-z0-9-]*$/i.test(behavior)) ||
    !/^\.(?:spec|test)\.[cm]?[jt]sx?$/.test(suffix)
  ) {
    return undefined
  }
  return `test/${source.owner}/${config.tier}/${source.relativeStem}${behavior ? `-${behavior}` : ''}${suffix}`
}

interface TestPathParts {
  tier: TestPathTier
  relativeStem: string
  suffix: string
}

function testPathParts(testPath: string): TestPathParts | undefined {
  // Capture tier, relative stem, and test suffix after an optional owner.
  const match =
    /^test\/(?:(?:keel|repo)\/)?(e2e|integration|unit)\/(.+)(\.(?:spec|test)\.[cm]?[jt]sx?)$/.exec(
      normalizePath(testPath),
    )
  const tier = match?.[1]
  if (tier !== 'e2e' && tier !== 'integration' && tier !== 'unit') {
    return undefined
  }
  return { tier, relativeStem: match![2]!, suffix: match![3]! }
}

function testPathCandidate(
  source: TestSubjectSource,
  parts: TestPathParts,
): string {
  return path.posix.join(
    'test',
    source.owner,
    parts.tier,
    path.posix.dirname(source.relativeStem),
    path.posix.basename(parts.relativeStem) + parts.suffix,
  )
}

export function classifyTestPath(config: {
  testPath: string
  sources: readonly string[]
}): TestPathClassification {
  const testPath = normalizePath(config.testPath)
  const sourceMap = new Map<string, TestSubjectSource>()
  for (const sourcePath of config.sources) {
    const source = testSubjectSource(sourcePath)
    if (source) {
      sourceMap.set(source.path, source)
    }
  }
  const subjectSources = [...sourceMap.keys()].toSorted()
  const firstSubject = sourceMap.values().next().value as
    | TestSubjectSource
    | undefined
  const sources = [
    ...new Set(config.sources.map(normalizeTestSourcePath)),
  ].toSorted()
  const result: TestPathClassification = {
    kind: 'unresolved',
    reason: 'no-subject-source',
    testPath,
    sources,
    subjectSources,
    expectedPaths: [],
  }
  const parts = testPathParts(testPath)
  if (!parts) {
    return { ...result, reason: 'unsupported-test-path' }
  }
  if (!subjectSources.length) {
    return result
  }
  const candidates = subjectSources.map(source =>
    testPathCandidate(sourceMap.get(source)!, parts),
  )
  const exact = candidates.filter(candidate => candidate === testPath)
  const selected = [...new Set(exact.length ? exact : candidates)]
  result.expectedPaths = [...new Set(selected)].toSorted()
  if (selected.length !== 1 || (!exact.length && sources.length > 1)) {
    if (exact.length || firstSubject === undefined) {
      return {
        ...result,
        kind: 'ambiguous',
        reason: 'multiple-script-subjects',
      }
    }
    const firstExpected = testPathCandidate(firstSubject, parts)
    return {
      ...result,
      kind: firstExpected === testPath ? 'conforming' : 'move',
      reason: 'first-non-fixture-import',
      expectedPaths: [firstExpected],
    }
  }
  const conforming = selected[0] === testPath
  return {
    ...result,
    kind: conforming ? 'conforming' : 'move',
    reason: conforming ? 'path-matches-source' : 'path-differs-from-source',
  }
}
