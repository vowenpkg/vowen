#!/usr/bin/env node
/**
 * @file Keel check — every hook ships more than a token unit test. Hook tests
 *   are keel-only, so a member ships the sources and reports no gaps.
 *   Usage: node scripts/vowen/check/hooks-have-unit-tests.mts [--quiet]
 */

import { getScriptLogger } from '../process/script-output.mts'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from '@fleet/lib-stable/debug/output'

import {
  countTestCases,
  findHookTest,
  listEnforcerDirs,
  MIN_HOOK_CASES,
} from '../lib/unit-test-scan.mts'
import { OWNS_RELOCATED_TESTS, REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScanOptions, TestGap } from '../lib/unit-test-scan.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

export function scanHooks(
  repoRoot: string,
  options?: ScanOptions | undefined,
): TestGap[] {
  const opts = { __proto__: null, ...options } as ScanOptions
  if (!(opts.ownsRelocatedTests ?? OWNS_RELOCATED_TESTS)) {
    return []
  }
  const gaps: TestGap[] = []
  for (const seg of ['keel', 'repo']) {
    const hooksDir = path.join(repoRoot, '.claude', 'hooks', seg)
    for (const name of listEnforcerDirs(hooksDir)) {
      const dir = path.join(hooksDir, name)
      if (!existsSync(path.join(dir, 'index.mts'))) {
        continue
      }
      const testPath = findHookTest(repoRoot, name)
      if (!testPath) {
        gaps.push({
          kind: 'hook',
          name,
          reason: `no test under test/vowen/unit/hooks/${name}/index.test.mts or test/repo/.../hooks/${name}.test.mts`,
        })
        continue
      }
      const cases = countTestCases(readFileSync(testPath, 'utf8'))
      if (cases < MIN_HOOK_CASES) {
        gaps.push({
          kind: 'hook',
          name,
          reason: `token test — only ${cases} case(s); needs both a fires-case and a passes-case (plus bypass/pass-through/edge)`,
        })
      }
    }
  }
  return gaps
}

export function main(): void {
  const quiet = process.argv.includes('--quiet')
  const gaps = scanHooks(REPO_ROOT)
  if (gaps.length) {
    logger.fail('[check-hooks-have-unit-tests] hooks missing thorough tests:')
    for (let i = 0, { length } = gaps; i < length; i += 1) {
      const gap = gaps[i]!
      logger.fail(`  ${gap.name} — ${gap.reason}`)
    }
    logger.error(
      '  Code is law: a hook ships its tests (fires, passes, bypass, edge) in the same change.',
    )
    process.exitCode = 1
    return
  }
  if (!quiet) {
    debugNs(
      'keel:check',
      '[check-hooks-have-unit-tests] every hook carries tests.',
    )
  }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'checks every hook ships more than a token unit test',
  help: `Usage: node scripts/vowen/check/hooks-have-unit-tests.mts [flags]

  --quiet  suppress the pass message`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
