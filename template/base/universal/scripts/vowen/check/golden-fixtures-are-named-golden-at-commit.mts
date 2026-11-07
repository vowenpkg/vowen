#!/usr/bin/env node
/**
 * @file Belt scan for the golden-fixture naming rule: a committed test
 *   reference-output fixture must be `*.golden.json`, never `*.expected.json`
 *   (`expected` collides with the `expect(actual, expected)` assertion
 *   argument; `golden` is the authority-verified-output term). Fails when any
 *   tracked `*.expected.json` survives, naming each straggler + its
 *   `*.golden.json` target. Reuses the `goldenTarget` predicate from the
 *   `golden-fixtures-are-named-golden-at-edit` hook (imported directly —
 *   `runHook` is entrypoint-guarded, so importing the hook is a no-op) so the
 *   write-time guard and this belt scan can never diverge on what counts as a
 *   violation. Detail: docs/vowen/agents.md/golden-fixtures.md.
 */

import { getScriptLogger } from '../process/script-output.mts'
import process from 'node:process'

import { debugNs } from '@fleet/lib-stable/debug/output'
import { gitSync } from '../git/exec.mts'

import { goldenTarget } from '../../../.claude/hooks/vowen/_shared/golden-fixture-target.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { REPO_ROOT } from '../paths.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

export interface GoldenViolation {
  file: string
  target: string
}

export function findViolations(files: readonly string[]): GoldenViolation[] {
  const violations: GoldenViolation[] = []
  for (let i = 0, { length } = files; i < length; i += 1) {
    const file = files[i]!
    const target = goldenTarget(file)
    if (target) {
      violations.push({ file, target })
    }
  }
  return violations
}

export function trackedExpectedJsonFiles(rootDir: string): string[] {
  const result = gitSync(['ls-files', '*.expected.json'], {
    cwd: rootDir,
  })
  if (result.status !== 0) {
    return []
  }
  return String(result.stdout ?? '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
}

export function main(): void {
  const violations = findViolations(trackedExpectedJsonFiles(REPO_ROOT))
  if (violations.length === 0) {
    debugNs('keel:check', 'All golden fixtures are named *.golden.json')
    return
  }
  logger.fail('Test fixture(s) named *.expected.json — rename to *.golden.json')
  logger.log('')
  for (let i = 0, { length } = violations; i < length; i += 1) {
    const violation = violations[i]!
    logger.log(`  ${violation.file}`)
    logger.log(`    → ${violation.target}`)
  }
  logger.log('')
  logger.log('  Also update the loader that reads these fixtures.')
  logger.log('  Detail: docs/vowen/agents.md/golden-fixtures.md')
  process.exitCode = 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'verifies committed reference fixtures are named *.golden.json, never *.expected.json',
  help: 'Usage: node scripts/vowen/check/golden-fixtures-are-named-golden-at-commit.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
