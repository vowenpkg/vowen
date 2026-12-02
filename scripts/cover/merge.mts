import {
  mkdirSync,
  existsSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  utilitySources,
  assertSourceSnapshot,
} from '../quality/source-snapshot.mts'
import { nativeCoverageFiles } from './native.mts'
import { object, flag, withDefault, parse } from '../cli/optique.mts'
import { isMainModule, runMain } from '../cli/run-main.mts'
import type { ScriptMeta } from '../cli/run-main.mts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

export function main(): number {
  const { check, src, scripts, dotvowen } = parse(
    object({
      check: withDefault(flag('--check'), false),
      src: withDefault(flag('--src'), false),
      scripts: withDefault(flag('--scripts'), false),
      dotvowen: withDefault(flag('--dotvowen'), false),
      json: withDefault(flag('--json'), false),
    }),
    'vowen coverage',
  )
  if ([src, scripts, dotvowen].filter(Boolean).length > 1) {
    throw new Error('Choose exactly one coverage scope flag')
  }
  const vitest = process.env.VOWEN_VITEST_DIR
  if (!vitest) {
    throw new Error('Set VOWEN_VITEST_DIR to the existing Vitest installation')
  }
  const require = createRequire(
    path.resolve(vitest, '../@vitest/coverage-v8/dist/index.js'),
  )
  const { createCoverageMap } = require('istanbul-lib-coverage')
  const map = createCoverageMap({})
  let includedRuns = []
  let execution
  function loadNativeCoverage(prefix) {
    const strictDirectory = path.join(
      root,
      'docs/audit/native-strict-execution-coverage',
    )
    let directory = strictDirectory
    const reportScope = prefix === '.vowen/scripts' ? 'dotvowen' : prefix
    const scopedDirectory = path.join(
      root,
      `docs/audit/native-${reportScope}-execution-coverage`,
    )
    const files = nativeCoverageFiles(root, reportScope)
    let snapshotVerified = false
    if (
      ['scripts', 'src', '.vowen/scripts'].includes(prefix) &&
      existsSync(path.join(scopedDirectory, 'run.json'))
    ) {
      const versions = JSON.parse(
        readFileSync(
          path.join(scopedDirectory, prefix, 'source-versions.json'),
          'utf8',
        ),
      )
      try {
        assertSourceSnapshot(
          root,
          Object.fromEntries(
            versions.map(({ file, sha256 }) => [file, sha256]),
          ),
          files,
        )
        directory = scopedDirectory
        snapshotVerified = true
      } catch (error) {
        if (
          error.message !==
            'Coverage source snapshot is stale; rerun the measured suites' ||
          !existsSync(path.join(strictDirectory, 'run.json'))
        ) {
          throw error
        }
      }
    }
    const run = JSON.parse(
      readFileSync(path.join(directory, 'run.json'), 'utf8'),
    )
    if (run.nativeExitCode !== 0 || run.observerExitCode !== 0) {
      throw new Error('Native and copied-source coverage suites must both pass')
    }
    execution = {
      platform: run.platform,
      arch: run.arch,
      node: run.node,
    }
    const category = path.join(directory, prefix)
    const scope = JSON.parse(
      readFileSync(path.join(category, 'scope.json'), 'utf8'),
    )
    if (scope.scope?.[0] !== `${prefix}/**/*.{mjs,mts}`) {
      throw new Error(`Native coverage scope is invalid: ${prefix}`)
    }
    if (!snapshotVerified) {
      const versions = JSON.parse(
        readFileSync(path.join(category, 'source-versions.json'), 'utf8'),
      )
      assertSourceSnapshot(
        root,
        Object.fromEntries(versions.map(({ file, sha256 }) => [file, sha256])),
        files,
      )
    }
    return JSON.parse(
      readFileSync(path.join(category, 'coverage-final.json'), 'utf8'),
    )
  }
  if (src || scripts || dotvowen) {
    const selectedPrefix = src ? 'src' : scripts ? 'scripts' : '.vowen/scripts'
    const selectedPath = selectedPrefix + '/'
    const native = loadNativeCoverage(selectedPrefix)
    for (const [filename, coverage] of Object.entries(native)) {
      const relative = path.relative(root, filename).replaceAll(path.sep, '/')
      if (relative.startsWith(selectedPath)) {
        map.merge({ [filename]: coverage })
      }
    }
    // Independent unit, integration, E2E, and shard runs can publish immutable
    // reports here. The native report above supplies the full denominator; each
    // extra report contributes hits only to the matching source category.
    const runRoot = path.join(
      root,
      'docs/audit/coverage-runs',
      selectedPrefix.replaceAll('/', '-'),
    )
    includedRuns = [{ suite: 'native', shard: 'all', run: 'current-checkout' }]
    if (existsSync(runRoot)) {
      const identities = new Set()
      for (const run of readdirSync(runRoot, { withFileTypes: true })) {
        if (!run.isDirectory()) {
          continue
        }
        const directory = path.join(runRoot, run.name)
        const scope = JSON.parse(
          readFileSync(path.join(directory, 'scope.json'), 'utf8'),
        )
        if (
          scope.passed !== true ||
          !scope.run ||
          !scope.suite ||
          !scope.shard ||
          JSON.stringify(scope.scope) !==
            JSON.stringify([`${selectedPath}**/*.{mjs,mts}`]) ||
          !Array.isArray(scope.sourceVersions) ||
          scope.platform !== execution.platform ||
          scope.arch !== execution.arch ||
          scope.node !== execution.node
        ) {
          throw new Error(`Incomplete coverage run: ${run.name}`)
        }
        const identity = `${scope.run}/${scope.suite}/${scope.shard}`
        if (identities.has(identity)) {
          throw new Error(`Duplicate coverage run: ${identity}`)
        }
        identities.add(identity)
        includedRuns.push({
          run: scope.run,
          suite: scope.suite,
          shard: scope.shard,
        })
        const versions = Object.fromEntries(
          scope.sourceVersions.map(({ file, sha256 }) => [file, sha256]),
        )
        if (
          !Object.keys(versions).length ||
          Object.keys(versions).some(file => !file.startsWith(selectedPath))
        ) {
          throw new Error(`Coverage run crosses source scope: ${run.name}`)
        }
        assertSourceSnapshot(root, versions)
        const report = JSON.parse(
          readFileSync(path.join(directory, 'coverage-final.json'), 'utf8'),
        )
        if (Object.keys(report).length === 0) {
          throw new Error(`Coverage run contains no files: ${run.name}`)
        }
        for (const [filename, coverage] of Object.entries(report)) {
          const relative = path
            .relative(root, filename)
            .replaceAll(path.sep, '/')
          if (!relative.startsWith(selectedPath) || !versions[relative]) {
            throw new Error(
              `Coverage run contains out-of-scope file: ${relative}`,
            )
          }
          map.merge({ [filename]: coverage })
        }
      }
    }
  } else {
    for (const directory of [
      'strict-execution-coverage',
      'extra-strict-execution-coverage',
    ]) {
      const snapshot = JSON.parse(
        readFileSync(
          path.join(root, 'docs/audit', directory, 'source-snapshot.json'),
          'utf8',
        ),
      )
      assertSourceSnapshot(root, snapshot, utilitySources(root))
      map.merge(
        JSON.parse(
          readFileSync(
            path.join(root, 'docs/audit', directory, 'coverage-final.json'),
            'utf8',
          ),
        ),
      )
    }
  }
  const summary = { total: map.getCoverageSummary().toJSON() }
  for (const file of map.files().toSorted()) {
    summary[file] = map.fileCoverageFor(file).toSummary().toJSON()
  }
  const reportName = src
    ? 'combined-src-execution-coverage'
    : scripts
      ? 'combined-scripts-execution-coverage'
      : dotvowen
        ? 'combined-dotvowen-scripts-execution-coverage'
        : 'combined-strict-execution-coverage'
  const destination = path.join(root, 'docs/audit', reportName)
  mkdirSync(destination, { recursive: true })
  writeFileSync(
    path.join(destination, 'coverage-final.json'),
    JSON.stringify(map.toJSON()) + '\n',
  )
  writeFileSync(
    path.join(destination, 'coverage-summary.json'),
    JSON.stringify(summary) + '\n',
  )
  const evidence = {
    scope: src
      ? ['src/**/*.{mjs,mts}']
      : scripts
        ? ['scripts/**/*.{mjs,mts}']
        : dotvowen
          ? ['.vowen/scripts/**/*.mts']
          : ['packages/pasta/src/**/*.mts', 'packages/pasta/src/*.{mts,cjs}'],
    ignoredDirectivesHonored: false,
    total: summary.total,
    runs: src || scripts || dotvowen ? includedRuns : undefined,
    execution: src || scripts || dotvowen ? execution : undefined,
    wholeProjectComplete: false,
    ...(src && {
      generatedValidation: {
        excludedFromAuthoredLineCoverage: ['src/vowen/config.validator.mts'],
        verifiedBy: 'test/vowen/config-validator.test.mts',
      },
    }),
    limitations: [
      src || scripts || dotvowen
        ? 'This report contains only the selected authored source directory. Other source trees and templates require separate reports.'
        : 'This report covers imported executable utilities, not all Vowen CLI, MCP, templates, replacements or archived raw sources.',
      'Execution coverage does not establish a fuzz generator for each method.',
      'Node-specific execution does not establish Windows or browser equivalence.',
    ],
  }
  writeFileSync(
    path.join(destination, 'scope.json'),
    JSON.stringify(evidence, null, 2) + '\n',
  )
  console.log(JSON.stringify(evidence, null, 2))
  if (check) {
    if (
      ['lines', 'statements', 'functions', 'branches'].some(
        metric => summary.total[metric].covered !== summary.total[metric].total,
      )
    ) {
      return 1
    }
  }
  return 0
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'Merge native and shard V8 coverage reports for src, scripts, or .vowen/scripts and optionally enforce 100% coverage',
  help: 'Usage: node scripts/cover/merge.mts [--src|--scripts|--dotvowen] [--check] [--json]',
  json: 'native',
  intents: ['merge coverage reports', 'verify merged execution coverage'],
}

if (isMainModule(import.meta.url)) {
  runMain(main, SCRIPT_META)
}
