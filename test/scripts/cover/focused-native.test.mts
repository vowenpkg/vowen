import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  estimateFocusedCoverage,
  parseFocusedCoverageArgs,
  repoRoot,
  testNameGlobToRegExp,
} from '../../../scripts/cover/focused-native.mts'
import { passingTapTestNames } from '../../../scripts/cover/native.mts'

const vitest =
  process.env.VOWEN_VITEST_DIR || path.resolve('node_modules/vitest')
const require = createRequire(
  path.resolve(vitest, '../@vitest/coverage-v8/dist/index.js'),
)
const createCoverageMap = require('istanbul-lib-coverage').createCoverageMap

function fileCoverage(statementMap, statements) {
  return {
    path: '/repo/src/example.mjs',
    statementMap,
    fnMap: {},
    branchMap: {},
    s: statements,
    f: {},
    b: {},
  }
}

test('coverage options accept an optional test glob for each scope', () => {
  assert.deepEqual(
    parseFocusedCoverageArgs([
      '--',
      '--scope',
      'src',
      '--glob',
      '*parser handles*',
    ]),
    { scope: 'src', glob: '*parser handles*' },
  )
  assert.throws(
    () => parseFocusedCoverageArgs(['--glob']),
    /requires a test name glob/u,
  )
  assert.deepEqual(parseFocusedCoverageArgs(['--scope', 'dotvowen']), {
    scope: 'dotvowen',
    glob: undefined,
  })
  assert.deepEqual(parseFocusedCoverageArgs([]), {
    scope: 'src',
    glob: undefined,
  })
  assert.throws(
    () => parseFocusedCoverageArgs(['--scope', 'all', '--glob', 'x']),
    /Unsupported/u,
  )
  assert.throws(
    () => parseFocusedCoverageArgs(['--scope']),
    /requires src, scripts, or dotvowen/u,
  )
  assert.throws(
    () => parseFocusedCoverageArgs(['--glob', 'x', '--unexpected']),
    /Unknown/u,
  )
  assert.throws(
    () => parseFocusedCoverageArgs(['--glob', '']),
    /requires a test name glob/u,
  )
})

test('test name globs support wildcards and escape regular-expression syntax', () => {
  const wildcard = new RegExp(testNameGlobToRegExp('*parser?'))
  assert.equal(wildcard.test('parser1'), true)
  assert.equal(wildcard.test('test parser1'), true)
  assert.equal(wildcard.test('parser12'), false)

  const literal = new RegExp(testNameGlobToRegExp('literal [name]'))
  assert.equal(literal.test('literal [name]'), true)
  assert.equal(literal.test('literal name'), false)

  assert.equal(testNameGlobToRegExp('*parser?'), '^.*parser.$')
  assert.equal(testNameGlobToRegExp('literal [name]'), '^literal \\[name\\]$')
  assert.throws(() => testNameGlobToRegExp(''), /non-empty/u)
})

test('focused hits add to the full map without changing its denominator', () => {
  const start = line => ({
    start: { line, column: 0 },
    end: { line, column: 8 },
  })
  const baseline = {
    '/repo/src/example.mjs': fileCoverage(
      { 0: start(1), 1: start(2) },
      { 0: 1, 1: 0 },
    ),
  }
  const focused = {
    '/repo/src/example.mjs': fileCoverage(
      { 0: start(1), 1: start(2) },
      { 0: 0, 1: 1 },
    ),
  }
  const estimate = estimateFocusedCoverage(baseline, focused, createCoverageMap)
  assert.equal(estimate.baseline.lines.total, 2)
  assert.equal(estimate.projected.lines.total, 2)
  assert.equal(estimate.baseline.lines.covered, 1)
  assert.equal(estimate.projected.lines.covered, 2)
  assert.equal(estimate.gain.lines, 1)
})

test('focused merge rejects new executable locations and changed denominators', () => {
  const baseline = {
    '/repo/src/example.mjs': fileCoverage(
      { 0: { start: { line: 1, column: 0 }, end: { line: 1, column: 8 } } },
      { 0: 1 },
    ),
  }
  const changed = {
    '/repo/src/example.mjs': fileCoverage(
      {
        0: { start: { line: 1, column: 0 }, end: { line: 1, column: 8 } },
        1: { start: { line: 2, column: 0 }, end: { line: 2, column: 8 } },
      },
      { 0: 1, 1: 1 },
    ),
  }
  assert.throws(
    () => estimateFocusedCoverage(baseline, changed, createCoverageMap),
    /changed the (?:lines|statements) denominator/u,
  )
})

test('TAP extraction records passing selected tests and excludes skipped tests', () => {
  assert.deepEqual(
    passingTapTestNames(
      [
        '1..0',
        '# Subtest: test/src/example.test.mts',
        'ok 1 - test/src/example.test.mts',
        '# Subtest: parser accepts valid input',
        'ok 2 - parser accepts valid input',
        '# Subtest: parser rejects invalid input',
        'ok 3 - parser rejects invalid input',
        '# Subtest: unrelated case',
        'ok 4 - unrelated case # SKIP filtered out',
        '',
      ].join('\n'),
    ),
    ['parser accepts valid input', 'parser rejects invalid input'],
  )
})

test('repoRoot resolves to the repository root', () => {
  const expected = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../..',
  )
  assert.equal(repoRoot(), expected)
})

test('runFocusedCoverage covers authoritative, baseline validation, focused estimation, and verification paths', t => {
  const tmpdir = mkdtempSync(path.join(os.tmpdir(), 'vowen-focused-native-'))
  t.after(() => rmSync(tmpdir, { recursive: true, force: true }))

  const realNativeUrl = pathToFileURL(
    fileURLToPath(
      new URL('../../../scripts/cover/native.mts', import.meta.url),
    ),
  ).href
  const focusedScriptPath = fileURLToPath(
    new URL('../../../scripts/cover/focused-native.mts', import.meta.url),
  )
  const focusedScriptUrl = pathToFileURL(focusedScriptPath).href

  const nativeMockPath = path.join(tmpdir, 'native-mock.mjs')
  const cpMockPath = path.join(tmpdir, 'cp-mock.mjs')
  const preloadPath = path.join(tmpdir, 'preload.mjs')
  const runnerPath = path.join(tmpdir, 'runner.mjs')

  writeFileSync(
    nativeMockPath,
    `import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
export { passingTapTestNames } from ${JSON.stringify(realNativeUrl)}

function readBehavior(root) {
  try {
    return JSON.parse(readFileSync(path.join(root, 'mock-behavior.json'), 'utf8'))
  } catch {
    return {}
  }
}

export function nativeCoverageFiles(_root, scope = 'all') {
  if (scope === 'dotvowen') return ['.vowen/scripts/a.mts']
  if (scope === 'scripts') return ['scripts/a.mjs']
  return ['src/a.mjs']
}

export function nativeTestFiles() {
  return ['test/a.test.mts']
}

export async function runNativeCoverage(root, options = {}) {
  if (process.env.VOWEN_THROW_NON_ERROR === '1') {
    throw 'non-error native failure'
  }
  const behavior = readBehavior(root)
  if (!options.outputDirectory) {
    if (behavior.afterAuthoritative) {
      for (const [rel, content] of Object.entries(behavior.afterAuthoritative)) {
        const dest = path.join(root, rel)
        mkdirSync(path.dirname(dest), { recursive: true })
        writeFileSync(dest, typeof content === 'string' ? content : JSON.stringify(content))
      }
    }
    return behavior.authoritativeExit ?? 0
  }
  const prefix = options.scope === 'dotvowen' ? '.vowen/scripts' : options.scope
  mkdirSync(path.join(options.outputDirectory, prefix), { recursive: true })
  writeFileSync(
    path.join(options.outputDirectory, 'run.json'),
    JSON.stringify({ testExitCode: behavior.focusedTestExit ?? 0 }),
  )
  writeFileSync(
    path.join(options.outputDirectory, 'tests.tap'),
    behavior.focusedTap ?? '# Subtest: example test\\nok 1 - example test\\n',
  )
  writeFileSync(
    path.join(options.outputDirectory, prefix, 'coverage-final.json'),
    JSON.stringify(behavior.focusedCoverage ?? {}),
  )
  return 0
}\n`,
  )

  writeFileSync(
    cpMockPath,
    `import * as realCp from 'node:child_process'
export * from 'node:child_process'
export function spawnSync(cmd, args, opts) {
  if (process.env.VOWEN_MOCK_SPAWN_ERROR === '1') {
    return { status: null, error: new Error('mock spawn error') }
  }
  if (process.env.VOWEN_MOCK_CLI_MERGE === '1') {
    return { status: 0 }
  }
  return realCp.spawnSync(cmd, args, opts)
}\n`,
  )

  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/scripts/cover/focused-native.mts')) {
      if (specifier === './native.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(nativeMockPath).href)} }
      }
      if (specifier === 'node:child_process') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(cpMockPath).href)} }
      }
    }
    return nextResolve(specifier, ctx)
  },
})\n`,
  )

  writeFileSync(
    runnerPath,
    `import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { runFocusedCoverage } from ${JSON.stringify(focusedScriptUrl)}

const root = ${JSON.stringify(path.join(tmpdir, 'workspace'))}
const sha256 = content => createHash('sha256').update(content).digest('hex')
const stmt = line => ({ start: { line, column: 0 }, end: { line, column: 8 } })
const makeCov = (filePath, counts) => ({
  path: filePath,
  statementMap: Object.fromEntries(counts.map((_, index) => [index, stmt(index + 1)])),
  fnMap: {},
  branchMap: {},
  s: Object.fromEntries(counts.map((count, index) => [index, count])),
  f: {},
  b: {},
})

function setupWorkspace(scope, options = {}) {
  rmSync(root, { recursive: true, force: true })
  const prefix = scope === 'dotvowen' ? '.vowen/scripts' : scope
  const reportScope = scope === 'dotvowen' ? 'dotvowen' : prefix
  const combinedScope = scope === 'dotvowen' ? 'dotvowen-scripts' : scope
  const srcFile = path.join(root, prefix, scope === 'dotvowen' ? 'a.mts' : 'a.mjs')
  const relSrc = scope === 'dotvowen' ? '.vowen/scripts/a.mts' : prefix + '/a.mjs'
  mkdirSync(path.dirname(srcFile), { recursive: true })
  const srcContent = 'export const a = 1\\nexport const b = 2\\n'
  writeFileSync(srcFile, srcContent)
  mkdirSync(path.join(root, 'test'), { recursive: true })
  writeFileSync(path.join(root, 'test/a.test.mts'), 'import test from "node:test"\\n')
  writeFileSync(path.join(root, 'package.json'), '{"name":"fixture"}\\n')
  writeFileSync(path.join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\\n')
  mkdirSync(path.join(root, 'scripts/cover'), { recursive: true })
  writeFileSync(
    path.join(root, 'scripts/cover/merge.mts'),
    'process.exit(Number(process.env.VOWEN_MERGE_EXIT || 0))\\n',
  )
  const nativeDir = path.join(root, 'docs/audit/native-' + reportScope + '-execution-coverage')
  const combinedDir = path.join(root, 'docs/audit/combined-' + combinedScope + '-execution-coverage')
  mkdirSync(path.join(nativeDir, prefix), { recursive: true })
  mkdirSync(combinedDir, { recursive: true })
  writeFileSync(
    path.join(nativeDir, 'run.json'),
    JSON.stringify({
      nativeExitCode: options.nativeExitCode ?? 0,
      observerExitCode: options.observerExitCode ?? 0,
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      snapshotStartedAt: '2026-01-01T00:00:00.000Z',
    }),
  )
  writeFileSync(
    path.join(nativeDir, prefix, 'source-versions.json'),
    JSON.stringify([{ file: relSrc, sha256: sha256(srcContent) }]),
  )
  writeFileSync(
    path.join(combinedDir, 'scope.json'),
    JSON.stringify({
      runs: options.runs ?? [{ suite: 'native' }],
      execution: {
        platform: options.platform ?? process.platform,
        arch: process.arch,
        node: process.version,
      },
      total: { lines: { pct: options.totalPct ?? 100 } },
    }),
  )
  const baselineCov = options.baselineCov ?? { [srcFile]: makeCov(srcFile, [1, 0]) }
  writeFileSync(path.join(combinedDir, 'coverage-final.json'), JSON.stringify(baselineCov))
  return { srcFile, combinedDir }
}

// 1. Authoritative error & success paths (no glob)
setupWorkspace('src')
writeFileSync(path.join(root, 'mock-behavior.json'), JSON.stringify({ authoritativeExit: 1 }))
await assert.rejects(
  () => runFocusedCoverage(root, { scope: 'src' }),
  /Authoritative native coverage failed: src/u,
)

writeFileSync(path.join(root, 'mock-behavior.json'), JSON.stringify({ authoritativeExit: 0 }))
process.env.VOWEN_MOCK_SPAWN_ERROR = '1'
await assert.rejects(
  () => runFocusedCoverage(root, { scope: 'src' }),
  /mock spawn error/u,
)
delete process.env.VOWEN_MOCK_SPAWN_ERROR

process.env.VOWEN_MERGE_EXIT = '1'
await assert.rejects(
  () => runFocusedCoverage(root, { scope: 'scripts' }),
  /Coverage merge failed: scripts/u,
)
process.env.VOWEN_MERGE_EXIT = '0'

assert.deepEqual(await runFocusedCoverage(root, { scope: 'src' }), {
  scope: 'src',
  execution: 'complete',
})

// 2. Baseline verification errors
setupWorkspace('src', { nativeExitCode: 1 })
await assert.rejects(
  () => runFocusedCoverage(root, { scope: 'src', glob: '*a*' }),
  /The last native coverage baseline did not pass/u,
)

setupWorkspace('src', { platform: 'wrong-platform' })
await assert.rejects(
  () => runFocusedCoverage(root, { scope: 'src', glob: '*a*' }),
  /The combined coverage report does not match the last native baseline/u,
)

setupWorkspace('src', { baselineCov: {} })
await assert.rejects(
  () => runFocusedCoverage(root, { scope: 'src', glob: '*a*' }),
  /The combined report source inventory differs from the current coverage baseline/u,
)

// 3. Focused run errors
setupWorkspace('src')
writeFileSync(path.join(root, 'mock-behavior.json'), JSON.stringify({ focusedTestExit: 1 }))
await assert.rejects(
  () => runFocusedCoverage(root, { scope: 'src', glob: '*a*' }),
  /Focused native coverage tests failed/u,
)

writeFileSync(path.join(root, 'mock-behavior.json'), JSON.stringify({ focusedTap: '1..0\\n' }))
await assert.rejects(
  () => runFocusedCoverage(root, { scope: 'src', glob: '*a*' }),
  /Focused coverage receipt contains no passing tests/u,
)

const savedVitest = process.env.VOWEN_VITEST_DIR
delete process.env.VOWEN_VITEST_DIR
const { srcFile } = setupWorkspace('src')
writeFileSync(
  path.join(root, 'mock-behavior.json'),
  JSON.stringify({ focusedCoverage: { [srcFile]: makeCov(srcFile, [1, 0]) } }),
)
await assert.rejects(
  () => runFocusedCoverage(root, { scope: 'src', glob: '*a*' }),
  /Set VOWEN_VITEST_DIR to the existing Vitest installation/u,
)
process.env.VOWEN_VITEST_DIR = savedVitest

// 4. Focused run below target (no authoritative verification)
const below = await runFocusedCoverage(root, { scope: 'src', glob: '*a*' })
assert.equal(below.execution, 'executed')
assert.equal(below.verificationRequired, false)
assert.equal(below.projectedLinePercent, 50)

// 5. Focused run at/above 99% with dotvowen scope triggers authoritative verification
const { srcFile: dvSrc } = setupWorkspace('dotvowen', { totalPct: 100 })
writeFileSync(
  path.join(root, 'mock-behavior.json'),
  JSON.stringify({
    focusedCoverage: { [dvSrc]: makeCov(dvSrc, [1, 1]) },
    afterAuthoritative: {
      'docs/audit/combined-dotvowen-scripts-execution-coverage/scope.json': {
        runs: [{ suite: 'native' }],
        execution: { platform: process.platform, arch: process.arch, node: process.version },
        total: { lines: { pct: 100 } },
      },
    },
  }),
)
const verified = await runFocusedCoverage(root, { scope: 'dotvowen', glob: '*a*' })
assert.equal(verified.verificationRequired, true)
assert.equal(verified.verifiedLinePercent, 100)
assert.equal(verified.verified, true)
const persistedEstimate = JSON.parse(
  readFileSync(
    path.join(root, '.cache/vowen/coverage/focused-native/dotvowen', verified.inputKey, 'estimate.json'),
    'utf8',
  ),
)
assert.equal(persistedEstimate.verified, true)
`,
  )

  const vitestDir =
    process.env.VOWEN_VITEST_DIR || path.resolve('node_modules/vitest')
  const runnerResult = spawnSync(
    process.execPath,
    ['--import', preloadPath, runnerPath],
    {
      encoding: 'utf8',
      env: { ...process.env, VOWEN_VITEST_DIR: vitestDir },
    },
  )
  assert.equal(
    runnerResult.status,
    0,
    runnerResult.stdout + runnerResult.stderr,
  )

  const cliSuccess = spawnSync(
    process.execPath,
    ['--import', preloadPath, focusedScriptPath, '--scope', 'src'],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        VOWEN_VITEST_DIR: vitestDir,
        VOWEN_MOCK_CLI_MERGE: '1',
      },
    },
  )
  assert.equal(cliSuccess.status, 0, cliSuccess.stderr)

  const cliError = spawnSync(
    process.execPath,
    ['--import', preloadPath, focusedScriptPath, '--unknown'],
    { encoding: 'utf8' },
  )
  assert.equal(cliError.status, 1)
  assert.match(cliError.stderr, /Unknown focused coverage option: --unknown/u)

  const cliNonError = spawnSync(
    process.execPath,
    ['--import', preloadPath, focusedScriptPath, '--scope', 'src'],
    {
      encoding: 'utf8',
      env: { ...process.env, VOWEN_THROW_NON_ERROR: '1' },
    },
  )
  assert.equal(cliNonError.status, 1)
  assert.match(cliNonError.stderr, /non-error native failure/u)
})
