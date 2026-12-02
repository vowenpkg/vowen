import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const TARGET_SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/coverage-badge-is-current.mts',
    import.meta.url,
  ),
)
const TARGET_SCRIPT_URL = pathToFileURL(TARGET_SCRIPT_PATH).href
const DEFAULT_REPO_ROOT = fileURLToPath(new URL('../../../..', import.meta.url))

interface LogEntry {
  level: 'error' | 'fail' | 'info' | 'log' | 'success' | 'warn'
  message: string
}

interface DebugEntry {
  args: unknown[]
  namespace: string
}

interface MockState {
  debugs: DebugEntry[]
  logs: LogEntry[]
  repoRoot: string
  syncRepoRoot?: (next: string) => void
}

const MOCK_KEY = Symbol.for('vowen.test.coverageBadgeIsCurrentMocks')
const mockState: MockState = {
  debugs: [],
  logs: [],
  repoRoot: DEFAULT_REPO_ROOT,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:coverage-badge-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.coverageBadgeIsCurrentMocks')
          export let REPO_ROOT = globalThis[key].repoRoot
          export const COVERAGE_SUMMARY_PATH = REPO_ROOT + '/.cache/vowen/coverage/coverage-summary.json'
          globalThis[key].syncRepoRoot = next => {
            REPO_ROOT = next
          }
        `,
      }
    }
    if (url === 'mock:coverage-badge-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.coverageBadgeIsCurrentMocks')
          const emit = (level, message) => {
            globalThis[key].logs.push({ level, message })
          }
          export function getScriptLogger() {
            return {
              info: m => emit('info', m),
              log: m => emit('log', m),
              warn: m => emit('warn', m),
              error: m => emit('error', m),
              fail: m => emit('fail', m),
              success: m => emit('success', m),
            }
          }
        `,
      }
    }
    if (url === 'mock:coverage-badge-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.coverageBadgeIsCurrentMocks')
          export function debugNs(namespace, ...args) {
            globalThis[key].debugs.push({ namespace, args })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_SCRIPT_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:coverage-badge-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:coverage-badge-script-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:coverage-badge-debug' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const mod =
  await import('../../../../.vowen/scripts/check/coverage-badge-is-current.mts')

const { checkCoverageBadgeIsCurrent, main } = mod

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

const CURRENT_IMG_README =
  '<img src="https://raw.githubusercontent.com/example/repo/main/assets/coverage.svg" height="20" alt="Coverage" />\n'

function makeTempRepo(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'coverage-badge-check-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeRepoFile(repoRoot: string, rel: string, content: string): void {
  const abs = path.join(repoRoot, rel)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
}

function writeCoveragePct(repoRoot: string, pct: number): void {
  writeRepoFile(
    repoRoot,
    'docs/audit/combined-src-execution-coverage/coverage-summary.json',
    JSON.stringify({ total: { lines: { pct } } }),
  )
}

function resetCapture(): void {
  mockState.logs.length = 0
  mockState.debugs.length = 0
}

test('checkCoverageBadgeIsCurrent fails open when README is missing or has no badge', t => {
  const repoRoot = makeTempRepo(t)
  resetCapture()
  assert.equal(checkCoverageBadgeIsCurrent({ repoRoot }), 0)

  writeRepoFile(repoRoot, 'README.md', '# Sample Project\n')
  assert.equal(checkCoverageBadgeIsCurrent({ repoRoot }), 0)
  assert.deepEqual(mockState.logs, [])
})

test('checkCoverageBadgeIsCurrent rejects unrecognized coverage badge markup', t => {
  const repoRoot = makeTempRepo(t)
  resetCapture()
  writeRepoFile(
    repoRoot,
    'README.md',
    '<img alt="Coverage" src="https://example.com/badge.svg" />\n',
  )

  assert.equal(checkCoverageBadgeIsCurrent({ repoRoot }), 1)
  assert.equal(mockState.logs.length, 2)
  assert.equal(mockState.logs[0]?.level, 'fail')
  assert.match(mockState.logs[0]!.message, /unrecognized form/u)
  assert.equal(mockState.logs[1]?.level, 'error')
})

test('checkCoverageBadgeIsCurrent handles retired shields and legacy-asset forms', t => {
  const repoRoot = makeTempRepo(t)
  resetCapture()
  writeRepoFile(
    repoRoot,
    'README.md',
    '![Coverage](https://img.shields.io/badge/coverage-95%25-brightgreen)\n',
  )

  // Fail-open when no coverage summary exists yet.
  assert.equal(checkCoverageBadgeIsCurrent({ repoRoot }), 0)

  writeCoveragePct(repoRoot, 95)
  assert.equal(checkCoverageBadgeIsCurrent({ repoRoot }), 1)
  assert.match(mockState.logs[0]!.message, /retired coverage-badge form/u)

  resetCapture()
  writeRepoFile(
    repoRoot,
    'README.md',
    '<img src="assets/repo/coverage.svg" height="20" alt="Coverage" />\n',
  )
  assert.equal(checkCoverageBadgeIsCurrent({ repoRoot }), 1)
  assert.match(mockState.logs[0]!.message, /retired coverage-badge form/u)
})

test('checkCoverageBadgeIsCurrent handles missing, invalid, placeholder, and missing-summary SVGs', t => {
  const repoRoot = makeTempRepo(t)
  resetCapture()
  writeRepoFile(repoRoot, 'README.md', CURRENT_IMG_README)

  // Missing SVG file.
  assert.equal(checkCoverageBadgeIsCurrent({ repoRoot }), 1)
  assert.match(mockState.logs[0]!.message, /file does not exist/u)

  // Non-badge SVG file.
  resetCapture()
  writeRepoFile(repoRoot, 'assets/coverage.svg', '<svg></svg>\n')
  assert.equal(checkCoverageBadgeIsCurrent({ repoRoot }), 1)
  assert.match(mockState.logs[0]!.message, /not a generated coverage badge/u)

  // Placeholder "n/a" SVG fails open even if coverage exists.
  resetCapture()
  writeRepoFile(
    repoRoot,
    'assets/coverage.svg',
    '<svg aria-label="Coverage: n/a"></svg>\n',
  )
  writeCoveragePct(repoRoot, 92)
  assert.equal(checkCoverageBadgeIsCurrent({ repoRoot }), 0)

  // Measured SVG without coverage summary fails open.
  const repoNoSummary = makeTempRepo(t)
  writeRepoFile(
    repoNoSummary,
    'README.md',
    '![Coverage](assets/coverage.svg)\n',
  )
  writeRepoFile(
    repoNoSummary,
    'assets/coverage.svg',
    '<svg aria-label="Coverage: 92%"></svg>\n',
  )
  assert.equal(checkCoverageBadgeIsCurrent({ repoRoot: repoNoSummary }), 0)
})

test('checkCoverageBadgeIsCurrent detects stale percentage and passes when current', t => {
  const repoRoot = makeTempRepo(t)
  resetCapture()
  writeRepoFile(
    repoRoot,
    'README.md',
    '<img src="assets/coverage.svg" height="20" alt="Coverage" />\n',
  )
  writeRepoFile(
    repoRoot,
    'assets/coverage.svg',
    '<svg aria-label="Coverage: 80%"></svg>\n',
  )
  writeCoveragePct(repoRoot, 95.4)

  assert.equal(checkCoverageBadgeIsCurrent({ repoRoot }), 1)
  assert.match(mockState.logs[0]!.message, /shows 80% but coverage is 95%/u)

  resetCapture()
  writeRepoFile(
    repoRoot,
    'assets/coverage.svg',
    '<svg aria-label="Coverage: 95%"></svg>\n',
  )

  assert.equal(checkCoverageBadgeIsCurrent({ repoRoot }), 0)
  assert.equal(mockState.debugs.length, 1)
  assert.equal(mockState.debugs[0]?.namespace, 'vowen:check')
  assert.match(
    String(mockState.debugs[0]?.args[0]),
    /coverage badge matches coverage \(95%\)/u,
  )

  resetCapture()
  assert.equal(checkCoverageBadgeIsCurrent({ quiet: true, repoRoot }), 0)
  assert.equal(mockState.debugs.length, 0)
})

test('main sets process.exitCode using REPO_ROOT and respects --quiet', t => {
  const repoRoot = makeTempRepo(t)
  writeRepoFile(repoRoot, 'README.md', CURRENT_IMG_README)
  writeRepoFile(
    repoRoot,
    'assets/coverage.svg',
    '<svg aria-label="Coverage: 90%"></svg>\n',
  )
  writeCoveragePct(repoRoot, 90.2)

  const prevRoot = mockState.repoRoot
  const prevArgv = process.argv
  const prevExitCode = process.exitCode

  mockState.repoRoot = repoRoot
  mockState.syncRepoRoot?.(repoRoot)
  resetCapture()
  process.argv = ['node', TARGET_SCRIPT_PATH]
  process.exitCode = undefined

  t.after(() => {
    mockState.repoRoot = prevRoot
    mockState.syncRepoRoot?.(prevRoot)
    process.argv = prevArgv
    process.exitCode = prevExitCode
  })

  main()
  assert.equal(process.exitCode, 0)
  assert.equal(mockState.debugs.length, 1)

  resetCapture()
  process.argv = ['node', TARGET_SCRIPT_PATH, '--quiet']
  main()
  assert.equal(process.exitCode, 0)
  assert.equal(mockState.debugs.length, 0)
})

test('CLI entrypoint executes main via runMain in an isolated subprocess', t => {
  const dir = makeTempRepo(t)
  const repoRoot = path.join(dir, 'repo')
  writeRepoFile(repoRoot, 'README.md', '# Empty repo\n')

  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `
      import { registerHooks } from 'node:module'
      const targetUrl = ${JSON.stringify(TARGET_SCRIPT_URL)}
      registerHooks({
        load(url, context, nextLoad) {
          if (url === 'mock:cli-paths') {
            return {
              format: 'module',
              shortCircuit: true,
              source: ${JSON.stringify(`export const REPO_ROOT = ${JSON.stringify(repoRoot)}\nexport const COVERAGE_SUMMARY_PATH = ${JSON.stringify(path.join(repoRoot, '.cache/vowen/coverage/coverage-summary.json'))}\n`)},
            }
          }
          return nextLoad(url, context)
        },
        resolve(specifier, context, nextResolve) {
          if (context.parentURL === targetUrl && specifier === '../paths.mts') {
            return { shortCircuit: true, url: 'mock:cli-paths' }
          }
          return nextResolve(specifier, context)
        },
      })
    `,
    'utf8',
  )

  const result = spawnSync(
    process.execPath,
    [
      '--import',
      pathToFileURL(preloadPath).href,
      TARGET_SCRIPT_PATH,
      '--quiet',
    ],
    { encoding: 'utf8' },
  )

  assert.equal(result.status, 0, result.stderr)
})
