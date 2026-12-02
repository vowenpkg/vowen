import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface ReportPathsMockState {
  debugCalls: Array<{ namespace: string; args: unknown[] }>
  failMessages: string[]
  logMessages: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<number>
    meta: { describe: string; help: string; json: string }
  }>
  trackedFiles?: string[] | undefined
}

const MOCK_KEY = Symbol.for('vowen.report-paths-are-helper-built.test.mocks')
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/report-paths-are-helper-built.mts'),
).href
const TRACKED_GLOBS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'fs/tracked-globs.mts'),
).href
const SHARED_UTILS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/_shared/utils.mts'),
).href
const RUN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href

const initialRepo = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-report-paths-init-'),
)
const originalArgv = [...process.argv]

const mockState: ReportPathsMockState = {
  debugCalls: [],
  failMessages: [],
  logMessages: [],
  repoRoot: initialRepo,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:report-paths-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.report-paths-are-helper-built.test.mocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:report-paths-tracked-globs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as real from ${JSON.stringify(TRACKED_GLOBS_URL)}
          const state = globalThis[Symbol.for('vowen.report-paths-are-helper-built.test.mocks')]
          export async function collectTrackedFiles(patterns, config) {
            if (state.trackedFiles !== undefined) {
              return state.trackedFiles
            }
            return real.collectTrackedFiles(patterns, config)
          }
        `,
      }
    }
    if (url === 'mock:report-paths-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.report-paths-are-helper-built.test.mocks')]
          export function debugNs(namespace, ...args) {
            state.debugCalls.push({ namespace, args })
          }
        `,
      }
    }
    if (url === 'mock:report-paths-utils') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export * from ${JSON.stringify(SHARED_UTILS_URL)}
          const state = globalThis[Symbol.for('vowen.report-paths-are-helper-built.test.mocks')]
          export function getDefaultLogger() {
            return {
              error: msg => state.failMessages.push(msg),
              fail: msg => state.failMessages.push(msg),
              log: msg => state.logMessages.push(msg),
              warn: msg => state.failMessages.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:report-paths-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:report-paths-run') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export { isJsonRequested } from ${JSON.stringify(RUN_URL)}
          const state = globalThis[Symbol.for('vowen.report-paths-are-helper-built.test.mocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:report-paths-paths' }
      }
      if (specifier === '../fs/tracked-globs.mts') {
        return { shortCircuit: true, url: 'mock:report-paths-tracked-globs' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:report-paths-debug' }
      }
      if (specifier === './_shared/utils.mts') {
        return { shortCircuit: true, url: 'mock:report-paths-utils' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:report-paths-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:report-paths-run' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  findReportsDirRefs,
  formatFailure,
  isReportsDirNamer,
  main,
  REPORTS_DIR_NAMERS,
  scanRepo,
} =
  await import('../../../../.vowen/scripts/check/report-paths-are-helper-built.mts')

function writeFixtureFile(
  root: string,
  relPath: string,
  content: string,
): void {
  const fullPath = path.join(root, relPath)
  mkdirSync(path.dirname(fullPath), { recursive: true })
  writeFileSync(fullPath, content, 'utf8')
}

afterEach(() => {
  mockState.debugCalls.length = 0
  mockState.failMessages.length = 0
  mockState.logMessages.length = 0
  mockState.trackedFiles = undefined
  rmSync(path.join(initialRepo, 'src'), { recursive: true, force: true })
  process.argv = [...originalArgv]
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(initialRepo, { recursive: true, force: true })
})

describe('report-paths-are-helper-built', () => {
  it('registers the entrypoint with SCRIPT_META', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'native')
  })

  it('recognizes allowed namers and rejects non-namer paths', () => {
    for (const allowed of REPORTS_DIR_NAMERS) {
      assert.equal(isReportsDirNamer(allowed.replaceAll('/', '\\')), true)
    }
    assert.equal(isReportsDirNamer('src/report.mts'), false)
  })

  it('finds 1-based line numbers referencing VOWEN_REPORTS_DIR', () => {
    assert.deepEqual(
      findReportsDirRefs(
        'const a = 1\r\nconst b = VOWEN_REPORTS_DIR\nconst c = 2',
      ),
      [2],
    )
    assert.deepEqual(findReportsDirRefs('const ok = 1'), [])
  })

  it('scans tracked scripts while skipping never-gated, namers, tests, and unreadable files', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-report-paths-scan-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    writeFixtureFile(dir, 'tmp/ignored.mts', 'const x = VOWEN_REPORTS_DIR\n')
    writeFixtureFile(
      dir,
      '.vowen/scripts/spend/report/path.mts',
      'export const x = VOWEN_REPORTS_DIR\n',
    )
    writeFixtureFile(
      dir,
      'test/unit/example.test.mts',
      'const x = VOWEN_REPORTS_DIR\n',
    )
    writeFixtureFile(
      dir,
      'packages/pkg/test/spec.mts',
      'const x = VOWEN_REPORTS_DIR\n',
    )
    writeFixtureFile(dir, 'src/clean.mts', 'export const clean = true\n')
    writeFixtureFile(
      dir,
      'src/bad.mts',
      'const first = 1\nconst second = VOWEN_REPORTS_DIR\n',
    )

    mockState.trackedFiles = [
      'tmp/ignored.mts',
      '.vowen/scripts/spend/report/path.mts',
      'test/unit/example.test.mts',
      'packages/pkg/test/spec.mts',
      'src/missing.mts',
      'src/clean.mts',
      'src/bad.mts',
    ]

    const scan = await scanRepo(dir)
    assert.equal(scan.filesScanned, 2)
    assert.deepEqual(scan.findings, [{ file: 'src/bad.mts', line: 2 }])

    mockState.trackedFiles = []
    const emptyScan = await scanRepo(dir)
    assert.deepEqual(emptyScan, { filesScanned: 0, findings: [] })
  })

  it('formats failure messages with file locations and remediation guidance', () => {
    const formatted = formatFailure({
      filesScanned: 3,
      findings: [{ file: 'src/bad.mts', line: 12 }],
    })
    assert.match(
      formatted,
      /^1 file location\(s\) build a report path outside the shared helper\./,
    )
    assert.match(formatted, /src\/bad\.mts:12/)
    assert.match(formatted, /Wanted: a call to vowenReportPath/)
  })

  it('handles clean, failing, --quiet, and --json modes in main()', async () => {
    writeFixtureFile(initialRepo, 'src/clean.mts', 'export const ok = 1\n')
    mockState.trackedFiles = ['src/clean.mts']

    process.argv = ['node', 'script.mts']
    assert.equal(await mockState.runMainCalls[0]!.fn(), 0)
    assert.equal(mockState.debugCalls.length, 1)
    assert.equal(mockState.debugCalls[0]?.namespace, 'vowen:check')
    assert.match(
      String(mockState.debugCalls[0]?.args[0]),
      /across 1 tracked script\(s\)/,
    )

    mockState.debugCalls.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    assert.equal(await main(), 0)
    assert.equal(mockState.debugCalls.length, 0)

    process.argv = ['node', 'script.mts', '--json']
    assert.equal(await main(), 0)
    assert.deepEqual(JSON.parse(mockState.logMessages[0]!), {
      filesScanned: 1,
      findings: [],
    })

    mockState.logMessages.length = 0
    writeFixtureFile(
      initialRepo,
      'src/bad.mts',
      'const x = VOWEN_REPORTS_DIR\n',
    )
    mockState.trackedFiles = ['src/bad.mts']

    process.argv = ['node', 'script.mts']
    assert.equal(await main(), 1)
    assert.equal(mockState.failMessages.length, 1)
    assert.match(mockState.failMessages[0]!, /src\/bad\.mts:1/)

    process.argv = ['node', 'script.mts', '--json']
    assert.equal(await main(), 1)
    assert.deepEqual(JSON.parse(mockState.logMessages[0]!), {
      filesScanned: 1,
      findings: [{ file: 'src/bad.mts', line: 1 }],
    })
  })
})
