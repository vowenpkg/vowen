#!/usr/bin/env node
/*
 * @file Keel check - every publish entry point is named and flagged the same.
 *
 *   There are five registries in this keel - npm, crates.io, Homebrew, GitHub
 *   releases and GHCR - and an operator should not have to remember which verb
 *   each one chose or which flags it happens to answer. Uniform surface is the
 *   whole point: one shape, learned once.
 *
 *   Registry entries use `<registry>-publish.mts`. Repo artifact entries use
 *   `scripts/repo/publish/<artifact>.mts`, with no wire-protocol suffix.
 *
 *   Every publish entry answers --describe and --json. Entries that permit
 *   local publication also answer --local; npm reservations run only in CI.
 *
 *     --describe  what this does, in one line, before main() runs
 *     --json      machine-readable result, for a caller that is not a human
 *     --local     do the work from THIS machine instead of dispatching the
 *                 workflow, the deliberate escape hatch from the default that
 *                 keeps registry credentials off the local machine
 *
 *   SHRINK-ONLY BACKLOG. The entries below are the violations that existed
 *   when this landed. A NEW one fails; fixing one and leaving it listed fails
 *   too, so the list can only get shorter.
 *
 *   Usage: node scripts/vowen/check/publish-entrypoints-are-uniform.mts [--quiet]
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { getScriptLogger } from '../process/script-output.mts'
import { classifyEntrySource } from './entry-scripts-are-self-describing.mts'
import { classifyEntryJson } from './entry-scripts-support-json.mts'
import { walkRecursive } from '../../../.claude/hooks/vowen/_shared/ast/core.mts'

import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { REPO_ROOT } from '../paths.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

/**
 * The publish entry points this repo owns, relative to the repo root.
 *
 * Listed rather than globbed: "is this a publish entry" is a judgment about
 * intent, and a glob over `*publish*` would sweep in the library modules and
 * the checks that merely mention publishing.
 */
const PUBLISH_ENTRIES: Readonly<Record<string, 'workflow' | 'local'>> = {
  'scripts/vowen/brew-publish.mts': 'local',
  'scripts/vowen/npm/publish/run.mts': 'workflow',
  'scripts/repo/github-release.mts': 'local',
  'scripts/repo/publish-prebake.mts': 'local',
  'scripts/repo/publish/keel-pack.mts': 'workflow',
  'scripts/repo/publish/perry.mts': 'workflow',
  'scripts/repo/publish/snapshot-launcher.mts': 'workflow',
}

export const PUBLISH_ENTRY_PATHS: readonly string[] =
  Object.keys(PUBLISH_ENTRIES)

/**
 * Flags every publish entry must answer.
 */
export const REQUIRED_FLAGS: readonly string[] = [
  '--describe',
  '--json',
  '--local',
]

/**
 * Known violations at the time this check landed. SHRINK-ONLY.
 *
 * Keyed by path, valued by the flags that path does not yet answer. A name
 * violation is listed with an empty reason string.
 */
export const UNIFORMITY_BACKLOG: Readonly<Record<string, readonly string[]>> = {
  'scripts/vowen/brew-publish.mts': ['--local'],
  // `github-release` is neither `<registry>-publish` nor `publish-<artifact>`.
  // A GitHub release is a publish destination like any other, so the shape it
  // should take is `publish-github-release.mts`.
  'scripts/repo/github-release.mts': ['name', '--local'],
  'scripts/repo/publish-prebake.mts': ['--local'],
}

export interface CheckResult {
  readonly message: string
  readonly name: string
  readonly passed: boolean
}

/**
 * Whether a filename follows either sanctioned shape, and carries no wire
 * protocol suffix.
 */
export function isSanctionedPublishName(rel: string): boolean {
  const relative = normalizePath(rel)
  const base = path.posix.basename(relative, '.mts')
  if (/-(?:oci|http|https|api)$/.test(base)) {
    return false
  }
  return (
    /^[a-z0-9-]+-publish$/.test(base) ||
    /^publish-[a-z0-9-]+$/.test(base) ||
    (path.posix.dirname(relative) === 'scripts/repo/publish' &&
      /^[a-z0-9-]+$/.test(base)) ||
    (/^scripts\/vowen\/[a-z0-9-]+\/publish$/.test(
      path.posix.dirname(relative),
    ) &&
      /^[a-z0-9-]+$/.test(base))
  )
}

interface FlagArgument {
  readonly value?: unknown | undefined
  readonly properties?:
    | ReadonlyArray<{
        readonly key?:
          | {
              readonly name?: string | undefined
              readonly value?: unknown | undefined
            }
          | undefined
        readonly value?: FlagArgument | undefined
      }>
    | undefined
}

function flagPropertyValue(
  node: FlagArgument | undefined,
  name: string,
): FlagArgument | undefined {
  return node?.properties?.find(
    property => (property.key?.name ?? property.key?.value) === name,
  )?.value
}

function answersLocalFlag(source: string): boolean {
  let answered = false
  walkRecursive(source, {
    CallExpression(node) {
      const call = node as unknown as {
        readonly callee?:
          | {
              readonly name?: string | undefined
              readonly property?:
                | { readonly name?: string | undefined }
                | undefined
            }
          | undefined
        readonly arguments?: readonly FlagArgument[] | undefined
      }
      if (
        ['includes', 'indexOf'].includes(call.callee?.property?.name ?? '') &&
        call.arguments?.[0]?.value === '--local'
      ) {
        answered = true
      }
      if (call.callee?.name !== 'parseArgs') {
        return
      }
      const options = flagPropertyValue(call.arguments?.[0], 'options')
      const local = flagPropertyValue(options, 'local')
      if (flagPropertyValue(local, 'type')?.value === 'boolean') {
        answered = true
      }
    },
  })
  return answered
}

/**
 * The required flags a file does not answer.
 */
export function missingFlags(repoRoot: string, rel: string): readonly string[] {
  const abs = path.join(repoRoot, rel)
  if (!existsSync(abs)) {
    return []
  }
  const source = readFileSync(abs, 'utf8')
  const missing: string[] = []
  if (classifyEntrySource(source, { entry: true })) {
    missing.push('--describe')
  }
  if (classifyEntryJson(source, { entry: true, file: abs })) {
    missing.push('--json')
  }
  if (
    PUBLISH_ENTRIES[normalizePath(rel)] !== 'workflow' &&
    !answersLocalFlag(source)
  ) {
    missing.push('--local')
  }
  return missing
}

/**
 * Everything that violates the naming or flag rule and is NOT in the backlog,
 * plus every backlog entry that has since been fixed.
 */
export function uniformityFindings(
  options?: { readonly repoRoot?: string | undefined } | undefined,
): {
  fixed: readonly string[]
  unlisted: readonly string[]
} {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const repoRoot = opts.repoRoot ?? REPO_ROOT
  const unlisted: string[] = []
  const fixed: string[] = []
  for (let i = 0, { length } = PUBLISH_ENTRY_PATHS; i < length; i += 1) {
    const rel = PUBLISH_ENTRY_PATHS[i]!
    if (!existsSync(path.join(repoRoot, rel))) {
      continue
    }
    const listed = UNIFORMITY_BACKLOG[rel] ?? []
    const problems: string[] = [...missingFlags(repoRoot, rel)]
    if (!isSanctionedPublishName(rel)) {
      problems.unshift('name')
    }
    for (let j = 0, count = problems.length; j < count; j += 1) {
      const problem = problems[j]!
      if (!listed.includes(problem)) {
        unlisted.push(`${rel} (${problem})`)
      }
    }
    for (let j = 0, count = listed.length; j < count; j += 1) {
      const entry = listed[j]!
      if (!problems.includes(entry)) {
        fixed.push(`${rel} (${entry})`)
      }
    }
  }
  return { fixed, unlisted }
}

export function publishEntrypointsAreUniform(
  options?: { readonly repoRoot?: string | undefined } | undefined,
): {
  passed: boolean
  results: CheckResult[]
} {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const repoRoot = opts.repoRoot ?? REPO_ROOT
  const { fixed, unlisted } = uniformityFindings({ repoRoot })
  const results: CheckResult[] = []
  if (unlisted.length > 0) {
    results.push({
      message:
        `${unlisted.length} publish entry problem(s) not in the backlog: ${unlisted.join(', ')}. ` +
        'Saw: a publish surface that differs from its siblings; wanted one shape an operator learns once. ' +
        'Fix: use `<registry>-publish.mts`, `scripts/repo/publish/<artifact>.mts`, or the `<domain>/publish/run[…].mts` domain layout, with no protocol suffix; declare shared-runner --describe/--json metadata and provide --local when the entry permits local publication.',
      name: 'no new publish-surface drift',
      passed: false,
    })
  }
  if (fixed.length > 0) {
    results.push({
      message:
        `${fixed.length} backlog entr(y/ies) already fixed: ${fixed.join(', ')}. ` +
        'Fix: delete them from UNIFORMITY_BACKLOG so the gain locks in.',
      name: 'the backlog holds no stale entries',
      passed: false,
    })
  }
  if (results.length === 0) {
    const remaining = Object.values(UNIFORMITY_BACKLOG).reduce(
      (sum, entries) => sum + entries.length,
      0,
    )
    results.push({
      message: `${PUBLISH_ENTRY_PATHS.length} publish entries, ${remaining} known problem(s) in the shrink-only backlog`,
      name: 'publish entries are uniform',
      passed: true,
    })
  }
  return { passed: results.every(result => result.passed), results }
}

export async function main(): Promise<{
  exitCode: number
  data: { passed: boolean; results: CheckResult[] }
}> {
  const quiet = process.argv.includes('--quiet')
  const { passed, results } = publishEntrypointsAreUniform()
  if (!quiet) {
    for (let i = 0, { length } = results; i < length; i += 1) {
      const result = results[i]!
      logger.info(`  ${result.passed ? '✓' : '✗'} ${result.message}`)
    }
  }
  if (!passed) {
    if (quiet) {
      logger.error('publish-entrypoints-are-uniform: publish surface drifted')
    }
  }
  return { exitCode: passed ? 0 : 1, data: { passed, results } }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'verifies publisher names, shared script metadata, and declared execution modes',
  help: `Usage: node scripts/vowen/check/publish-entrypoints-are-uniform.mts [--quiet] [--json]

  --quiet  print only a failure summary
  --json   emit the structured check result

Five registries, one surface. A publish entry is named <registry>-publish.mts
when the registry is the axis, or scripts/repo/publish/<artifact>.mts for repo artifacts,
and never carries a wire-protocol suffix like -oci: that names how the bytes
travel, not what is published or where it lands.

Every entry answers --describe and --json through the shared runner. The inventory
records workflow-owned entries; other publishers must also answer --local.
Workflow publication starts through scripts. The known violations are
recorded in a shrink-only backlog; a new one fails, and so does a listed one
that has since been fixed.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
