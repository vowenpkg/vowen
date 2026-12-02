import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface LogEntry {
  level: 'error' | 'fail' | 'group' | 'groupEnd' | 'info' | 'log' | 'warn'
  message?: string | undefined
}

interface DebugEntry {
  args: unknown[]
  namespace: string
}

interface MockState {
  collectTrackedFiles: (
    patterns: readonly string[],
    config: { cwd: string; expectMatches?: boolean | undefined },
  ) => Promise<string[]>
  debugs: DebugEntry[]
  logs: LogEntry[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<number> | number
    meta: { describe: string; help: string; json: string }
  }>
  syncRepoRoot?: ((next: string) => void) | undefined
}

const TARGET_SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/publish-workflows-are-staged-fail-closed.mts',
    import.meta.url,
  ),
)
const TARGET_SCRIPT_URL = pathToFileURL(TARGET_SCRIPT_PATH).href
const DEFAULT_REPO_ROOT = fileURLToPath(new URL('../../../..', import.meta.url))
const MOCK_KEY = Symbol.for(
  'vowen.test.publishWorkflowsAreStagedFailClosedMocks',
)

const mockState: MockState = {
  collectTrackedFiles: async () => [],
  debugs: [],
  logs: [],
  repoRoot: DEFAULT_REPO_ROOT,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:pwasfc-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.publishWorkflowsAreStagedFailClosedMocks')
          export let REPO_ROOT = globalThis[key].repoRoot
          globalThis[key].syncRepoRoot = next => {
            REPO_ROOT = next
          }
        `,
      }
    }
    if (url === 'mock:pwasfc-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.publishWorkflowsAreStagedFailClosedMocks')
          const emit = (level, message) => {
            globalThis[key].logs.push({ level, message })
          }
          export function getScriptLogger() {
            return {
              error: m => emit('error', m),
              fail: m => emit('fail', m),
              group: () => emit('group'),
              groupEnd: () => emit('groupEnd'),
              info: m => emit('info', m),
              log: m => emit('log', m),
              warn: m => emit('warn', m),
            }
          }
        `,
      }
    }
    if (url === 'mock:pwasfc-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.publishWorkflowsAreStagedFailClosedMocks')
          export function debugNs(namespace, ...args) {
            globalThis[key].debugs.push({ namespace, args })
          }
        `,
      }
    }
    if (url === 'mock:pwasfc-tracked-globs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.publishWorkflowsAreStagedFailClosedMocks')
          export function collectTrackedFiles(patterns, config) {
            return globalThis[key].collectTrackedFiles(patterns, config)
          }
        `,
      }
    }
    if (url === 'mock:pwasfc-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:pwasfc-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.publishWorkflowsAreStagedFailClosedMocks')
          export function runMain(fn, meta) {
            globalThis[key].runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_SCRIPT_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:pwasfc-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:pwasfc-script-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:pwasfc-debug' }
      }
      if (specifier === '../fs/tracked-globs.mts') {
        return { shortCircuit: true, url: 'mock:pwasfc-tracked-globs' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:pwasfc-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:pwasfc-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  auditPublishWorkflowBody,
  classifyPublishRunLines,
  collectFailOpenIssues,
  extractRunLines,
  main,
} =
  await import('../../../../.vowen/scripts/check/publish-workflows-are-staged-fail-closed.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function makeTempRepo(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'pwasfc-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeWorkflow(repoRoot: string, rel: string, body: string): string {
  const abs = path.join(repoRoot, rel)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, body, 'utf8')
  return abs
}

function setupMainEnv(
  t: test.TestContext,
  repoRoot: string,
  workflows: string[],
  argv: string[] = ['node', 'script.mts'],
): void {
  const prevRoot = mockState.repoRoot
  const prevCollect = mockState.collectTrackedFiles
  const prevArgv = process.argv
  const prevExitCode = process.exitCode

  mockState.repoRoot = repoRoot
  mockState.syncRepoRoot?.(repoRoot)
  mockState.collectTrackedFiles = async () => workflows
  mockState.debugs = []
  mockState.logs = []
  process.argv = argv
  process.exitCode = undefined

  t.after(() => {
    mockState.repoRoot = prevRoot
    mockState.syncRepoRoot?.(prevRoot)
    mockState.collectTrackedFiles = prevCollect
    process.argv = prevArgv
    process.exitCode = prevExitCode
  })
}

test('registers entrypoint with runMain when loaded as main module', async t => {
  assert.equal(mockState.runMainCalls.length, 1)
  assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')

  const dir = makeTempRepo(t)
  writeWorkflow(
    dir,
    '.github/workflows/ci.yml',
    ['jobs:', '  test:', '    steps:', '      - run: pnpm test'].join('\n'),
  )
  setupMainEnv(
    t,
    dir,
    ['.github/workflows/ci.yml'],
    ['node', 'script.mts', '--quiet'],
  )
  const code = await mockState.runMainCalls[0]!.fn()
  assert.equal(code, 0)
})

test('extractRunLines extracts inline and block-scalar run steps only', () => {
  const body = [
    'name: npm publish helper',
    'jobs:',
    '  build:',
    '    steps:',
    '      - name: Inline step',
    '        run: echo "inline"',
    '      - run: |',
    '          echo "line one"',
    '',
    '          echo "line two"',
    '        env:',
    '          FOO: bar',
    '      - name: Folded block',
    '        run: >-',
    '          pnpm stage publish',
    '      - name: Empty run key',
    '        run:',
  ].join('\n')

  assert.deepEqual(extractRunLines(body), [
    { lineNo: 6, text: 'echo "inline"' },
    { lineNo: 8, text: '          echo "line one"' },
    { lineNo: 10, text: '          echo "line two"' },
    { lineNo: 15, text: '          pnpm stage publish' },
  ])
})

test('classifyPublishRunLines handles staged, delegated, direct, comments, and markers', () => {
  const body = [
    'jobs:',
    '  release:',
    '    steps:',
    '      - run: |',
    '          # npm publish -- ignored comment',
    '          gh release create v1.0.0',
    '          gh api repos/x/y/git/refs -f ref=refs/tags/v1.0.0',
    '          pnpm stage publish',
    '          node .vowen/scripts/npm/publish/run-cli.mts',
    '          npm publish',
    '          pnpm publish --no-git-checks',
    '          yarn publish',
  ].join('\n')

  assert.deepEqual(classifyPublishRunLines(body), {
    directLines: [10, 11, 12],
    firstMarkerLine: 6,
    firstPublishLine: 8,
  })
})

test('collectFailOpenIssues flags continue-on-error outside comments', () => {
  const body = [
    'jobs:',
    '  publish:',
    '    continue-on-error: true',
    '    steps:',
    '      # continue-on-error: true',
    '      - name: Step',
    '        continue-on-error: false # inline comment',
  ].join('\n')

  const issues = collectFailOpenIssues(body)
  assert.equal(issues.length, 2)
  assert.match(issues[0]!, /FAIL-OPEN \(line 3\)/)
  assert.match(issues[1]!, /FAIL-OPEN \(line 7\)/)
})

test('auditPublishWorkflowBody ignores non-publish workflows even with continue-on-error', () => {
  const body = [
    'name: npm publish dry run',
    'jobs:',
    '  ci:',
    '    continue-on-error: true',
    '    steps:',
    '      - run: cargo publish --dry-run',
    '      - run: echo "npm publish"',
  ].join('\n')

  // Note: echo "npm publish" has literal `npm publish`, so use non-matching text
  const ciOnly = body.replace('echo "npm publish"', 'pnpm test')
  assert.deepEqual(auditPublishWorkflowBody(ciOnly), [])
})

test('auditPublishWorkflowBody passes compliant staged and delegated workflows with markers first', () => {
  const stagedMarkersFirst = [
    'jobs:',
    '  publish:',
    '    steps:',
    '      - run: gh api repos/o/r/git/refs -f ref=refs/tags/v1.0.0',
    '      - run: gh release create v1.0.0',
    '      - run: pnpm stage publish',
  ].join('\n')
  assert.deepEqual(auditPublishWorkflowBody(stagedMarkersFirst), [])

  const delegatedNoMarkers = [
    'jobs:',
    '  publish:',
    '    steps:',
    '      - run: node scripts/npm-publish.mts',
  ].join('\n')
  assert.deepEqual(auditPublishWorkflowBody(delegatedNoMarkers), [])
})

test('auditPublishWorkflowBody flags direct publish, fail-open, and markers-after-publish', () => {
  const bad = [
    'jobs:',
    '  publish:',
    '    continue-on-error: true',
    '    steps:',
    '      - run: npm publish',
    '      - run: gh release create v1.0.0',
  ].join('\n')

  const issues = auditPublishWorkflowBody(bad)
  assert.equal(issues.length, 3)
  assert.match(issues[0]!, /^DIRECT \(line 5\)/)
  assert.match(issues[1]!, /^FAIL-OPEN \(line 3\)/)
  assert.match(
    issues[2]!,
    /^ORDER \(marker at line 6, first publish at line 5\)/,
  )
})

test('main returns 0 and logs debugNs when clean unless --quiet is set', async t => {
  const dir = makeTempRepo(t)
  writeWorkflow(
    dir,
    '.github/workflows/release.yml',
    [
      'jobs:',
      '  publish:',
      '    steps:',
      '      - run: gh release create v1.0.0',
      '      - run: pnpm stage publish',
    ].join('\n'),
  )

  setupMainEnv(
    t,
    dir,
    ['.github/workflows/release.yml'],
    ['node', 'script.mts'],
  )
  assert.equal(await main(), 0)
  assert.equal(mockState.debugs.length, 1)
  assert.equal(mockState.debugs[0]?.namespace, 'vowen:check')
  assert.equal(mockState.logs.length, 0)

  setupMainEnv(
    t,
    dir,
    ['.github/workflows/release.yml'],
    ['node', 'script.mts', '--quiet'],
  )
  assert.equal(await main(), 0)
  assert.equal(mockState.debugs.length, 0)
})

test('main reports findings, sets process.exitCode = 1, and returns 1', async t => {
  const dir = makeTempRepo(t)
  writeWorkflow(
    dir,
    '.github/workflows/bad.yml',
    [
      'jobs:',
      '  publish:',
      '    continue-on-error: true',
      '    steps:',
      '      - run: pnpm publish',
    ].join('\n'),
  )
  writeWorkflow(
    dir,
    '.github/workflows/good.yml',
    ['jobs:', '  ci:', '    steps:', '      - run: pnpm test'].join('\n'),
  )

  setupMainEnv(t, dir, [
    '.github/workflows/good.yml',
    '.github/workflows/bad.yml',
  ])
  assert.equal(await main(), 1)
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(
      entry =>
        entry.level === 'fail' &&
        /1 publish workflow/.test(entry.message ?? ''),
    ),
  )
  assert.ok(
    mockState.logs.some(
      entry =>
        entry.level === 'fail' && entry.message === '.github/workflows/bad.yml',
    ),
  )
  assert.ok(
    mockState.logs.some(
      entry =>
        entry.level === 'log' &&
        /Fix: stage the upload/.test(entry.message ?? ''),
    ),
  )
})

test('CLI entrypoint runs under isMainModule via node --import registerHooks', t => {
  const dir = makeTempRepo(t)
  writeWorkflow(
    dir,
    '.github/workflows/release.yml',
    [
      'jobs:',
      '  release:',
      '    steps:',
      '      - run: pnpm stage publish',
    ].join('\n'),
  )

  const preloadPath = path.join(dir, 'preload.mjs')
  const pathsMockUrl = `data:text/javascript,${encodeURIComponent(
    `export const REPO_ROOT = ${JSON.stringify(dir)}`,
  )}`
  const trackedGlobsMockUrl = `data:text/javascript,${encodeURIComponent(
    `export async function collectTrackedFiles() { return ['.github/workflows/release.yml'] }`,
  )}`

  writeFileSync(
    preloadPath,
    `
import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
const targetUrl = pathToFileURL(${JSON.stringify(TARGET_SCRIPT_PATH)}).href
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetUrl) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathsMockUrl)} }
      }
      if (specifier === '../fs/tracked-globs.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(trackedGlobsMockUrl)} }
      }
    }
    return nextResolve(specifier, context)
  },
})
`,
    'utf8',
  )

  const res = spawnSync(
    process.execPath,
    ['--import', preloadPath, TARGET_SCRIPT_PATH, '--quiet'],
    {
      cwd: dir,
      encoding: 'utf8',
      timeout: 15_000,
    },
  )
  assert.equal(res.status, 0, res.stderr)
})
