import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type {
  CoverageFileEntry,
  CoverageReport,
} from '../../../../.vowen/scripts/check/added-statements-are-covered.mts'
import type { VowenConfigLocation } from '../../../../.vowen/scripts/paths.mts'
import type { ChildResult } from '../../../../.vowen/scripts/process/child-process.mts'

type SpawnHandler = (
  command: string,
  args: readonly string[],
  options: unknown,
) => Promise<Partial<ChildResult>>

interface AddedStatementsMockState {
  findVowenConfig?: (() => VowenConfigLocation | undefined) | undefined
  setCoverageFinalPath?: ((value: string | undefined) => void) | undefined
  setRepoRoot?: ((value: string | undefined) => void) | undefined
  spawn?: SpawnHandler | undefined
}

const MOCK_KEY = Symbol.for('vowen.added-statements-are-covered.test.mocks')
const mockState: AddedStatementsMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/added-statements-are-covered.mts'),
).href
const CHILD_PROCESS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/child-process.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const MOCK_QUERY = '?added-statements-mock=1'

const CHILD_PROCESS_WRAPPER_SOURCE = `
const state = globalThis[Symbol.for('vowen.added-statements-are-covered.test.mocks')]
export function spawn(command, args = [], options = {}) {
  const promise = state.spawn
    ? state.spawn(command, args, options)
    : Promise.resolve({ code: 1, signal: null, stdout: '', stderr: '' })
  return promise
}
`

const PATHS_WRAPPER_SOURCE = `
import * as realPaths from ${JSON.stringify(PATHS_URL)}
const state = globalThis[Symbol.for('vowen.added-statements-are-covered.test.mocks')]
export let REPO_ROOT = realPaths.REPO_ROOT
export let COVERAGE_FINAL_PATH = realPaths.COVERAGE_FINAL_PATH
export function findVowenConfig(repoRoot = REPO_ROOT) {
  if (state.findVowenConfig) {
    return state.findVowenConfig()
  }
  return realPaths.findVowenConfig(repoRoot)
}
state.setRepoRoot = value => {
  REPO_ROOT = value ?? realPaths.REPO_ROOT
}
state.setCoverageFinalPath = value => {
  COVERAGE_FINAL_PATH = value ?? realPaths.COVERAGE_FINAL_PATH
}
`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === CHILD_PROCESS_URL || resolved.url === PATHS_URL) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${CHILD_PROCESS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: CHILD_PROCESS_WRAPPER_SOURCE,
      }
    }
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: PATHS_WRAPPER_SOURCE,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  DEFAULT_BRANCH_FALLBACKS,
  collectEntrypointExemptions,
  entrypointGuardRange,
  findUncoveredAddedStatements,
  globToRegExp,
  isInstrumentedPath,
  main,
  matchesAnyGlob,
  parseAddedRanges,
  readInstrumentedGlobs,
  readRangeFlag,
  relativizeReport,
  resolveDefaultRemoteRef,
  splitDiffLines,
} =
  await import('../../../../.vowen/scripts/check/added-statements-are-covered.mts')

describe('added-statements-are-covered', () => {
  const originalArgv = [...process.argv]
  const originalExitCode = process.exitCode
  const originalDebug = process.env['SOCKET_DEBUG']

  afterEach(() => {
    mockState.spawn = undefined
    mockState.findVowenConfig = undefined
    mockState.setRepoRoot?.(undefined)
    mockState.setCoverageFinalPath?.(undefined)
    process.argv = [...originalArgv]
    process.exitCode = originalExitCode
    if (originalDebug === undefined) {
      delete process.env['SOCKET_DEBUG']
    } else {
      process.env['SOCKET_DEBUG'] = originalDebug
    }
  })

  function createTempRepo(t: { after: (fn: () => void) => void }): string {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-added-cov-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))
    return dir
  }

  it('splits diff lines and compiles path globs including brackets and double stars', () => {
    assert.deepEqual(splitDiffLines('a\r\nb\nc'), ['a', 'b', 'c'])
    assert.deepEqual(DEFAULT_BRANCH_FALLBACKS, ['main', 'master'])

    const nested = globToRegExp('src/**/foo?.ts')
    assert.ok(nested.test('src/foo1.ts'))
    assert.ok(nested.test('src/a/b/fooX.ts'))
    assert.ok(!nested.test('src/foo12.ts'))

    const tailWildcard = globToRegExp('src/**')
    assert.ok(tailWildcard.test('src/a/b/c.mts'))

    const charClass = globToRegExp('file-[ab].[cm]ts')
    assert.ok(charClass.test('file-a.mts'))
    assert.ok(!charClass.test('file-c.mts'))

    const unclosedBracket = globToRegExp('weird[1.mts')
    assert.ok(unclosedBracket.test('weird[1.mts'))

    assert.equal(matchesAnyGlob('src\\sub\\file.mts', ['src/**/*.mts']), true)
    assert.equal(matchesAnyGlob('src/file.mts', []), false)

    const globs = { exclude: ['**/*.test.mts'], include: ['src/**/*.mts'] }
    assert.equal(isInstrumentedPath('src/app.mts', globs), true)
    assert.equal(isInstrumentedPath('src/app.test.mts', globs), false)
    assert.equal(isInstrumentedPath('other/app.mts', globs), false)
  })

  it('reads instrumented globs from valid and malformed vowen.json payloads', () => {
    assert.deepEqual(readInstrumentedGlobs('{invalid'), {
      exclude: [],
      include: [],
    })
    assert.deepEqual(readInstrumentedGlobs('null'), {
      exclude: [],
      include: [],
    })
    assert.deepEqual(readInstrumentedGlobs('{"coverage":null}'), {
      exclude: [],
      include: [],
    })
    assert.deepEqual(
      readInstrumentedGlobs(
        JSON.stringify({
          coverage: {
            exclude: 'not-object',
            include: 'not-array',
          },
        }),
      ),
      { exclude: [], include: [] },
    )
    assert.deepEqual(
      readInstrumentedGlobs(
        JSON.stringify({
          coverage: {
            exclude: { add: ['**/*.test.mts', '', 42] },
            include: ['src/**/*.mts', '', null],
          },
        }),
      ),
      { exclude: ['**/*.test.mts'], include: ['src/**/*.mts'] },
    )
  })

  it('parses added line ranges from unified=0 git diffs', () => {
    const diff = [
      '@@ -1 +1 @@',
      '--- a/deleted.mts',
      '+++ /dev/null',
      '@@ -1,3 +0,0 @@',
      '--- a/src/foo.mts',
      '+++ b/src/foo.mts',
      '@@ malformed @@',
      '@@ -0,0 +5 @@',
      '+const x = 1',
      '@@ -10,2 +20,0 @@',
      '@@ -12,1 +30,3 @@',
      '+a',
      '+b',
      '+c',
      '+++ bar\\baz.mts',
      '@@ -1,1 +4,2 @@',
      '+y',
    ].join('\n')

    const parsed = parseAddedRanges(diff)
    assert.deepEqual(parsed.get('src/foo.mts'), [
      { end: 5, start: 5 },
      { end: 32, start: 30 },
    ])
    assert.deepEqual(parsed.get('bar/baz.mts'), [{ end: 5, start: 4 }])
    assert.equal(parsed.has('/dev/null'), false)
  })

  it('finds structural entrypoint guard line ranges', () => {
    assert.equal(entrypointGuardRange('export const a = 1\n'), undefined)
    assert.equal(
      entrypointGuardRange('if (isMainModule(import.meta.url))'),
      undefined,
    )
    assert.equal(
      entrypointGuardRange('if (isMainModule(import.meta.url)) {\n  run()'),
      undefined,
    )

    const guarded = [
      'export function helper() {}',
      'if (isMainModule(import.meta.url)) {',
      '  if (true) {',
      '    runMain()',
      '  }',
      '}',
    ].join('\n')
    assert.deepEqual(entrypointGuardRange(guarded), { end: 6, start: 2 })
  })

  it('finds and sorts uncovered added statements while skipping exempt ranges', () => {
    const addedByFile = new Map([
      ['missing.mts', [{ end: 10, start: 1 }]],
      ['incomplete.mts', [{ end: 10, start: 1 }]],
      [
        'z.mts',
        [
          { end: 6, start: 2 },
          { end: 20, start: 15 },
        ],
      ],
      ['a.mts', [{ end: 12, start: 5 }]],
    ])

    const reportByFile = new Map<string, CoverageFileEntry>([
      ['incomplete.mts', { path: 'incomplete.mts' }],
      [
        'z.mts',
        {
          s: { '0': 1, '1': 0, '2': 0, '3': 0, '4': 0 },
          statementMap: {
            '0': { start: { column: 0, line: 2 } },
            '1': { start: { line: 4 } },
            '2': { start: { column: 2, line: 10 } },
            '3': { start: { column: 2, line: 16 } },
            '4': undefined as unknown as { start: { line: number } },
          },
        },
      ],
      [
        'a.mts',
        {
          s: { '0': 0, '1': 0 },
          statementMap: {
            '0': { start: { column: 4, line: 8 } },
            '1': { start: { column: 1, line: 6 } },
          },
        },
      ],
    ])

    const exemptByFile = new Map([['z.mts', [{ end: 18, start: 15 }]]])

    assert.deepEqual(
      findUncoveredAddedStatements(addedByFile, reportByFile, exemptByFile),
      [
        { column: 1, file: 'a.mts', line: 6 },
        { column: 4, file: 'a.mts', line: 8 },
        { column: 0, file: 'z.mts', line: 4 },
      ],
    )
    assert.equal(
      findUncoveredAddedStatements(
        new Map([['z.mts', [{ end: 4, start: 4 }]]]),
        reportByFile,
      ).length,
      1,
    )
  })

  it('resolves default remote refs across symbolic-ref, fallbacks, and failures', async () => {
    mockState.spawn = async (_cmd, args) => {
      if (args[0] === 'symbolic-ref') {
        return { code: 0, stdout: 'refs/remotes/origin/develop\n' }
      }
      if (args[0] === 'rev-parse' && args[3] === 'origin/develop') {
        return { code: 0, stdout: 'abc123\n' }
      }
      return { code: 1, stdout: '' }
    }
    assert.equal(await resolveDefaultRemoteRef(), 'origin/develop')

    mockState.spawn = async (_cmd, args) => {
      if (args[0] === 'symbolic-ref') {
        return { code: 0, stdout: undefined }
      }
      if (args[0] === 'rev-parse' && args[3] === 'origin/master') {
        return { code: 0, stdout: 'def456\n' }
      }
      return { code: 1, stdout: '' }
    }
    assert.equal(await resolveDefaultRemoteRef(), 'origin/master')

    mockState.spawn = async () => {
      throw new Error('git unavailable')
    }
    assert.equal(await resolveDefaultRemoteRef(), undefined)
  })

  it('reads --range flag and relativizes coverage reports and entrypoint exemptions', t => {
    assert.equal(readRangeFlag(['node', 'script.mts']), undefined)
    assert.equal(readRangeFlag(['node', 'script.mts', '--range']), undefined)
    assert.equal(
      readRangeFlag(['node', 'script.mts', '--range', '--staged']),
      undefined,
    )
    assert.equal(
      readRangeFlag(['node', 'script.mts', '--range', 'main..HEAD']),
      'main..HEAD',
    )

    const root = createTempRepo(t)
    const srcDir = path.join(root, 'src')
    mkdirSync(srcDir, { recursive: true })
    writeFileSync(
      path.join(srcDir, 'entry.mts'),
      'export const a = 1\nif (isMainModule(import.meta.url)) {\n  run()\n}\n',
    )
    writeFileSync(path.join(srcDir, 'plain.mts'), 'export const b = 2\n')

    const report: CoverageReport = {
      [path.join(root, 'src', 'entry.mts')]: {
        s: { '0': 1 },
        statementMap: {},
      },
      'src/plain.mts': { s: { '0': 0 }, statementMap: {} },
      [path.join(root, 'src', 'skip.test.mts')]: {
        path: path.join(root, 'src', 'skip.test.mts'),
      },
      [path.join(root, '..', 'outside.mts')]: { s: {} },
      empty: undefined as unknown as CoverageFileEntry,
    }
    const relativized = relativizeReport(
      report,
      { exclude: ['**/*.test.mts'], include: ['src/**/*.mts'] },
      root,
    )
    assert.deepEqual(
      [...relativized.keys()],
      ['src/entry.mts', 'src/plain.mts'],
    )

    const exemptions = collectEntrypointExemptions(
      ['src/entry.mts', 'src/plain.mts', 'src/absent.mts'],
      root,
    )
    assert.deepEqual(
      [...exemptions.entries()],
      [['src/entry.mts', [{ end: 4, start: 2 }]]],
    )
  })

  it('skips cleanly when default remote ref, git diff, coverage report, vowen config, or globs are unavailable', async t => {
    const root = createTempRepo(t)
    mockState.setRepoRoot?.(root)

    const infoChunks: string[] = []
    t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
      infoChunks.push(String(chunk))
      return true
    })

    // 1. No default remote ref
    process.argv = ['node', 'added-statements-are-covered.mts']
    mockState.spawn = async () => ({ code: 1, stdout: '' })
    await main()
    assert.match(infoChunks.at(-1)!, /SKIPPED: no default-branch remote ref/)

    // 2. Git diff fails for --staged
    process.argv = ['node', 'added-statements-are-covered.mts', '--staged']
    mockState.spawn = async () => ({ code: 128, stdout: '' })
    await main()
    assert.match(
      infoChunks.at(-1)!,
      /SKIPPED: git could not resolve the diff range the staged index/,
    )

    // 3. Diff adds no lines (with --range)
    process.argv = [
      'node',
      'added-statements-are-covered.mts',
      '--range',
      'a..b',
    ]
    process.env['SOCKET_DEBUG'] = 'vowen:check'
    const debugLogs: unknown[][] = []
    t.mock.method(console, 'info', (...args: unknown[]) => {
      debugLogs.push(args)
    })
    mockState.spawn = async () => ({ code: 0, stdout: '' })
    await main()
    assert.match(String(debugLogs.at(-1)?.[0]), /a\.\.b adds no lines\./)

    // 4. Missing coverage report using default COVERAGE_FINAL_PATH
    const missingCoverage = path.join(root, 'missing-coverage.json')
    mockState.setCoverageFinalPath?.(missingCoverage)
    mockState.spawn = async () => ({
      code: 0,
      stdout: '+++ b/src/app.mts\n@@ -0,0 +2,1 @@\n+const a = 1\n',
    })
    await main()
    assert.match(infoChunks.at(-1)!, /SKIPPED: no coverage report at/)

    // 5. Missing vowen.json
    const coveragePath = path.join(root, 'coverage-final.json')
    writeFileSync(coveragePath, '{}')
    mockState.findVowenConfig = () => undefined
    await main({ coverageFinalPath: coveragePath })
    assert.match(infoChunks.at(-1)!, /SKIPPED: no vowen\.json/)

    // 6. Empty coverage.include
    const configPath = path.join(root, 'vowen.json')
    writeFileSync(configPath, JSON.stringify({ coverage: { include: [] } }))
    mockState.findVowenConfig = () => ({ path: configPath })
    await main({ coverageFinalPath: coveragePath })
    assert.match(infoChunks.at(-1)!, /SKIPPED: coverage\.include is empty/)

    // 7. Unreadable JSON coverage report
    writeFileSync(
      configPath,
      JSON.stringify({ coverage: { include: ['src/**/*.mts'] } }),
    )
    writeFileSync(coveragePath, '{broken')
    await main({ coverageFinalPath: coveragePath })
    assert.match(
      infoChunks.at(-1)!,
      /SKIPPED: the coverage report is not readable JSON/,
    )
  })

  it('passes when added statements are covered or exempt, and fails with singular/plural diagnostics when uncovered', async t => {
    const root = createTempRepo(t)
    const srcDir = path.join(root, 'src')
    mkdirSync(srcDir, { recursive: true })
    const appFile = path.join(srcDir, 'app.mts')
    writeFileSync(
      appFile,
      [
        'export const covered = 1',
        'export const uncoveredOne = 2',
        'export const uncoveredTwo = 3',
        'if (isMainModule(import.meta.url)) {',
        '  runMain()',
        '}',
      ].join('\n'),
    )

    const configPath = path.join(root, 'vowen.json')
    writeFileSync(
      configPath,
      JSON.stringify({
        coverage: { exclude: { add: [] }, include: ['src/**/*.mts'] },
      }),
    )
    const coveragePath = path.join(root, 'coverage-final.json')
    writeFileSync(
      coveragePath,
      JSON.stringify({
        [appFile]: {
          path: appFile,
          s: { '0': 1, '1': 0, '2': 0, '3': 0 },
          statementMap: {
            '0': { start: { column: 0, line: 1 } },
            '1': { start: { column: 0, line: 2 } },
            '2': { start: { column: 0, line: 3 } },
            '3': { start: { column: 2, line: 5 } },
          },
        },
      }),
    )

    mockState.setRepoRoot?.(root)
    mockState.findVowenConfig = () => ({ path: configPath })

    const stderrChunks: string[] = []
    t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
      stderrChunks.push(String(chunk))
      return true
    })
    process.env['SOCKET_DEBUG'] = 'vowen:check'
    const debugLogs: unknown[][] = []
    t.mock.method(console, 'info', (...args: unknown[]) => {
      debugLogs.push(args)
    })

    // 1. Default remote ref resolves -> covered + exempt lines pass
    process.argv = ['node', 'added-statements-are-covered.mts']
    mockState.spawn = async (_cmd, args) => {
      if (args[0] === 'symbolic-ref') {
        return { code: 0, stdout: 'refs/remotes/origin/main\n' }
      }
      if (args[0] === 'rev-parse') {
        return { code: 0, stdout: 'abc\n' }
      }
      return {
        code: 0,
        stdout: [
          '+++ b/src/app.mts',
          '@@ -0,0 +1,1 @@',
          '+export const covered = 1',
          '@@ -3,0 +5,1 @@',
          '+  runMain()',
        ].join('\n'),
      }
    }
    process.exitCode = 0
    await main({ coverageFinalPath: coveragePath })
    assert.equal(process.exitCode, 0)
    assert.match(
      String(debugLogs.at(-1)?.[0]),
      /every instrumented statement origin\/main\.\.HEAD adds is covered\./,
    )

    // 2. Single uncovered statement -> singular message + exitCode 1
    stderrChunks.length = 0
    mockState.spawn = async (_cmd, args) => {
      if (args[0] === 'symbolic-ref') {
        return { code: 0, stdout: 'refs/remotes/origin/main\n' }
      }
      if (args[0] === 'rev-parse') {
        return { code: 0, stdout: 'abc\n' }
      }
      return {
        code: 0,
        stdout:
          '+++ b/src/app.mts\n@@ -1,0 +2,1 @@\n+export const uncoveredOne = 2\n',
      }
    }
    process.exitCode = 0
    await main({ coverageFinalPath: coveragePath })
    assert.equal(process.exitCode, 1)
    assert.match(stderrChunks.join(''), /1 added statement is uncovered\./)
    assert.match(stderrChunks.join(''), /src\/app\.mts:2/)

    // 3. Multiple uncovered statements -> plural message + exitCode 1
    stderrChunks.length = 0
    mockState.spawn = async (_cmd, args) => {
      if (args[0] === 'symbolic-ref') {
        return { code: 0, stdout: 'refs/remotes/origin/main\n' }
      }
      if (args[0] === 'rev-parse') {
        return { code: 0, stdout: 'abc\n' }
      }
      return {
        code: 0,
        stdout: [
          '+++ b/src/app.mts',
          '@@ -1,0 +2,2 @@',
          '+export const uncoveredOne = 2',
          '+export const uncoveredTwo = 3',
        ].join('\n'),
      }
    }
    process.exitCode = 0
    await main({ coverageFinalPath: coveragePath })
    assert.equal(process.exitCode, 1)
    assert.match(stderrChunks.join(''), /2 added statements are uncovered\./)
    assert.match(stderrChunks.join(''), /src\/app\.mts:2/)
    assert.match(stderrChunks.join(''), /src\/app\.mts:3/)
  })

  it('executes the CLI entrypoint under isMainModule with mocked git and paths', t => {
    const root = createTempRepo(t)
    const preloadPath = path.join(root, 'preload.mjs')
    const targetPath = path.join(
      SCRIPTS_DIR,
      'check/added-statements-are-covered.mts',
    )
    const coveragePath = path.join(root, 'coverage-final.json')
    writeFileSync(
      preloadPath,
      [
        `import { registerHooks } from 'node:module'`,
        `const targetUrl = ${JSON.stringify(TARGET_URL)}`,
        `const childUrl = ${JSON.stringify(CHILD_PROCESS_URL)}`,
        `const pathsUrl = ${JSON.stringify(PATHS_URL)}`,
        `const childWrapper = "export async function spawn() { return { code: 0, signal: null, stdout: '', stderr: '' } }"`,
        `const pathsWrapper = "export const REPO_ROOT = " + ${JSON.stringify(JSON.stringify(root))} + "; export const COVERAGE_FINAL_PATH = " + ${JSON.stringify(JSON.stringify(coveragePath))} + "; export function findVowenConfig() { return undefined }"`,
        `registerHooks({`,
        `  resolve(specifier, context, nextResolve) {`,
        `    if (context.parentURL === targetUrl) {`,
        `      const resolved = nextResolve(specifier, context)`,
        `      if (resolved.url === childUrl || resolved.url === pathsUrl) return { ...resolved, url: resolved.url + '?cli-mock=1' }`,
        `      return resolved`,
        `    }`,
        `    return nextResolve(specifier, context)`,
        `  },`,
        `  load(url, context, nextLoad) {`,
        `    if (url === childUrl + '?cli-mock=1') return { format: 'module', shortCircuit: true, source: childWrapper }`,
        `    if (url === pathsUrl + '?cli-mock=1') return { format: 'module', shortCircuit: true, source: pathsWrapper }`,
        `    return nextLoad(url, context)`,
        `  },`,
        `})`,
      ].join('\n'),
    )

    const res = spawnSync(
      process.execPath,
      ['--import', preloadPath, targetPath, '--range', 'a..b'],
      { encoding: 'utf8' },
    )
    assert.equal(res.status, 0, res.stderr)
  })
})
