import {
  cpSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { spawnSync } from 'node:child_process'
import { throwIfSpawnFailed } from '../../process/spawn-result.mts'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { object, flag, withDefault, parse } from '../../cli/optique.mts'
import { createRequire } from 'node:module'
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

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
)
const { strict } = parse(
  object({ strict: withDefault(flag('--strict'), false) }),
  'vowen test:inlinables:contracts',
)
const started = performance.now()
const timings = { strictMirrorMs: 0 }
const workers = Number(process.env.VOWEN_TEST_WORKERS ?? '1')
if (!Number.isInteger(workers) || workers < 1 || workers > 4) {
  throw new Error('VOWEN_TEST_WORKERS must be an integer from 1 to 4')
}
const vitest = process.env.VOWEN_VITEST_DIR
if (!vitest) {
  throw new Error('Set VOWEN_VITEST_DIR to the existing Vitest installation')
}
const inventory = JSON.parse(
  readFileSync(path.join(root, 'test/config/pasta/contracts.json'), 'utf8'),
)
const resolveInstalled = createRequire(
  path.join(vitest, 'package.json'),
).resolve
const aliases = { vitest: path.resolve(vitest, 'dist/index.js') }
for (const dependency of inventory.externalDependencies ?? []) {
  aliases[dependency] = resolveInstalled(dependency)
}
const measuredSources = sourceSnapshot(root, utilitySources(root))
const temporary = mkdtempSync(path.join(os.tmpdir(), 'vowen-extra-tests-'))
const reportDirectory = path.join(
  root,
  'docs/audit',
  strict ? 'extra-strict-execution-coverage' : 'extra-execution-coverage',
)
const resultFile = path.join(
  root,
  'docs/audit',
  strict ? 'extra-strict-results.json' : 'extra-results.json',
)
mkdirSync(path.join(root, 'docs/audit'), { recursive: true })
try {
  mkdirSync(path.join(temporary, 'home'))
  let executionRoot = strict ? path.join(temporary, 'strict') : root
  if (strict) {
    const mirrorStarted = performance.now()
    const neutralized = await createStrictCoverageMirror(
      root,
      executionRoot,
      process.env.VOWEN_ROLLDOWN_MODULE,
      undefined,
      measuredSources,
    )
    executionRoot = realpathSync(executionRoot)
    for (const [directory, filename] of [
      ['bootstrap', 'context-provider.mts'],
      ['', 'probe-contexts.mts'],
    ]) {
      const coverDirectory = path.join(
        executionRoot,
        'scripts/cover',
        directory,
      )
      mkdirSync(coverDirectory, { recursive: true })
      cpSync(
        path.join(root, 'scripts/cover', directory, filename),
        path.join(coverDirectory, filename),
      )
    }
    const processDirectory = path.join(executionRoot, 'scripts/process')
    mkdirSync(processDirectory, { recursive: true })
    cpSync(
      path.join(root, 'scripts/process/spawn-result.mts'),
      path.join(processDirectory, 'spawn-result.mts'),
    )
    const cliDirectory = path.join(executionRoot, 'scripts/cli')
    mkdirSync(cliDirectory, { recursive: true })
    cpSync(
      path.join(root, 'scripts/cli/optique.mts'),
      path.join(cliDirectory, 'optique.mts'),
    )
    const optiqueDirectory = realpathSync(
      path.join(root, 'node_modules/@optique/core'),
    )
    const mirroredOptique = path.join(
      executionRoot,
      'node_modules/@optique/core',
    )
    mkdirSync(path.dirname(mirroredOptique), { recursive: true })
    cpSync(optiqueDirectory, mirroredOptique, { recursive: true })
    writeFileSync(
      path.join(root, 'docs/audit/extra-strict-directives.json'),
      JSON.stringify(
        { mode: 'strict', ignoredDirectivesHonored: false, files: neutralized },
        null,
        2,
      ) + '\n',
    )
    timings.strictMirrorMs = performance.now() - mirrorStarted
  }
  const config = {
    root: executionRoot,
    resolve: { alias: aliases },
    test: {
      include: inventory.selected.map(entry => entry.file),
      pool: 'forks',
      maxWorkers: workers,
      fileParallelism: workers > 1,
      reporters: ['json'],
      outputFile: resultFile,
      testTimeout: 5000,
      hookTimeout: 5000,
      coverage: {
        enabled: true,
        autoAttachSubprocess: true,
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
  const configuration = path.join(temporary, 'vitest.config.mjs')
  writeFileSync(configuration, vitestConfigSource(config, root, executionRoot))
  const coverageTimingFile = path.join(temporary, 'coverage-timings.json')
  const executionStarted = performance.now()
  const result = spawnSync(
    process.execPath,
    [path.resolve(vitest, 'vitest.mjs'), 'run', '--config', configuration],
    {
      cwd: executionRoot,
      stdio: 'inherit',
      timeout: 300_000,
      env: {
        VOWEN_VITEST_DIR: vitest,
        VOWEN_ROLLDOWN_MODULE: process.env.VOWEN_ROLLDOWN_MODULE,
        VOWEN_COVERAGE_TIMING_FILE: coverageTimingFile,
        PATH: process.env.PATH,
        HOME: path.join(temporary, 'home'),
        TMPDIR: temporary,
        CI: '1',
      },
    },
  )
  timings.vitestMs = performance.now() - executionStarted
  throwIfSpawnFailed(result)
  if (result.status !== 0) {
    throw new Error(
      `Extra tests failed (status ${result.status}, signal ${result.signal}); see ${resultFile}`,
    )
  }
  assertSourceSnapshot(root, measuredSources, utilitySources(root))
  writeFileSync(
    path.join(reportDirectory, 'source-snapshot.json'),
    JSON.stringify(measuredSources, null, 2) + '\n',
  )
  if (strict) {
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
  const results = JSON.parse(readFileSync(resultFile, 'utf8'))
  Object.assign(timings, JSON.parse(readFileSync(coverageTimingFile, 'utf8')))
  timings.testsSpanMs =
    Math.max(...results.testResults.map(suite => suite.endTime)) -
    results.startTime
  timings.totalMs = performance.now() - started
  writeFileSync(
    path.join(
      root,
      'docs/audit',
      strict ? 'extra-strict-timings.json' : 'extra-timings.json',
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
  process.exitCode = result.status ?? 1
} finally {
  rmSync(temporary, { recursive: true, force: true })
}
