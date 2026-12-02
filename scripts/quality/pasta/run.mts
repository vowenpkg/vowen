import {
  cpSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
  mkdirSync,
  rmSync,
} from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { object, flag, withDefault, parse } from '../../cli/optique.mts'
import { spawnSync } from 'node:child_process'
import { throwIfSpawnFailed } from '../../process/spawn-result.mts'
import {
  createStrictCoverageMirror,
  restoreCoveragePaths,
} from '../../cover/strict.mts'
import {
  utilitySources,
  sourceSnapshot,
  assertSourceSnapshot,
} from '../source-snapshot.mts'
import { vitestConfigSource } from '../../testing/vitest-snapshots.mts'
import { isMainModule } from '../../../.vowen/scripts/process/is-main-module.mts'
import { runMain } from '../../../.vowen/scripts/process/main/run.mts'
import type { ScriptMeta } from '../../../.vowen/scripts/process/main/run.mts'

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
)

function restoreStrictReports(
  reportDirectory: string,
  resultFile: string,
  executionRoot: string,
): void {
  for (const name of ['coverage-final.json', 'coverage-summary.json']) {
    const report = path.join(reportDirectory, name)
    writeFileSync(
      report,
      JSON.stringify(
        restoreCoveragePaths(
          JSON.parse(readFileSync(report, 'utf8')),
          executionRoot,
          root,
        ),
      ) + '\n',
    )
  }
  const results = JSON.parse(readFileSync(resultFile, 'utf8'))
  if (results.coverageMap) {
    results.coverageMap = restoreCoveragePaths(
      results.coverageMap,
      executionRoot,
      root,
    )
  }
  for (const suite of results.testResults) {
    if (suite.name.startsWith(executionRoot + path.sep)) {
      suite.name = root + suite.name.slice(executionRoot.length)
    }
  }
  writeFileSync(resultFile, JSON.stringify(results) + '\n')
}

function recordUtilityTimings(
  resultFile: string,
  coverageTimingFile: string,
  timings: Record<string, number>,
  started: number,
  workers: number,
  strict: boolean,
): void {
  const results = JSON.parse(readFileSync(resultFile, 'utf8'))
  const coverageTimings = JSON.parse(readFileSync(coverageTimingFile, 'utf8'))
  for (const [key, value] of Object.entries(coverageTimings)) {
    if (key !== '__proto__' && key !== 'constructor' && key !== 'prototype') {
      timings[key] = value as number
    }
  }
  timings.testsSpanMs =
    Math.max(...results.testResults.map(suite => suite.endTime)) -
    results.startTime
  timings.totalMs = performance.now() - started
  writeFileSync(
    path.join(
      root,
      'docs/audit',
      strict ? 'utilities-strict-timings.json' : 'utilities-timings.json',
    ),
    JSON.stringify(
      {
        workers,
        strict,
        passed: results.numPassedTests,
        failed: results.numFailedTests,
        timings,
      },
      null,
      2,
    ) + '\n',
  )
}

export async function main(): Promise<number> {
  const { strict } = parse(
    object({
      strict: withDefault(flag('--strict'), false),
      json: withDefault(flag('--json'), false),
    }),
    'vowen test:inlinables',
  )
  const started = performance.now()
  const timings = { strictMirrorMs: 0 }
  const defaultWorkers = Math.max(1, Math.min(os.availableParallelism(), 8))
  const workers = Number(
    process.env.VOWEN_TEST_WORKERS ?? String(defaultWorkers),
  )
  if (!Number.isInteger(workers) || workers < 1 || workers > 8) {
    throw new Error('VOWEN_TEST_WORKERS must be an integer from 1 to 8')
  }
  const vitest = process.env.VOWEN_VITEST_DIR
  if (!vitest) {
    throw new Error('Set VOWEN_VITEST_DIR to the existing Vitest installation')
  }
  const inventory = JSON.parse(
    readFileSync(path.join(root, 'test/config/pasta/unit.json'), 'utf8'),
  )
  const include = inventory.selected.map(entry => entry.file)
  const directory = mkdtempSync(path.join(os.tmpdir(), 'vowen-coverage-'))
  const measuredSources = sourceSnapshot(root, utilitySources(root))
  const reportDirectory = path.join(
    root,
    'docs/audit',
    strict ? 'strict-execution-coverage' : 'execution-coverage',
  )
  const resultFile = path.join(
    root,
    'docs/audit',
    strict ? 'utilities-strict-results.json' : 'utilities-results.json',
  )
  mkdirSync(path.join(root, 'docs/audit'), { recursive: true })
  try {
    mkdirSync(path.join(directory, 'home'))
    let executionRoot = root
    if (strict) {
      const mirrorStarted = performance.now()
      executionRoot = path.join(directory, 'strict')
      const neutralized = await createStrictCoverageMirror(
        root,
        executionRoot,
        process.env.VOWEN_ROLLDOWN_MODULE,
        ['packages/pasta/src', 'test/pasta/unit'],
        measuredSources,
      )
      cpSync(
        path.join(root, 'package.json'),
        path.join(executionRoot, 'package.json'),
      )
      executionRoot = realpathSync(executionRoot)
      const coverDirectory = path.join(executionRoot, 'scripts/cover/bootstrap')
      mkdirSync(coverDirectory, { recursive: true })
      cpSync(
        path.join(root, 'scripts/cover/bootstrap/context-provider.mts'),
        path.join(
          executionRoot,
          'scripts/cover/bootstrap/context-provider.mts',
        ),
      )
      writeFileSync(
        path.join(root, 'docs/audit/utilities-strict-directives.json'),
        JSON.stringify(
          {
            mode: 'strict',
            ignoredDirectivesHonored: false,
            files: neutralized,
          },
          null,
          2,
        ) + '\n',
      )
      timings.strictMirrorMs = performance.now() - mirrorStarted
    }
    const config = {
      root: executionRoot,
      resolve: { alias: { vitest: path.resolve(vitest, 'dist/index.js') } },
      test: {
        include,
        pool: 'forks',
        maxWorkers: workers,
        fileParallelism: workers > 1,
        reporters: ['json'],
        outputFile: resultFile,
        testTimeout: 2000,
        hookTimeout: 2000,
        coverage: {
          enabled: true,
          provider: 'custom',
          customProviderModule: path.join(
            executionRoot,
            'scripts/cover/bootstrap/context-provider.mts',
          ),
          include: [
            'packages/pasta/src/**/*.mts',
            'packages/pasta/src/*.{mts,cjs}',
          ],
          reporter: ['json', 'json-summary'],
          reportOnFailure: true,
          reportsDirectory: reportDirectory,
        },
      },
    }
    writeFileSync(
      path.join(directory, 'vitest.config.mjs'),
      vitestConfigSource(config, root, executionRoot),
    )
    writeFileSync(
      path.join(root, 'docs/audit/executed-utilities-files.json'),
      JSON.stringify(include, null, 2) + '\n',
    )
    const coverageTimingFile = path.join(directory, 'coverage-timings.json')
    const executionStarted = performance.now()
    const result = spawnSync(
      process.execPath,
      [
        path.resolve(vitest, 'vitest.mjs'),
        'run',
        '--config',
        path.join(directory, 'vitest.config.mjs'),
      ],
      {
        cwd: executionRoot,
        stdio: 'inherit',
        timeout: 300_000,
        env: {
          VOWEN_VITEST_DIR: vitest,
          VOWEN_ROLLDOWN_MODULE: process.env.VOWEN_ROLLDOWN_MODULE,
          VOWEN_COVERAGE_TIMING_FILE: coverageTimingFile,
          PATH: process.env.PATH,
          HOME: path.join(directory, 'home'),
          TMPDIR: directory,
          CI: '1',
        },
      },
    )
    timings.vitestMs = performance.now() - executionStarted
    throwIfSpawnFailed(result)
    if (result.status !== 0) {
      throw new Error(
        `Upstream tests failed (status ${result.status}, signal ${result.signal}); see ${resultFile}`,
      )
    }
    assertSourceSnapshot(root, measuredSources, utilitySources(root))
    writeFileSync(
      path.join(reportDirectory, 'source-snapshot.json'),
      JSON.stringify(measuredSources, null, 2) + '\n',
    )
    if (strict) {
      restoreStrictReports(reportDirectory, resultFile, executionRoot)
    }
    recordUtilityTimings(
      resultFile,
      coverageTimingFile,
      timings,
      started,
      workers,
      strict,
    )
    return result.status ?? 1
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'Run Vitest execution coverage over inlinable pasta utility modules',
  help: 'Usage: node scripts/quality/pasta/run.mts [--strict] [--json]',
  json: 'result',
  intents: ['run inlinables tests', 'run pasta unit coverage'],
}

if (isMainModule(import.meta.url)) {
  runMain(main, SCRIPT_META)
}
