#!/usr/bin/env node
/**
 * @file Keel check — every `keel/*` lint rule ships a RuleTester run driving
 *   BOTH arms. Rule tests are keel-only, so a member reports no gaps.
 *   Usage: node scripts/vowen/check/lint-rules-have-unit-tests.mts [--quiet]
 */

import { getScriptLogger } from '../process/script-output.mts'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from '@fleet/lib-stable/debug/output'

import { findRuleTests, hasBothRuleArms } from '../lib/unit-test-scan.mts'
import { OWNS_RELOCATED_TESTS, REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScanOptions, TestGap } from '../lib/unit-test-scan.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

export function scanRules(
  repoRoot: string,
  options?: ScanOptions | undefined,
): TestGap[] {
  const opts = { __proto__: null, ...options } as ScanOptions
  if (!(opts.ownsRelocatedTests ?? OWNS_RELOCATED_TESTS)) {
    return []
  }
  const keelDir = path.join(repoRoot, '.config/vowen/oxlint-plugin/vowen')
  const gaps: TestGap[] = []
  let rules: string[]
  try {
    rules = readdirSync(keelDir, { withFileTypes: true })
      .filter(
        d =>
          d.isDirectory() &&
          !d.name.startsWith('_') &&
          existsSync(path.join(keelDir, d.name, 'index.mts')),
      )
      .map(d => d.name)
  } catch {
    return gaps
  }
  for (let i = 0, { length } = rules; i < length; i += 1) {
    const name = rules[i]!
    const testPaths = findRuleTests(repoRoot, name)
    if (testPaths.length === 0) {
      gaps.push({
        kind: 'rule',
        name,
        reason: `no test under test/vowen/unit/oxlint-plugin/vowen/${name}/index.test.mts or test/repo/.../lint-rules/${name}.test.mts`,
      })
      continue
    }
    if (
      !testPaths.some(testPath =>
        hasBothRuleArms(readFileSync(testPath, 'utf8')),
      )
    ) {
      gaps.push({
        kind: 'rule',
        name,
        reason:
          'token test — missing a non-empty valid[] or invalid[] arm (RuleTester must drive both)',
      })
    }
  }
  return gaps
}

export function main(): void {
  const quiet = process.argv.includes('--quiet')
  const gaps = scanRules(REPO_ROOT)
  if (gaps.length) {
    logger.fail(
      '[check-lint-rules-have-unit-tests] lint rules missing thorough tests:',
    )
    for (let i = 0, { length } = gaps; i < length; i += 1) {
      const gap = gaps[i]!
      logger.fail(`  ${gap.name} — ${gap.reason}`)
    }
    logger.error(
      '  A RuleTester run must drive both arms: a valid[] case proves the rule stays quiet, an invalid[] case proves it fires.',
    )
    process.exitCode = 1
    return
  }
  if (!quiet) {
    debugNs(
      'keel:check',
      '[check-lint-rules-have-unit-tests] every lint rule drives both arms.',
    )
  }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'checks every keel/* lint rule drives both RuleTester arms',
  help: `Usage: node scripts/vowen/check/lint-rules-have-unit-tests.mts [flags]

  --quiet  suppress the pass message`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
