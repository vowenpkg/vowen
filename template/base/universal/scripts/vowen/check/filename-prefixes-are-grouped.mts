#!/usr/bin/env node
/**
 * @file Report sibling module prefixes and enforce new grouping opportunities.
 */

import { readFileSync } from 'node:fs'
import process from 'node:process'
import { parseArgs } from 'node:util'

import { getDefaultLogger } from '@fleet/lib-stable/logger/default'
import {
  getDefaultFormatting,
  stringifyWithFormatting,
} from '@fleet/lib-stable/json/format'

import { gitSync } from '../git/exec.mts'
import {
  classifyFilenamePrefixGroups,
  findFilenamePrefixGroups,
} from '../naming/prefix-groups.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type {
  FilenamePrefixFinding,
  FilenamePrefixGroup,
} from '../naming/prefix-groups.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getDefaultLogger()
const DEFAULT_BRANCH_FALLBACKS = ['main', 'master'] as const

type PrefixCheckOptions = {
  env?: NodeJS.ProcessEnv | undefined
  base?: string | undefined
  audit?: boolean | undefined
}

type PrefixBaseline = { revision: string; source: string }

export type FilenamePrefixReport = {
  mode: 'audit' | 'gate'
  namingGuidance: string
  baseline: PrefixBaseline | undefined
  findings: Array<
    FilenamePrefixFinding | (FilenamePrefixGroup & { status: 'audit' })
  >
  exitCode: number
}

const NAMING_GUIDANCE =
  'Review the candidate directory name for a singular domain name; update imports and check collisions before any move.'

function optionalPrefixGit(root: string, args: string[]): string | undefined {
  const result = gitSync(args, { cwd: root, maxBuffer: 16 * 1024 * 1024 })
  return result.status === 0 ? String(result.stdout) : undefined
}

function prefixGit(root: string, args: string[]): string {
  const output = optionalPrefixGit(root, args)
  if (output === undefined) {
    throw Object.assign(
      new Error(
        `Cannot inspect filename groups. Where: ${root}. Saw: Git failed; wanted a readable baseline and file inventory. Fix: restore local Git metadata or supply --base with an available commit.`,
      ),
      { code: 'ERR_FILENAME_PREFIX_GIT' },
    )
  }
  return output
}

export function inspectFilenamePrefixes(
  root: string,
  options?: PrefixCheckOptions | undefined,
): FilenamePrefixReport {
  const opts = { __proto__: null, ...options } as typeof options
  const deleted = new Set(
    prefixGit(root, ['ls-files', '--deleted', '-z']).split('\0'),
  )
  const files = prefixGit(root, [
    'ls-files',
    '--cached',
    '--others',
    '--exclude-standard',
    '-z',
  ])
    .split('\0')
    .filter(file => file && !deleted.has(file))
  if (opts?.audit) {
    return {
      mode: 'audit',
      namingGuidance: NAMING_GUIDANCE,
      baseline: undefined,
      findings: findFilenamePrefixGroups(files).map(group => ({
        __proto__: null,
        ...group,
        status: 'audit',
      })),
      exitCode: 0,
    }
  }
  const baseline = resolvePrefixBaseline(root, options)
  const previousFiles = prefixGit(root, [
    'ls-tree',
    '-r',
    '--name-only',
    '-z',
    baseline.revision,
  ])
    .split('\0')
    .filter(Boolean)
  const findings = classifyFilenamePrefixGroups(files, previousFiles)
  return {
    mode: 'gate',
    namingGuidance: NAMING_GUIDANCE,
    baseline,
    findings,
    exitCode: findings.some(finding => finding.status !== 'existing') ? 1 : 0,
  }
}

function baselineFailure(root: string): Error {
  return Object.assign(
    new Error(
      `Cannot compare filename groups. Where: ${root}. Saw: no usable baseline; wanted a locally available commit. Fix: supply --base <commit> or use --audit for a report without enforcement.`,
    ),
    { code: 'ERR_FILENAME_PREFIX_BASELINE' },
  )
}

function prefixRevision(root: string, ref: string): string | undefined {
  return optionalPrefixGit(root, [
    'rev-parse',
    '--verify',
    '--end-of-options',
    `${ref}^{commit}`,
  ])?.trim()
}

function requirePrefixBaseline(
  root: string,
  ref: string,
  source: string,
): PrefixBaseline {
  const revision = prefixRevision(root, ref)
  if (!revision) {
    throw baselineFailure(root)
  }
  return { revision, source }
}

function resolvePrefixBaseline(
  root: string,
  options?: PrefixCheckOptions | undefined,
): PrefixBaseline {
  const opts = { __proto__: null, ...options } as typeof options
  const env = opts?.env ?? process.env
  if (opts?.base !== undefined) {
    return requirePrefixBaseline(root, opts.base, 'explicit')
  }
  const event = prefixEvent(root, env['GITHUB_EVENT_PATH'])
  const eventBase = event.base || env['GITHUB_BASE_REF']
  if (eventBase) {
    const target = requirePrefixBaseline(
      root,
      eventBase.startsWith('refs/') || /^[\da-f]{40,64}$/i.test(eventBase)
        ? eventBase
        : `refs/remotes/origin/${eventBase}`,
      'event-base',
    )
    const revision = optionalPrefixGit(root, [
      'merge-base',
      'HEAD',
      target.revision,
    ])?.trim()
    if (!revision) {
      throw baselineFailure(root)
    }
    return { revision, source: 'event-base' }
  }
  const before = env['GITHUB_EVENT_BEFORE'] || event.before
  if (before && !['0'.repeat(40), '0'.repeat(64)].includes(before)) {
    return requirePrefixBaseline(root, before, 'event-before')
  }
  if (
    prefixGit(root, [
      'status',
      '--porcelain',
      '--untracked-files=normal',
    ]).trim()
  ) {
    return requirePrefixBaseline(root, 'HEAD', 'working-tree')
  }
  return defaultPrefixBaseline(root)
}

function defaultPrefixBaseline(root: string): PrefixBaseline {
  const defaultRef = optionalPrefixGit(root, [
    'symbolic-ref',
    '--quiet',
    'refs/remotes/origin/HEAD',
  ])?.trim()
  const candidates = defaultRef
    ? [defaultRef]
    : DEFAULT_BRANCH_FALLBACKS.map(branch => `refs/remotes/origin/${branch}`)
  for (const ref of candidates) {
    const target = prefixRevision(root, ref)
    if (!target) {
      continue
    }
    const revision = optionalPrefixGit(root, [
      'merge-base',
      'HEAD',
      target,
    ])?.trim()
    if (!revision) {
      throw baselineFailure(root)
    }
    if (revision !== prefixRevision(root, 'HEAD')) {
      return { revision, source: 'default-branch' }
    }
    break
  }
  return requirePrefixBaseline(root, 'HEAD^', 'parent')
}

function prefixEvent(
  root: string,
  eventPath: string | undefined,
): { base?: string | undefined; before?: string | undefined } {
  if (!eventPath) {
    return {}
  }
  let event: unknown
  try {
    event = JSON.parse(readFileSync(eventPath, 'utf8'))
  } catch {
    throw baselineFailure(root)
  }
  if (!event || typeof event !== 'object') {
    throw baselineFailure(root)
  }
  const before =
    'before' in event && typeof event.before === 'string'
      ? event.before
      : undefined
  let base: string | undefined
  if (
    'pull_request' in event &&
    event.pull_request &&
    typeof event.pull_request === 'object' &&
    'base' in event.pull_request
  ) {
    const target = event.pull_request.base
    if (
      target !== null &&
      typeof target === 'object' &&
      'sha' in target &&
      typeof target.sha === 'string'
    ) {
      base = target.sha
    }
  }
  return { before, base }
}

type PrefixMainOptions = {
  root?: string | undefined
  argv?: readonly string[] | undefined
  env?: NodeJS.ProcessEnv | undefined
}

export function main(options?: PrefixMainOptions | undefined): number {
  const opts = { __proto__: null, ...options } as typeof options
  const { values } = parseArgs({
    args: [...(opts?.argv ?? process.argv.slice(2))],
    options: {
      audit: { type: 'boolean' },
      json: { type: 'boolean' },
      quiet: { type: 'boolean' },
      base: { type: 'string' },
    },
    strict: true,
    allowPositionals: false,
  })
  const report = inspectFilenamePrefixes(opts?.root ?? REPO_ROOT, {
    audit: values.audit,
    base: values.base,
    env: opts?.env,
  })
  if (values.json) {
    process.stdout.write(
      stringifyWithFormatting(report, getDefaultFormatting()),
    )
    return report.exitCode
  }
  if (!values.quiet || report.exitCode) {
    logger.log(
      report.baseline
        ? `Filename-prefix baseline: ${report.baseline.revision} (${report.baseline.source}).`
        : 'Filename-prefix audit: all current groups; no baseline comparison.',
    )
  }
  for (const finding of report.findings) {
    if (!values.audit && finding.status === 'existing') {
      continue
    }
    logger.log(
      `Repeated filename prefix. Where: ${finding.parent}. Saw: ${finding.logicalModules.length} modules beginning ${finding.prefix}-, wanted a domain directory. Fix: review ${finding.suggestedDirectory} as a singular directory candidate. Files: ${finding.files.join(', ')}. Collisions: ${finding.collisions.join(', ') || 'none'}.`,
    )
  }
  return report.exitCode
}

const SCRIPT_META: ScriptMeta = {
  describe: 'Report repeated sibling filename prefixes without renaming files.',
  help: `Usage: node scripts/vowen/check/filename-prefixes-are-grouped.mts [--base <commit>] [--audit] [--json] [--quiet]
  --base <commit>  compare with an available local Git commit
  --audit          report all groups and exit zero without a baseline
  --json           emit deterministic structured findings
  --quiet          suppress the successful baseline receipt
No files are renamed. Missing baseline history fails the gate.`,
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
