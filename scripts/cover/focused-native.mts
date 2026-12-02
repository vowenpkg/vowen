import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

import {
  nativeCoverageFiles,
  nativeTestFiles,
  passingTapTestNames,
  runNativeCoverage,
} from './native.mts'
import { assertSourceSnapshot } from '../quality/source-snapshot.mts'
import { isMainModule } from '../../.vowen/scripts/process/is-main-module.mts'
import { runMain } from '../../.vowen/scripts/process/main/run.mts'
import type { ScriptMeta } from '../../.vowen/scripts/process/main/run.mts'

const targetPercent = 99

function readJson(filename) {
  return JSON.parse(readFileSync(filename, 'utf8'))
}

export function parseFocusedCoverageArgs(args) {
  let scope = 'src'
  let glob
  for (let index = 0, { length } = args; index < length; index += 1) {
    const argument = args[index]
    if (argument === '--') {
      continue
    } else if (argument === '--scope') {
      scope = args[index + 1]
      if (!scope || scope.startsWith('--')) {
        throw new Error('--scope requires src, scripts, or dotvowen')
      }
      index += 1
    } else if (argument === '--glob') {
      glob = args[index + 1]
      if (!glob || glob.startsWith('--')) {
        throw new Error('--glob requires a test name glob')
      }
      index += 1
    } else {
      throw new Error(`Unknown focused coverage option: ${argument}`)
    }
  }
  if (!['src', 'scripts', 'dotvowen'].includes(scope)) {
    throw new Error(`Unsupported focused coverage scope: ${scope}`)
  }
  return { scope, glob }
}

export function testNameGlobToRegExp(glob) {
  if (typeof glob !== 'string' || glob.length === 0) {
    throw new Error('Test name glob must be a non-empty string')
  }
  const source = [...glob]
    .map(character => {
      if (character === '*') return '.*'
      if (character === '?') return '.'
      return /[\\^$.*+?()[\]{}|]/u.test(character)
        ? `\\${character}`
        : character
    })
    .join('')
  return `^${source}$`
}

export function estimateFocusedCoverage(baseline, focused, createCoverageMap) {
  const baselineMap = createCoverageMap(structuredClone(baseline))
  const before = baselineMap.getCoverageSummary().toJSON()
  baselineMap.merge(structuredClone(focused))
  const after = baselineMap.getCoverageSummary().toJSON()
  for (const metric of ['lines', 'statements', 'functions', 'branches']) {
    if (before[metric].total !== after[metric].total) {
      throw new Error(`Focused coverage changed the ${metric} denominator`)
    }
  }
  return {
    baseline: before,
    projected: after,
    gain: Object.fromEntries(
      ['lines', 'statements', 'functions', 'branches'].map(metric => [
        metric,
        after[metric].covered - before[metric].covered,
      ]),
    ),
  }
}

function loadCoverageTools() {
  const vitest = process.env.VOWEN_VITEST_DIR
  if (!vitest) {
    throw new Error('Set VOWEN_VITEST_DIR to the existing Vitest installation')
  }
  const require = createRequire(
    path.resolve(vitest, '../@vitest/coverage-v8/dist/index.js'),
  )
  return require('istanbul-lib-coverage').createCoverageMap
}

function verifyCurrentBaseline(root, scope) {
  const prefix = { src: 'src', scripts: 'scripts', dotvowen: '.vowen/scripts' }[
    scope
  ]
  const reportScope = scope === 'dotvowen' ? scope : prefix
  const nativeDirectory = path.join(
    root,
    `docs/audit/native-${reportScope}-execution-coverage`,
  )
  const combinedReportScope = scope === 'dotvowen' ? 'dotvowen-scripts' : scope
  const combinedDirectory = path.join(
    root,
    `docs/audit/combined-${combinedReportScope}-execution-coverage`,
  )
  const nativeRun = readJson(path.join(nativeDirectory, 'run.json'))
  const combinedScope = readJson(path.join(combinedDirectory, 'scope.json'))
  const baseline = readJson(path.join(combinedDirectory, 'coverage-final.json'))
  if (nativeRun.nativeExitCode !== 0 || nativeRun.observerExitCode !== 0) {
    throw new Error('The last native coverage baseline did not pass')
  }
  if (
    !combinedScope.runs?.some(run => run.suite === 'native') ||
    combinedScope.execution?.platform !== nativeRun.platform ||
    combinedScope.execution?.arch !== nativeRun.arch ||
    combinedScope.execution?.node !== nativeRun.node
  ) {
    throw new Error(
      'The combined coverage report does not match the last native baseline',
    )
  }
  const files = nativeCoverageFiles(root, scope)
  const versions = readJson(
    path.join(nativeDirectory, prefix, 'source-versions.json'),
  )
  assertSourceSnapshot(
    root,
    Object.fromEntries(versions.map(({ file, sha256 }) => [file, sha256])),
    files,
  )
  const relativeBaselineFiles = Object.keys(baseline)
    .map(filename => path.relative(root, filename).replaceAll(path.sep, '/'))
    .filter(filename => filename.startsWith(prefix + '/'))
    .toSorted()
  if (
    JSON.stringify(relativeBaselineFiles) !== JSON.stringify(files.toSorted())
  ) {
    throw new Error(
      'The combined report source inventory differs from the current coverage baseline',
    )
  }
  return { baseline, files, versions, nativeRun }
}

function focusedInputKey(root, scope, glob, files) {
  const tests = nativeTestFiles(root, scope)
  const inputFiles = [...files, ...tests, 'package.json', 'pnpm-lock.yaml']
    .filter(filename => existsSync(path.join(root, filename)))
    .toSorted()
  const hash = createHash('sha256')
  hash.update(
    JSON.stringify({
      scope,
      glob,
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      rollup: process.env.VOWEN_ROLLDOWN_MODULE,
      vitest: process.env.VOWEN_VITEST_DIR,
    }),
  )
  for (const file of inputFiles) {
    hash
      .update('\0')
      .update(file)
      .update('\0')
      .update(readFileSync(path.join(root, file)))
  }
  return hash.digest('hex')
}

async function runAuthoritativeCoverage(root, scope) {
  const nativeStatus = await runNativeCoverage(root, { scope })
  if (nativeStatus !== 0) {
    throw new Error(`Authoritative native coverage failed: ${scope}`)
  }
  const flag = { src: '--src', scripts: '--scripts', dotvowen: '--dotvowen' }[
    scope
  ]
  const result = spawnSync(
    process.execPath,
    [path.join(root, 'scripts/cover/merge.mts'), flag],
    { cwd: root, stdio: 'inherit', env: process.env },
  )
  if (result.error) {
    throw result.error
  }
  if (result.status !== 0) {
    throw new Error(`Coverage merge failed: ${scope}`)
  }
}

export async function runFocusedCoverage(root, options) {
  const { scope, glob } = options
  if (!glob) {
    await runAuthoritativeCoverage(root, scope)
    return { scope, execution: 'complete' }
  }
  const testNamePattern = testNameGlobToRegExp(glob)
  const { baseline, files } = verifyCurrentBaseline(root, scope)
  const key = focusedInputKey(root, scope, glob, files)
  const reportDirectory = path.join(
    root,
    '.cache/vowen/coverage/focused-native',
    scope,
    key,
  )
  const receiptPath = path.join(reportDirectory, 'focus-inputs.json')
  await runNativeCoverage(root, {
    scope,
    testNamePattern,
    outputDirectory: reportDirectory,
  })
  const run = readJson(path.join(reportDirectory, 'run.json'))
  if (run.testExitCode !== 0) {
    throw new Error('Focused native coverage tests failed')
  }
  const passed = passingTapTestNames(
    readFileSync(path.join(reportDirectory, 'tests.tap'), 'utf8'),
  )
  writeFileSync(
    receiptPath,
    JSON.stringify({ key, glob, passed }, null, 2) + '\n',
  )

  const receipt = readJson(receiptPath)
  const focused = readJson(
    path.join(
      reportDirectory,
      scope === 'dotvowen' ? '.vowen/scripts' : scope,
      'coverage-final.json',
    ),
  )
  if (!receipt.passed?.length) {
    throw new Error('Focused coverage receipt contains no passing tests')
  }
  const estimate = estimateFocusedCoverage(
    baseline,
    focused,
    loadCoverageTools(),
  )
  const projectedPercent = estimate.projected.lines.pct
  const result = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    baselineGeneratedAt: readJson(
      path.join(root, `docs/audit/native-${scope}-execution-coverage/run.json`),
    ).snapshotStartedAt,
    scope,
    testNameGlob: glob,
    selectedTests: receipt.passed,
    inputKey: key,
    execution: 'executed',
    baseline: estimate.baseline,
    projected: estimate.projected,
    gain: estimate.gain,
    projectedLinePercent: projectedPercent,
    targetPercent,
    verificationRequired: projectedPercent >= targetPercent,
    note: 'Focused estimate unions exact native Istanbul locations into the last complete combined report. Full coverage verifies the estimate before it becomes authoritative.',
  }
  const estimatePath = path.join(reportDirectory, 'estimate.json')
  mkdirSync(reportDirectory, { recursive: true })
  writeFileSync(estimatePath, JSON.stringify(result, null, 2) + '\n')
  console.log(JSON.stringify(result, null, 2))

  if (result.verificationRequired) {
    await runAuthoritativeCoverage(root, scope)
    const refreshed = verifyCurrentBaseline(root, scope)
    result.verifiedLinePercent = refreshed.nativeRun
      ? readJson(
          path.join(
            root,
            `docs/audit/combined-${scope === 'dotvowen' ? 'dotvowen-scripts' : scope}-execution-coverage/scope.json`,
          ),
        ).total.lines.pct
      : null
    result.verified = result.verifiedLinePercent >= targetPercent
    writeFileSync(estimatePath, JSON.stringify(result, null, 2) + '\n')
    console.log(
      `Verified ${scope} line coverage: ${result.verifiedLinePercent}%`,
    )
  }
  return result
}

export function repoRoot() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
}

export async function main(args = process.argv.slice(2)) {
  const filtered = args.filter(arg => arg !== '--json')
  await runFocusedCoverage(repoRoot(), parseFocusedCoverageArgs(filtered))
  return 0
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'Run focused native V8 coverage for a scope (src, scripts, or dotvowen) and project line coverage gain',
  help: 'Usage: node scripts/cover/focused-native.mts --scope <src|scripts|dotvowen> [--glob <pattern>] [--json]',
  json: 'native',
  intents: ['run focused native coverage', 'estimate focused coverage gain'],
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(process.argv.slice(2)), SCRIPT_META)
}
