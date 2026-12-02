import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

interface LogEntry {
  level: 'error' | 'fail' | 'info' | 'log' | 'success' | 'warn'
  message: string
}

interface PreflightMockState {
  getScriptArgs?: (() => string[]) | undefined
  logs: LogEntry[]
  repoRoot?: string | undefined
  setRepoRoot?: ((value: string) => void) | undefined
  setupRosterDb?:
    | (() => Promise<{
        failed: string[]
        refreshed: string[]
        success: boolean
      }>)
    | undefined
  spawnSync?:
    | ((
        command: string,
        args?: readonly string[],
        options?: Record<string, unknown>,
      ) => {
        status: number | null
        stdout?: string | Buffer | null
      })
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.preflight.test.mocks')
const mockState: PreflightMockState = { logs: [] }
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const PREFLIGHT_PATH = path.join(SCRIPTS_DIR, 'preflight.mts')
const PREFLIGHT_URL = pathToFileURL(PREFLIGHT_PATH).href
const MOCK_QUERY = '?preflight-mock=1'

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

const WRAPPER_SOURCES = new Map<string, string>([
  [
    `${scriptUrl('process/script-output.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('process/script-output.mts')}'
const state = globalThis[Symbol.for('vowen.preflight.test.mocks')]
const loggerProxy = {
  info(message) { state.logs.push({ level: 'info', message }) },
  log(message) { state.logs.push({ level: 'log', message }) },
  warn(message) { state.logs.push({ level: 'warn', message }) },
  error(message) { state.logs.push({ level: 'error', message }) },
  fail(message) { state.logs.push({ level: 'fail', message }) },
  success(message) { state.logs.push({ level: 'success', message }) },
}
export function getScriptLogger() {
  return loggerProxy
}
export function getScriptArgs(options) {
  return state.getScriptArgs ? state.getScriptArgs() : real.getScriptArgs(options)
}
export function scriptStdio(stdio, options) {
  return real.scriptStdio(stdio, options)
}
`,
  ],
  [
    `${scriptUrl('process/child-process.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.preflight.test.mocks')]
export function spawnSync(command, args, options) {
  if (!state.spawnSync) {
    throw new Error('Unexpected unmocked spawnSync: ' + command)
  }
  return state.spawnSync(command, args, options)
}
`,
  ],
  [
    `${scriptUrl('github/repo-visibility.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.preflight.test.mocks')]
export async function setupRosterDb() {
  if (!state.setupRosterDb) {
    return { success: true, refreshed: [], failed: [] }
  }
  return state.setupRosterDb()
}
`,
  ],
  [
    `${scriptUrl('paths.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('paths.mts')}'
const state = globalThis[Symbol.for('vowen.preflight.test.mocks')]
export const VOWEN_TYPE_SCRIPT = real.VOWEN_TYPE_SCRIPT
export const vowenCheckScript = real.vowenCheckScript
export let REPO_ROOT = state.repoRoot ?? real.REPO_ROOT
state.setRepoRoot = value => { REPO_ROOT = value }
`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === PREFLIGHT_URL) {
      const resolved = nextResolve(specifier, context)
      if (WRAPPER_SOURCES.has(`${resolved.url}${MOCK_QUERY}`)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const wrapperSource = WRAPPER_SOURCES.get(url)
    if (wrapperSource !== undefined) {
      return {
        format: 'module',
        shortCircuit: true,
        source: wrapperSource,
      }
    }
    return nextLoad(url, context)
  },
})

const preflight = await import('../../../.vowen/scripts/preflight.mts')

function resetMocks(): void {
  mockState.getScriptArgs = undefined
  mockState.logs.length = 0
  mockState.setupRosterDb = undefined
  mockState.spawnSync = undefined
}

function makeTempDir(t: test.TestContext, prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function withTempCwd(t: test.TestContext, prefix: string): string {
  const prev = process.cwd()
  const dir = makeTempDir(t, prefix)
  process.chdir(dir)
  t.after(() => process.chdir(prev))
  return dir
}

function writeFile(root: string, rel: string, content = ''): string {
  const abs = path.join(root, rel)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
  return abs
}

test('STAGES includes expected checks and conditional requirements', () => {
  assert.ok(preflight.STAGES.length > 0)
  const names = preflight.STAGES.map(stage => stage.name)
  assert.ok(names.includes('type'))
  assert.ok(names.includes('hook dispatch table'))
  assert.ok(names.includes('no inert checks gate'))
})

test('dirtyTemplateSources parses porcelain output and handles errors or non-string stdout', t => {
  resetMocks()
  t.after(resetMocks)

  const seenCalls: Array<{
    args: readonly string[] | undefined
    cmd: string
    options: Record<string, unknown> | undefined
  }> = []

  mockState.spawnSync = (cmd, args, options) => {
    seenCalls.push({ args, cmd, options })
    return { status: 1, stdout: 'M template/base/universal/ignored.mts\n' }
  }
  assert.deepEqual(preflight.dirtyTemplateSources('/fake/repo'), [])
  assert.equal(seenCalls[0]?.cmd, 'git')
  assert.deepEqual(seenCalls[0]?.args, [
    'status',
    '--porcelain',
    '--',
    'template/',
  ])
  assert.equal(seenCalls[0]?.options?.cwd, '/fake/repo')

  mockState.spawnSync = () => ({
    status: 0,
    stdout: Buffer.from('M template/x'),
  })
  assert.deepEqual(preflight.dirtyTemplateSources('/fake/repo'), [])

  mockState.spawnSync = () => ({
    status: 0,
    stdout:
      'M template/base/universal/a.mts\n\n   \n M template/base/universal/b.mts\r\n?? template/new.mts\nM \n',
  })
  assert.deepEqual(preflight.dirtyTemplateSources('/fake/repo'), [
    'template/base/universal/a.mts',
    'template/base/universal/b.mts',
    'template/new.mts',
  ])
})

test('runStage skips missing requirements and returns boolean exit status when run', t => {
  resetMocks()
  t.after(resetMocks)

  const dir = makeTempDir(t, 'vowen-preflight-stage-')
  const presentFile = writeFile(dir, 'present.txt', 'ok')
  const missingFile = path.join(dir, 'missing.txt')

  let spawnCalls = 0
  mockState.spawnSync = () => {
    spawnCalls += 1
    return { status: 0 }
  }

  assert.equal(
    preflight.runStage({
      argv: ['check.mts'],
      fix: 'fix it',
      name: 'skipped stage',
      requires: missingFile,
    }),
    undefined,
  )
  assert.equal(spawnCalls, 0)

  let capturedCmd = ''
  let capturedArgs: readonly string[] | undefined
  let capturedOptions: Record<string, unknown> | undefined
  mockState.spawnSync = (cmd, args, options) => {
    capturedCmd = cmd
    capturedArgs = args
    capturedOptions = options
    return { status: 0 }
  }

  assert.equal(
    preflight.runStage({
      argv: ['check.mts', '--quiet'],
      fix: 'fix it',
      name: 'passing stage',
      requires: presentFile,
    }),
    true,
  )
  assert.equal(capturedCmd, process.execPath)
  assert.deepEqual(capturedArgs, ['check.mts', '--quiet'])
  assert.equal((capturedOptions?.env as Record<string, string>)?.CI, 'true')
  assert.ok(
    mockState.logs.some(
      entry =>
        entry.level === 'info' &&
        entry.message === '[preflight] passing stage…',
    ),
  )

  mockState.spawnSync = () => ({ status: 1 })
  assert.equal(
    preflight.runStage({
      argv: ['check.mts'],
      fix: 'fix it',
      name: 'failing stage',
    }),
    false,
  )
})

test('reportRosterPriming logs refreshed and failed owners without failing on errors', async t => {
  resetMocks()
  t.after(resetMocks)

  mockState.setupRosterDb = async () => ({
    failed: [],
    refreshed: [],
    success: true,
  })
  await preflight.reportRosterPriming()
  assert.equal(mockState.logs.length, 0)

  mockState.setupRosterDb = async () => ({
    failed: ['org-b'],
    refreshed: ['org-a'],
    success: false,
  })
  await preflight.reportRosterPriming()
  assert.deepEqual(mockState.logs, [
    { level: 'info', message: '[preflight] primed roster for: org-a' },
    {
      level: 'warn',
      message: '[preflight] roster refresh failed for: org-b (gh auth?)',
    },
  ])
})

test('reportStaleTemplateSources skips empty list, prints up to 10 paths, and truncates longer lists', t => {
  resetMocks()
  t.after(resetMocks)

  preflight.reportStaleTemplateSources([])
  assert.equal(mockState.logs.length, 0)

  preflight.reportStaleTemplateSources(['template/a.mts', 'template/b.mts'])
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]?.level, 'warn')
  assert.match(mockState.logs[0]!.message, /2 template source\(s\)/)
  assert.doesNotMatch(mockState.logs[0]!.message, /…and/)

  mockState.logs.length = 0
  const twelve = Array.from({ length: 12 }, (_, idx) => `template/${idx}.mts`)
  preflight.reportStaleTemplateSources(twelve)
  assert.equal(mockState.logs.length, 1)
  assert.match(mockState.logs[0]!.message, /12 template source\(s\)/)
  assert.match(mockState.logs[0]!.message, /…and 2 more/)
  assert.doesNotMatch(mockState.logs[0]!.message, /template\/10\.mts/)
})

test('runCheapStages accumulates failed and skipped stages across STAGES', t => {
  resetMocks()
  t.after(resetMocks)

  const dir = withTempCwd(t, 'vowen-preflight-cheap-')
  // Create 2 of the 3 `requires` targets so one (`template/base/universal`) skips.
  writeFile(dir, '.config/vowen/tsconfig.check.json', '{}')
  writeFile(dir, 'scripts/repo/check/scripts-have-unit-tests.mts', '')

  mockState.spawnSync = (_cmd, args) => {
    const script = args?.[0] ?? ''
    if (script.endsWith('workspace-installation.mts')) {
      return { status: 1 }
    }
    return { status: 0 }
  }

  const outcome = preflight.runCheapStages()
  assert.deepEqual(outcome.failed, ['workspace dependency installation'])
  assert.deepEqual(outcome.skipped, ['hook dispatch table'])
})

test('reportPreflightVerdict covers clean, clean-with-tests, failed, stale-only, and skipped cases', t => {
  resetMocks()
  t.after(resetMocks)

  assert.equal(
    preflight.reportPreflightVerdict({
      failed: [],
      skipped: [],
      stale: [],
      withTests: false,
    }),
    0,
  )
  assert.ok(
    mockState.logs.some(
      l => l.level === 'success' && l.message.includes('--tests'),
    ),
  )

  mockState.logs.length = 0
  assert.equal(
    preflight.reportPreflightVerdict({
      failed: [],
      skipped: ['hook dispatch table'],
      stale: [],
      withTests: true,
    }),
    0,
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'info' &&
        l.message.includes('not applicable here: hook dispatch table'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l => l.level === 'success' && l.message.includes('suite included'),
    ),
  )

  mockState.logs.length = 0
  assert.equal(
    preflight.reportPreflightVerdict({
      failed: ['type', 'test'],
      skipped: [],
      stale: ['template/a.mts'],
      withTests: true,
    }),
    1,
  )
  assert.ok(
    mockState.logs.some(
      l => l.level === 'fail' && l.message.includes('2 stage(s) failed:'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l => l.level === 'error' && l.message.includes('type — '),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l => l.level === 'error' && l.message.includes('test — '),
    ),
  )
  assert.equal(
    mockState.logs.some(l => l.message.includes('against a stale tree')),
    false,
  )

  mockState.logs.length = 0
  assert.equal(
    preflight.reportPreflightVerdict({
      failed: [],
      skipped: [],
      stale: ['template/a.mts'],
      withTests: false,
    }),
    1,
  )
  assert.ok(
    mockState.logs.some(
      l => l.level === 'fail' && l.message.includes('against a stale tree'),
    ),
  )
})

test('main handles --full rejection, clean --tests pass, failing --tests, and skipped --tests after cheap failure', async t => {
  resetMocks()
  t.after(resetMocks)

  const dir = withTempCwd(t, 'vowen-preflight-main-')
  mockState.setRepoRoot?.(dir)
  mockState.getScriptArgs = () => ['--full']

  assert.equal(await preflight.main(), 2)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'fail' && l.message.includes('Unsupported flag'),
    ),
  )

  // Clean run with --tests (passes all cheap stages + TEST_STAGE).
  resetMocks()
  mockState.setupRosterDb = async () => ({
    failed: [],
    refreshed: [],
    success: true,
  })
  mockState.spawnSync = (cmd, args) => {
    if (cmd === 'git') {
      return { status: 0, stdout: '' }
    }
    assert.equal(cmd, process.execPath)
    assert.ok(args && args.length > 0)
    return { status: 0 }
  }
  assert.equal(await preflight.main(['--tests']), 0)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'success' && l.message.includes('suite included'),
    ),
  )

  // Clean cheap stages + failing TEST_STAGE under --tests.
  resetMocks()
  mockState.spawnSync = (cmd, args) => {
    if (cmd === 'git') {
      return { status: 0, stdout: '' }
    }
    if (args?.[0] === path.join('scripts', 'vowen', 'test.mts')) {
      return { status: 1 }
    }
    return { status: 0 }
  }
  assert.equal(await preflight.main(['--tests']), 1)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'error' && l.message.includes('test — '),
    ),
  )

  // Failing cheap stage + --tests skips TEST_STAGE with guidance message.
  resetMocks()
  let ranTestStage = false
  mockState.spawnSync = (cmd, args) => {
    if (cmd === 'git') {
      return { status: 0, stdout: '' }
    }
    if (args?.[0] === path.join('scripts', 'vowen', 'test.mts')) {
      ranTestStage = true
    }
    if (args?.[0]?.endsWith('workspace-installation.mts')) {
      return { status: 1 }
    }
    return { status: 0 }
  }
  assert.equal(await preflight.main(['--tests']), 1)
  assert.equal(ranTestStage, false)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'info' && l.message.includes('tests not run'),
    ),
  )
})

test('CLI entrypoint responds to --describe --json and runs main via isMainModule', t => {
  const dir = makeTempDir(t, 'vowen-preflight-cli-')

  const describeRes = nodeSpawnSync(
    process.execPath,
    [PREFLIGHT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(describeRes.status, 0, describeRes.stderr)
  const manifest = JSON.parse(describeRes.stdout) as { name: string }
  assert.equal(manifest.name, 'preflight.mts')

  const outputMock = path.join(dir, 'script-output.mjs')
  const childProcessMock = path.join(dir, 'child-process.mjs')
  const repoVisibilityMock = path.join(dir, 'repo-visibility.mjs')
  const pathsMock = path.join(dir, 'paths.mjs')
  const preload = path.join(dir, 'preload.mjs')

  writeFileSync(
    outputMock,
    `import process from 'node:process'
const logger = {
  info(m) { process.stdout.write(m + '\\n') },
  log(m) { process.stdout.write(m + '\\n') },
  warn(m) { process.stderr.write(m + '\\n') },
  error(m) { process.stderr.write(m + '\\n') },
  fail(m) { process.stderr.write(m + '\\n') },
  success(m) { process.stdout.write(m + '\\n') },
}
export function getScriptArgs() { return process.argv.slice(2).filter(a => a !== '--json') }
export function getScriptLogger() { return logger }
export function scriptStdio(stdio) { return stdio }
`,
  )
  writeFileSync(
    childProcessMock,
    `export function spawnSync(cmd) {
  return cmd === 'git' ? { status: 0, stdout: '' } : { status: 0 }
}
`,
  )
  writeFileSync(
    repoVisibilityMock,
    `export async function setupRosterDb() {
  return { success: true, refreshed: [], failed: [] }
}
`,
  )
  writeFileSync(
    pathsMock,
    `import * as real from ${JSON.stringify(scriptUrl('paths.mts'))}
export const VOWEN_TYPE_SCRIPT = real.VOWEN_TYPE_SCRIPT
export const vowenCheckScript = real.vowenCheckScript
export const REPO_ROOT = ${JSON.stringify(dir)}
`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
const preflightUrl = ${JSON.stringify(PREFLIGHT_URL)}
const overrides = new Map([
  ['./process/script-output.mts', ${JSON.stringify(pathToFileURL(outputMock).href)}],
  ['./process/child-process.mts', ${JSON.stringify(pathToFileURL(childProcessMock).href)}],
  ['./github/repo-visibility.mts', ${JSON.stringify(pathToFileURL(repoVisibilityMock).href)}],
  ['./paths.mts', ${JSON.stringify(pathToFileURL(pathsMock).href)}],
])
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === preflightUrl && overrides.has(specifier)) {
      return { shortCircuit: true, url: overrides.get(specifier) }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const cliRun = nodeSpawnSync(
    process.execPath,
    ['--import', preload, PREFLIGHT_PATH],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(cliRun.status, 0, cliRun.stderr)
  assert.match(cliRun.stdout, /\[preflight\] cheap stages clean/)
})
