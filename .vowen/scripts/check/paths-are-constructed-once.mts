#!/usr/bin/env node
import { declaresDepZero } from '../lint/dep-zero.mts'
import { isNeverGated } from '../lint/format-scope.mts'
import { getScriptArgs, getScriptLogger } from '../process/script-output.mts'
import { sharedTemplateBasePath } from '../paths/util.mts'

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { debugNs } from './debug.mts'
import { hasSourceExtension } from '../constants/source-extensions.mts'
import { normalizePath } from './shared/paths.mts'
import { spawn } from '../process/child-process.mts'

import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { REPO_ROOT } from '../paths.mts'
import { isSyncedMirrorPath } from '../fs/sync-mirror-scope.mts'
import { findDuplicateTails } from './shared/literal-path-tails.mts'
import { pathsInheritanceTargets } from '../../../packages/ai/catalog/hooks/vowen/shared/ast/paths-inheritance.mts'

import type { ScriptMeta } from '../process/main/run.mts'
import type { TailUsage } from './shared/literal-path-tails.mts'

const logger = getScriptLogger()

export interface PathsInheritanceFinding {
  file: string
  reason: string
}

const PACKAGE_BUILDER_TEMPLATE_RE =
  /^packages\/package-builder\/templates\/[^/]+\//

function pathConstructionDomain(rel: string): string {
  const normalized = normalizePath(rel)
  return normalized.match(PACKAGE_BUILDER_TEMPLATE_RE)?.[0] ?? '.'
}

export function findDuplicateTailsByDomain(
  sources: ReadonlyMap<string, string>,
): TailUsage[] {
  const sourcesByDomain = new Map<string, Map<string, string>>()
  for (const [file, source] of sources) {
    const domain = pathConstructionDomain(file)
    let domainSources = sourcesByDomain.get(domain)
    if (domainSources === undefined) {
      domainSources = new Map<string, string>()
      sourcesByDomain.set(domain, domainSources)
    }
    domainSources.set(file, source)
  }
  return [...sourcesByDomain.values()]
    .flatMap(domainSources => findDuplicateTails(domainSources))
    .toSorted((a, b) => (a.tail < b.tail ? -1 : a.tail > b.tail ? 1 : 0))
}

export function isRepoPathsModule(rel: string): boolean {
  const normalized = normalizePath(rel)
  // Match the canonical paths module basename with either supported TS module
  // extension, at the repo-path root or in one of its named subdirectories.
  return /(?:^|\/)scripts\/(?:repo\/(?:.+\/)?)?paths\.(?:cts|mts)$/.test(
    normalized,
  )
}

/**
 * Verify every repo-owned paths module has exactly one parent and its chain
 * reaches the vowen root.
 */
export function findPathsInheritanceFindings(
  sources: ReadonlyMap<string, string>,
): PathsInheritanceFinding[] {
  const roots = new Set([
    '.vowen/scripts/paths.cts',
    '.vowen/scripts/paths.mts',
  ])
  const findings: PathsInheritanceFinding[] = []
  const modules = [...sources.keys()].filter(isRepoPathsModule)
  for (let i = 0, { length } = modules; i < length; i += 1) {
    const origin = modules[i]!
    if (roots.has(origin)) {
      continue
    }
    const seen = new Set<string>()
    let current = origin
    while (!roots.has(current)) {
      if (seen.has(current)) {
        findings.push({
          file: origin,
          reason: `inheritance cycle at ${current}`,
        })
        break
      }
      seen.add(current)
      const source = sources.get(current)
      if (source === undefined) {
        findings.push({
          file: origin,
          reason: `parent ${current} does not resolve`,
        })
        break
      }
      const targets = pathsInheritanceTargets(current, source)
      if (!targets) {
        findings.push({ file: origin, reason: `invalid source in ${current}` })
        break
      }
      if (targets.length !== 1) {
        findings.push({
          file: origin,
          reason: `wanted exactly one paths.mts parent, found ${targets.length} in ${current}`,
        })
        break
      }
      current = targets[0]!
    }
  }
  return findings
}

/**
 * Whether a tracked file is one this gate reads.
 *
 * Generated and vendored trees are never gated, so a bundle repeating a tail
 * its own source owns is not a finding.
 */
export function isScannablePath(rel: string): boolean {
  const unix = normalizePath(rel)
  if (
    isNeverGated(unix) ||
    unix.includes('node_modules/') ||
    unix.includes('/dist/') ||
    unix.includes('dist/') ||
    unix.startsWith('upstream/')
  ) {
    return false
  }
  // Tests are exempt. A test spells fixture paths that deliberately mirror the
  // layout it verifies, and a probe string may quote a `path.join` call as
  // DATA. Routing either through paths.mts would couple the test to the module
  // under test and give the scanner its own source to trip over.
  if (
    unix.startsWith('test/') ||
    unix.includes('/test/') ||
    unix.includes('.test.')
  ) {
    return false
  }
  return hasSourceExtension(unix)
}

/**
 * Which `paths.mts` should own a tail.
 *
 * A path under a vowen-canonical root syncs to every member, so the vowen
 * module owns it and the repo chain inherits it through its `export *`. A
 * `.config/repo` tail that mirrors a `.config/vowen` one is the same vowen
 * path wearing a repo prefix, so it still defers to the vowen owner. Only a
 * path genuinely unique to this repo belongs in the repo module.
 */
export function ownerFor(tail: string): string {
  const vowenRoots = [
    '.claude/',
    '.config/',
    '.github/',
    '.vowen/scripts/',
    'template/',
  ]
  return vowenRoots.some(root => tail.startsWith(root))
    ? '.vowen/scripts/paths.mts (vowen-canonical, inherited by the repo module)'
    : 'scripts/repo/paths/util.mts (repo-specific only; defer to the vowen module when a .config/vowen twin exists)'
}

async function trackedSources(repoRoot: string): Promise<Map<string, string>> {
  const result = await spawn('git', ['ls-files', '-z'], {
    cwd: repoRoot,
    stdioString: true,
  })
  const sources = new Map<string, string>()
  const isProducer = existsSync(sharedTemplateBasePath(repoRoot))
  const rels = String(result.stdout ?? '').split('\0')
  for (let i = 0, { length } = rels; i < length; i += 1) {
    const rel = rels[i]!
    if (
      !rel ||
      !isScannablePath(rel) ||
      (isProducer && isSyncedMirrorPath(rel))
    ) {
      continue
    }
    const abs = path.join(repoRoot, rel)
    let source: string
    try {
      source = readFileSync(abs, 'utf8')
    } catch {
      continue
    }
    if (declaresDepZero(source)) {
      continue
    }
    sources.set(rel, source)
  }
  return sources
}

export async function main(
  options?: { readonly argv?: readonly string[] | undefined } | undefined,
): Promise<number> {
  const { argv = getScriptArgs() } = {
    __proto__: null,
    ...options,
  } as { argv?: readonly string[] | undefined }
  const quiet = argv.includes('--quiet')
  const selfTest = argv.includes('--self-test')

  const sources = await trackedSources(REPO_ROOT)
  const duplicates = findDuplicateTailsByDomain(sources)
  const isProducer = existsSync(sharedTemplateBasePath(REPO_ROOT))
  if (isProducer) {
    sources.set(
      '.vowen/scripts/paths.mts',
      readFileSync(
        path.join(
          sharedTemplateBasePath(REPO_ROOT),
          '.vowen/scripts/paths.mts',
        ),
        'utf8',
      ),
    )
  }
  const inheritanceFindings = findPathsInheritanceFindings(sources)

  // `--self-test` proves the detector still fires. A gate whose matcher went
  // inert would otherwise report green forever.
  if (selfTest) {
    const probe = new Map([
      ['a.mts', "path.join(root, 'alpha', 'beta')"],
      ['b.mts', "path.join(other, 'alpha', 'beta')"],
    ])
    if (findDuplicateTails(probe).length !== 1) {
      logger.error(
        '[paths-are-constructed-once] SELF-TEST FAILED: a planted duplicate went undetected.',
      )
      return 1
    }
  }

  if (inheritanceFindings.length || duplicates.length) {
    logger.error('[paths-are-constructed-once] FAILED:')
    logger.group()
    for (let i = 0, { length } = inheritanceFindings; i < length; i += 1) {
      const finding = inheritanceFindings[i]!
      logger.fail(
        [
          `What: ${finding.file} does not inherit one canonical paths module.`,
          `Saw: ${finding.reason}.`,
          'Fix: add one `export * from` that points to the nearest canonical paths.mts. Repo modules ultimately inherit .vowen/scripts/paths.mts.',
        ].join('\n'),
      )
    }
    for (let i = 0, { length } = duplicates; i < length; i += 1) {
      const dup = duplicates[i]!
      logger.fail(
        [
          `What: the path "${dup.tail}" is constructed in ${dup.files.length} files.`,
          `Where: ${dup.files.join(', ')}`,
          'Saw: the same literal segments spelled out more than once; wanted one owner.',
          `Fix: export it from ${ownerFor(dup.tail)}, then have every call site read that.`,
        ].join('\n'),
      )
    }
    logger.groupEnd()
    return 1
  }

  if (!quiet) {
    debugNs(
      'vowen:check',
      `[paths-are-constructed-once] no duplicate path${selfTest ? '. Self-test passed.' : '.'}`,
    )
  }
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe: 'checks a literal path is constructed once',
  help: 'Usage: node .vowen/scripts/check/paths-are-constructed-once.mts [--quiet] [--self-test]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
