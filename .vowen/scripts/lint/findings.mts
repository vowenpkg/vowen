#!/usr/bin/env node
/**
 * @file `lint:findings` — count oxlint findings BY RULE, correctly.
 *   Counting with `grep <rule-name>` over lint output is wrong: oxlint prints
 *   the offending FILE PATH beneath each finding, and every vowen lint rule
 *   lives in a file named after itself. An unrelated finding inside
 *   `oxlint-plugin/vowen/<rule>/index.mts` then matches the grep and counts as
 *   a hit for that rule — observed costing three rounds chasing a phantom.
 *   A finding is identified ONLY by its `plugin(<rule>):` marker, never by a
 *   path. Parsing that marker is the whole job.
 *   Usage: node .vowen/scripts/lint/findings.mts [--rule <name>] [-- <args>]
 */

import { getScriptArgs } from '../process/script-output.mts'
import process from 'node:process'

import { getScriptLogger } from '../process/script-output.mts'

import { spawnSync } from '../process/child-process.mts'

import { isMainModule } from '../process/is-main-module.mts'
import { REPO_ROOT } from '../paths.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

/**
 * Count findings per rule from oxlint output.
 *
 * Matches only the diagnostic marker — `x socket(rule-name):` — so a file path
 * that happens to contain a rule's name cannot inflate its count. That
 * distinction is the entire reason this exists.
 */
export function countFindingsByRule(output: string): Map<string, number> {
  const counts = new Map<string, number>()
  const lines = output.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    // `  x plugin(rule-name): message` — the plugin-qualified diagnostic.
    // oxlint-disable-next-line vowen/require-regex-comment -- described above
    const match = /^\s*[x×]\s+([a-z0-9-]+)\(([a-z0-9/-]+)\):/i.exec(lines[i]!)
    if (match) {
      const rule = `${match[1]}(${match[2]})`
      counts.set(rule, (counts.get(rule) ?? 0) + 1)
    }
  }
  return counts
}

/**
 * Findings for one rule, accepting either `rule` or `plugin(rule)`.
 */
export function findingsForRule(
  counts: ReadonlyMap<string, number>,
  rule: string,
): number {
  let total = 0
  for (const [key, count] of counts) {
    if (key === rule || key.endsWith(`(${rule})`)) {
      total += count
    }
  }
  return total
}

export async function main(): Promise<void> {
  const argv = getScriptArgs()
  const ruleAt = argv.indexOf('--rule')
  const rule = ruleAt === -1 ? undefined : argv[ruleAt + 1]
  const passthroughAt = argv.indexOf('--')
  const lintArgs =
    passthroughAt === -1 ? ['--all'] : argv.slice(passthroughAt + 1)

  const result = spawnSync(
    process.execPath,
    ['.vowen/scripts/lint.mts', ...lintArgs],
    { cwd: REPO_ROOT, encoding: 'utf8' },
  )
  const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`
  const counts = countFindingsByRule(output)

  if (rule) {
    logger.log(`${rule}: ${findingsForRule(counts, rule)}`)
    return
  }
  if (counts.size === 0) {
    logger.success('[lint-findings] no findings.')
    return
  }
  const rows = [...counts.entries()].toSorted((a, b) =>
    b[1] - a[1] === 0 ? a[0].localeCompare(b[0]) : b[1] - a[1],
  )
  for (let i = 0, { length } = rows; i < length; i += 1) {
    const { 0: key, 1: count } = rows[i]!
    logger.log(`  ${String(count).padStart(4)}  ${key}`)
  }
}

export const SCRIPT_META: ScriptMeta = {
  describe: 'Count oxlint findings by rule, ignoring file paths.',
  help:
    'Usage: node .vowen/scripts/lint/findings.mts [--rule <name>] [-- <lint args>]\n' +
    '\n' +
    '  --rule <name>  Print the count for one rule only.\n' +
    '  -- <args>      Arguments forwarded to lint.mts (default --all).',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  // Wrapped: the CJS bundle target has no top-level await.
  void (async () => {
    await runMain(() => main(), SCRIPT_META)
  })()
}
