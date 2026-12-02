import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const DAY_MS = 86_400_000

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/update/go.mts', import.meta.url),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const SCRIPTS_DIR = path.resolve(path.dirname(SCRIPT_PATH), '..')

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

interface HttpCall {
  options: Record<string, unknown> | undefined
  url: string
}

interface MockHttpResponse {
  body?: unknown
  ok: boolean
  status: number
  textBody?: string | undefined
}

interface LogEntry {
  level: 'error' | 'fail' | 'info' | 'log' | 'success' | 'warn'
  message: string
}

interface GoMockState {
  env: Record<string, string | undefined>
  findOwnFiles?:
    | ((root: string, isMatch: (name: string) => boolean) => string[])
    | undefined
  httpCalls: HttpCall[]
  httpHandler: (
    url: string,
    options?: Record<string, unknown>,
  ) => Promise<MockHttpResponse>
  logs: LogEntry[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<number>
    meta: { describe: string; help: string; json: string }
  }>
  scriptArgs: string[]
  setRepoRoot?: ((root: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.update.go.test.mocks')
const INITIAL_ROOT = path.join(os.tmpdir(), 'vowen-update-go-init')
const mockState: GoMockState = {
  env: {},
  httpCalls: [],
  httpHandler: async url => {
    throw new Error(`Unexpected httpRequest in test: ${url}`)
  },
  logs: [],
  repoRoot: INITIAL_ROOT,
  runMainCalls: [],
  scriptArgs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const MOCK_QUERY = '?update-go-mock=1'
const WRAPPER_SOURCES = new Map<string, string>([
  [
    `${scriptUrl('process/script-output.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.update.go.test.mocks')]
const loggerProxy = {
  error(message) { state.logs.push({ level: 'error', message: String(message) }) },
  fail(message) { state.logs.push({ level: 'fail', message: String(message) }) },
  info(message) { state.logs.push({ level: 'info', message: String(message) }) },
  log(message) { state.logs.push({ level: 'log', message: String(message) }) },
  success(message) { state.logs.push({ level: 'success', message: String(message) }) },
  warn(message) { state.logs.push({ level: 'warn', message: String(message) }) },
}
export function getScriptArgs() { return state.scriptArgs }
export function getScriptLogger() { return loggerProxy }
`,
  ],
  [
    `${scriptUrl('http-request.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.update.go.test.mocks')]
export async function httpRequest(url, options) {
  state.httpCalls.push({ url, options })
  const res = await state.httpHandler(url, options)
  return {
    ok: res.ok,
    status: res.status,
    json() {
      return res.body
    },
    text() {
      return res.textBody ?? ''
    },
  }
}
`,
  ],
  [
    `${scriptUrl('update/_shared.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('update/_shared.mts')}'
const state = globalThis[Symbol.for('vowen.update.go.test.mocks')]
export const requireSoakDays = real.requireSoakDays
export function findOwnFiles(root, isMatch) {
  if (state.findOwnFiles) {
    return state.findOwnFiles(root, isMatch)
  }
  return real.findOwnFiles(root, isMatch)
}
`,
  ],
  [
    `${scriptUrl('process/is-main-module.mts')}${MOCK_QUERY}`,
    `
export function isMainModule() { return true }
`,
  ],
  [
    `${scriptUrl('process/main/run.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.update.go.test.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`,
  ],
  [
    `${scriptUrl('paths.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.update.go.test.mocks')]
export let REPO_ROOT = state.repoRoot
state.setRepoRoot = root => {
  REPO_ROOT = root
  state.repoRoot = root
}
`,
  ],
  [
    `${scriptUrl('env/rewire.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.update.go.test.mocks')]
export function getEnvValue(key) {
  return state.env[key]
}
`,
  ],
])

const hooks = registerHooks({
  load(url, context, nextLoad) {
    const source = WRAPPER_SOURCES.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      const resolved = nextResolve(specifier, context)
      const mockUrl = `${resolved.url}${MOCK_QUERY}`
      if (WRAPPER_SOURCES.has(mockUrl)) {
        return { ...resolved, url: mockUrl }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
})

const goMod = await import('../../../../.vowen/scripts/update/go.mts')

function resetState(): void {
  mockState.env = {}
  mockState.findOwnFiles = undefined
  mockState.httpCalls.length = 0
  mockState.httpHandler = async url => {
    throw new Error(`Unexpected httpRequest in test: ${url}`)
  }
  mockState.logs.length = 0
  mockState.scriptArgs = []
  mockState.setRepoRoot?.(INITIAL_ROOT)
}

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-update-go-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('entrypoint guard registers main with SCRIPT_META and executes callback', async t => {
  assert.equal(mockState.runMainCalls.length, 1)
  const call = mockState.runMainCalls[0]!
  assert.equal(call.meta.json, 'result')
  assert.match(call.meta.describe, /go\.mod/)
  assert.match(call.meta.help, /--soak-days/)

  resetState()
  const dir = makeTempDir(t)
  mockState.setRepoRoot?.(dir)
  mockState.scriptArgs = ['--soak-days', '7']
  const exitCode = await call.fn()
  assert.equal(exitCode, 0)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'info' &&
        l.message === 'update/go: no own go.mod found — nothing to do.',
    ),
  )
})

test('escapeModulePath escapes uppercase ASCII letters and leaves other chars intact', () => {
  assert.equal(
    goMod.escapeModulePath('github.com/Azure/go-autorest'),
    'github.com/!azure/go-autorest',
  )
  assert.equal(goMod.escapeModulePath('v1.2.3-RC1+meta'), 'v1.2.3-!r!c1+meta')
  assert.equal(
    goMod.escapeModulePath('golang.org/x/sys/unix'),
    'golang.org/x/sys/unix',
  )
})

test('parseGoProxyChain parses defaults, commas, pipes, whitespace, direct, trailing slashes, and off', () => {
  assert.deepEqual(goMod.parseGoProxyChain(undefined), [
    { fallbackAll: false, isDirect: false, url: 'https://proxy.golang.org' },
    { fallbackAll: false, isDirect: true, url: '' },
  ])
  assert.deepEqual(goMod.parseGoProxyChain(''), [
    { fallbackAll: false, isDirect: false, url: 'https://proxy.golang.org' },
    { fallbackAll: false, isDirect: true, url: '' },
  ])

  assert.deepEqual(
    goMod.parseGoProxyChain(
      ' , https://a.example/// | https://b.example/ , direct , ',
    ),
    [
      { fallbackAll: true, isDirect: false, url: 'https://a.example' },
      { fallbackAll: false, isDirect: false, url: 'https://b.example' },
      { fallbackAll: false, isDirect: true, url: '' },
    ],
  )

  assert.deepEqual(
    goMod.parseGoProxyChain('https://a.example|https://b.example,direct'),
    [
      { fallbackAll: true, isDirect: false, url: 'https://a.example' },
      { fallbackAll: false, isDirect: false, url: 'https://b.example' },
      { fallbackAll: false, isDirect: true, url: '' },
    ],
  )

  assert.deepEqual(
    goMod.parseGoProxyChain('https://a.example,https://b.example|direct'),
    [
      { fallbackAll: false, isDirect: false, url: 'https://a.example' },
      { fallbackAll: true, isDirect: false, url: 'https://b.example' },
      { fallbackAll: false, isDirect: true, url: '' },
    ],
  )

  assert.deepEqual(goMod.parseGoProxyChain('https://a.example|direct'), [
    { fallbackAll: true, isDirect: false, url: 'https://a.example' },
    { fallbackAll: false, isDirect: true, url: '' },
  ])

  assert.deepEqual(goMod.parseGoProxyChain('off'), [])
  assert.deepEqual(
    goMod.parseGoProxyChain('https://a.example,off,https://b.example'),
    [{ fallbackAll: false, isDirect: false, url: 'https://a.example' }],
  )
})

test('ProxyStatusError and isNotFound identify 404/410 proxy errors only', () => {
  const err404 = new goMod.ProxyStatusError(404, 'missing')
  const err410 = new goMod.ProxyStatusError(410, 'gone')
  const err500 = new goMod.ProxyStatusError(500, 'server error')

  assert.equal(err404.name, 'ProxyStatusError')
  assert.equal(err404.statusCode, 404)
  assert.ok(err404 instanceof Error)

  assert.equal(goMod.isNotFound(err404), true)
  assert.equal(goMod.isNotFound(err410), true)
  assert.equal(goMod.isNotFound(err500), false)
  assert.equal(goMod.isNotFound(new Error('404')), false)
  assert.equal(goMod.isNotFound({ statusCode: 404 }), false)
})

test('fetchVersionTime fetches .info, validates status/Time, and parses Date', async () => {
  resetState()
  mockState.httpHandler = async () => ({
    body: { Time: '2026-10-01T12:00:00Z', Version: 'v1.2.3' },
    ok: true,
    status: 200,
  })
  const date = await goMod.fetchVersionTime(
    'https://proxy.example///',
    'github.com/Org/Repo',
    'v1.2.3-RC1',
  )
  assert.equal(date.toISOString(), '2026-10-01T12:00:00.000Z')
  assert.equal(
    mockState.httpCalls[0]?.url,
    'https://proxy.example/github.com/!org/!repo/@v/v1.2.3-!r!c1.info',
  )
  assert.deepEqual(mockState.httpCalls[0]?.options, { timeout: 30_000 })

  mockState.httpHandler = async () => ({ ok: false, status: 404 })
  await assert.rejects(
    () => goMod.fetchVersionTime('https://proxy.example', 'mod', 'v1.0.0'),
    (err: unknown) =>
      err instanceof goMod.ProxyStatusError &&
      err.statusCode === 404 &&
      /returned 404/.test(err.message),
  )

  for (const body of [undefined, null, {}, { Time: '' }, { Time: 42 }]) {
    mockState.httpHandler = async () => ({ body, ok: true, status: 200 })
    await assert.rejects(
      () => goMod.fetchVersionTime('https://proxy.example', 'mod', 'v1.0.0'),
      /returned no publish time/,
    )
  }

  mockState.httpHandler = async () => ({
    body: { Time: 'not-a-valid-date' },
    ok: true,
    status: 200,
  })
  await assert.rejects(
    () => goMod.fetchVersionTime('https://proxy.example', 'mod', 'v1.0.0'),
    /returned an unparseable time/,
  )
})

test('fetchVersionTimeWithFallback handles comma, pipe, direct, empty chain, and default fetchOne', async () => {
  resetState()

  await assert.rejects(
    () => goMod.fetchVersionTimeWithFallback([], 'mod', 'v1.0.0'),
    /no proxy configured for mod@v1\.0\.0/,
  )

  await assert.rejects(
    () =>
      goMod.fetchVersionTimeWithFallback(
        [{ fallbackAll: false, isDirect: true, url: '' }],
        'mod',
        'v1.0.0',
      ),
    /requires direct VCS access/,
  )

  // Comma falls through on 404/410, stops on 500
  const visitedComma: string[] = []
  const resolved = await goMod.fetchVersionTimeWithFallback(
    [
      { fallbackAll: false, isDirect: false, url: 'https://p1' },
      { fallbackAll: false, isDirect: false, url: 'https://p2' },
      { fallbackAll: false, isDirect: false, url: 'https://p3' },
    ],
    'mod',
    'v1.0.0',
    async base => {
      visitedComma.push(base)
      if (base === 'https://p1') {
        throw new goMod.ProxyStatusError(404, '404')
      }
      if (base === 'https://p2') {
        throw new goMod.ProxyStatusError(410, '410')
      }
      return new Date('2026-01-01T00:00:00Z')
    },
  )
  assert.equal(resolved.toISOString(), '2026-01-01T00:00:00.000Z')
  assert.deepEqual(visitedComma, ['https://p1', 'https://p2', 'https://p3'])

  const visitedStop: string[] = []
  await assert.rejects(
    () =>
      goMod.fetchVersionTimeWithFallback(
        [
          { fallbackAll: false, isDirect: false, url: 'https://p1' },
          { fallbackAll: false, isDirect: false, url: 'https://p2' },
        ],
        'mod',
        'v1.0.0',
        async base => {
          visitedStop.push(base)
          throw new goMod.ProxyStatusError(500, 'boom')
        },
      ),
    /boom/,
  )
  assert.deepEqual(visitedStop, ['https://p1'])

  // Pipe falls through on any error
  const visitedPipe: string[] = []
  const resolvedPipe = await goMod.fetchVersionTimeWithFallback(
    [
      { fallbackAll: true, isDirect: false, url: 'https://p1' },
      { fallbackAll: false, isDirect: false, url: 'https://p2' },
    ],
    'mod',
    'v1.0.0',
    async base => {
      visitedPipe.push(base)
      if (base === 'https://p1') {
        throw new Error('network error')
      }
      return new Date('2026-02-01T00:00:00Z')
    },
  )
  assert.equal(resolvedPipe.toISOString(), '2026-02-01T00:00:00.000Z')
  assert.deepEqual(visitedPipe, ['https://p1', 'https://p2'])

  // All fail -> throws last error
  await assert.rejects(
    () =>
      goMod.fetchVersionTimeWithFallback(
        [
          { fallbackAll: true, isDirect: false, url: 'https://p1' },
          { fallbackAll: false, isDirect: true, url: '' },
        ],
        'mod',
        'v1.0.0',
        async () => {
          throw new Error('p1 failed')
        },
      ),
    /requires direct VCS access/,
  )

  // Default fetchOne calls fetchVersionTime via httpRequest
  mockState.httpHandler = async url => {
    if (url.startsWith('https://p1/')) {
      return { ok: false, status: 404 }
    }
    return { body: { Time: '2026-03-01T00:00:00Z' }, ok: true, status: 200 }
  }
  const viaDefault = await goMod.fetchVersionTimeWithFallback(
    [
      { fallbackAll: false, isDirect: false, url: 'https://p1' },
      { fallbackAll: false, isDirect: false, url: 'https://p2' },
    ],
    'example.com/Mod',
    'v1.0.0',
  )
  assert.equal(viaDefault.toISOString(), '2026-03-01T00:00:00.000Z')
})

test('listVersions fetches /@v/list, trims blank lines, and throws ProxyStatusError on failure', async () => {
  resetState()
  mockState.httpHandler = async () => ({
    ok: true,
    status: 200,
    textBody: 'v1.0.0\r\n\n  v1.1.0  \r\nv1.2.0\n',
  })
  const versions = await goMod.listVersions(
    'https://proxy.example/',
    'github.com/Org/pkg',
  )
  assert.deepEqual(versions, ['v1.0.0', 'v1.1.0', 'v1.2.0'])
  assert.equal(
    mockState.httpCalls[0]?.url,
    'https://proxy.example/github.com/!org/pkg/@v/list',
  )

  mockState.httpHandler = async () => ({ ok: false, status: 502 })
  await assert.rejects(
    () => goMod.listVersions('https://proxy.example', 'github.com/Org/pkg'),
    (err: unknown) =>
      err instanceof goMod.ProxyStatusError &&
      err.statusCode === 502 &&
      /returned 502 listing/.test(err.message),
  )
})

test('newestSoakClearedVersion filters invalid semver, missing times, under-soak, and picks max cleared', () => {
  const now = new Date('2026-11-29T00:00:00Z')
  const soakDays = 7
  const exactBoundary = new Date(now.getTime() - soakDays * DAY_MS)
  const tooYoung = new Date(now.getTime() - soakDays * DAY_MS + 1)
  const old = new Date(now.getTime() - 30 * DAY_MS)

  const times = new Map<string, Date>([
    ['not-semver', old],
    ['v1.0.0', old],
    ['v1.2.0', exactBoundary],
    ['v2.0.0', tooYoung],
  ])

  assert.equal(
    goMod.newestSoakClearedVersion(
      ['not-semver', 'v1.0.0', 'v1.1.0-missing-time', 'v1.2.0', 'v2.0.0'],
      times,
      soakDays,
      now,
    ),
    'v1.2.0',
  )

  assert.equal(
    goMod.newestSoakClearedVersion(
      ['not-semver', 'v1.1.0-missing-time', 'v2.0.0'],
      times,
      soakDays,
      now,
    ),
    undefined,
  )
})

test('checkModuleAges flags under-soak modules and skips rejected fetches fail-open', async () => {
  const now = new Date('2026-11-29T00:00:00Z')
  const soakDays = 7
  const youngTime = new Date(now.getTime() - 2 * DAY_MS)
  const oldTime = new Date(now.getTime() - 7 * DAY_MS)

  const violations = await goMod.checkModuleAges(
    [
      { module: 'mod/young', version: 'v1.0.0' },
      { module: 'mod/old', version: 'v1.0.0' },
      { module: 'mod/unreachable', version: 'v1.0.0' },
    ],
    soakDays,
    now,
    async mod => {
      if (mod === 'mod/young') {
        return youngTime
      }
      if (mod === 'mod/old') {
        return oldTime
      }
      throw new Error('proxy unreachable')
    },
  )

  assert.equal(violations.length, 1)
  assert.deepEqual(violations[0], {
    ageMs: 2 * DAY_MS,
    module: 'mod/young',
    publishTime: youngTime,
    remainingMs: 5 * DAY_MS,
    soakMs: 7 * DAY_MS,
    version: 'v1.0.0',
  })
})

test('parseGoMod parses single-line and block require directives and ignores comments/other lines', () => {
  const content = [
    'module example.com/app',
    '',
    'go 1.22.0 // comment',
    '',
    '// full line comment',
    'require example.com/single v1.0.0 // indirect',
    'require malformed',
    '',
    'require (',
    '  // comment inside block',
    '  example.com/a v0.1.0',
    '  example.com/b v0.2.0 // indirect',
    '  malformed-in-block',
    ')',
    '',
    'replace example.com/a => ../a',
  ].join('\r\n')

  assert.deepEqual(goMod.parseGoMod(content), [
    { module: 'example.com/single', version: 'v1.0.0' },
    { module: 'example.com/a', version: 'v0.1.0' },
    { module: 'example.com/b', version: 'v0.2.0' },
  ])
})

test('findGoModFiles finds own go.mod files and skips vendored/build dirs', t => {
  const dir = makeTempDir(t)
  writeFileSync(path.join(dir, 'go.mod'), 'module root\n', 'utf8')
  mkdirSync(path.join(dir, 'services', 'api'), { recursive: true })
  writeFileSync(
    path.join(dir, 'services', 'api', 'go.mod'),
    'module api\n',
    'utf8',
  )
  mkdirSync(path.join(dir, 'vendor', 'pkg'), { recursive: true })
  writeFileSync(
    path.join(dir, 'vendor', 'pkg', 'go.mod'),
    'module vendored\n',
    'utf8',
  )
  mkdirSync(path.join(dir, 'node_modules', 'pkg'), { recursive: true })
  writeFileSync(
    path.join(dir, 'node_modules', 'pkg', 'go.mod'),
    'module nm\n',
    'utf8',
  )

  const found = goMod.findGoModFiles(dir)
  assert.equal(found.length, 2)
  assert.ok(found[0]!.endsWith('/go.mod'))
  assert.ok(found[1]!.endsWith('/services/api/go.mod'))
})

test('formatDays rounds up millisecond durations to integer day strings', () => {
  assert.equal(goMod.formatDays(0), '0d')
  assert.equal(goMod.formatDays(1), '1d')
  assert.equal(goMod.formatDays(DAY_MS), '1d')
  assert.equal(goMod.formatDays(DAY_MS + 1), '2d')
})

test('main handles invalid args, empty repos, missing files, empty go.mod, --check, and plan mode', async t => {
  // 1. Invalid/missing --soak-days -> logs error and returns 2
  resetState()
  assert.equal(await goMod.main([]), 2)
  assert.equal(mockState.logs[0]?.level, 'error')
  assert.match(mockState.logs[0]!.message, /--soak-days/)

  // 2. No go.mod files -> logs info and returns 0
  resetState()
  const emptyDir = makeTempDir(t)
  mockState.setRepoRoot?.(emptyDir)
  assert.equal(await goMod.main(['--soak-days', '7']), 0)
  assert.deepEqual(mockState.logs, [
    {
      level: 'info',
      message: 'update/go: no own go.mod found — nothing to do.',
    },
  ])

  // 3. findOwnFiles returns a vanished file + empty go.mod -> both skipped, returns 0
  resetState()
  const dir = makeTempDir(t)
  const emptyGoMod = path.join(dir, 'empty', 'go.mod')
  mkdirSync(path.dirname(emptyGoMod), { recursive: true })
  writeFileSync(emptyGoMod, 'module example.com/empty\n\ngo 1.22\n', 'utf8')
  const vanishedGoMod = path.join(dir, 'vanished', 'go.mod')
  mockState.setRepoRoot?.(dir)
  mockState.findOwnFiles = () => [vanishedGoMod, emptyGoMod]
  assert.equal(await goMod.main(['--soak-days', '7']), 0)
  assert.equal(mockState.logs.length, 0)

  // 4. --check mode: passing modules and under-soak modules
  resetState()
  const checkDir = makeTempDir(t)
  const modFile = path.join(checkDir, 'go.mod')
  writeFileSync(
    modFile,
    [
      'module example.com/app',
      'require (',
      '  example.com/old v1.0.0',
      '  example.com/fresh v2.0.0',
      ')',
    ].join('\n'),
    'utf8',
  )
  mockState.setRepoRoot?.(checkDir)
  mockState.env['GOPROXY'] = 'https://proxy.test'

  const now = Date.now()
  const oldIso = new Date(now - 20 * DAY_MS).toISOString()
  const freshIso = new Date(now - 2 * DAY_MS).toISOString()

  mockState.httpHandler = async url => {
    if (url.includes('example.com/old')) {
      return { body: { Time: oldIso }, ok: true, status: 200 }
    }
    return { body: { Time: freshIso }, ok: true, status: 200 }
  }
  assert.equal(await goMod.main(['--check', '--soak-days', '7']), 1)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'error' && l.message.includes('1 under soak:'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'error' &&
        l.message.includes('example.com/fresh@v2.0.0 — 5d left of 7d soak'),
    ),
  )

  // --check mode with all modules cleared -> returns 0
  resetState()
  mockState.setRepoRoot?.(checkDir)
  mockState.env['GOPROXY'] = 'https://proxy.test'
  mockState.httpHandler = async () => ({
    body: { Time: oldIso },
    ok: true,
    status: 200,
  })
  assert.equal(await goMod.main(['--check', '--soak-days', '7']), 0)
  assert.equal(mockState.logs.length, 0)

  // 5. Plan mode: prints go get for newer soak-cleared, skips unchanged, tolerates rejected version time & listVersions failure
  resetState()
  const planDir = makeTempDir(t)
  writeFileSync(
    path.join(planDir, 'go.mod'),
    [
      'module example.com/plan',
      'require (',
      '  example.com/upgradeable v1.0.0',
      '  example.com/current v1.0.0',
      '  example.com/broken v1.0.0',
      ')',
    ].join('\n'),
    'utf8',
  )
  mockState.setRepoRoot?.(planDir)
  mockState.env['GOPROXY'] = 'https://proxy.test'
  mockState.httpHandler = async url => {
    if (url === 'https://proxy.test/example.com/upgradeable/@v/list') {
      return {
        ok: true,
        status: 200,
        textBody: 'v1.0.0\nv1.1.0\nv1.2.0\nv2.0.0\n',
      }
    }
    if (url === 'https://proxy.test/example.com/upgradeable/@v/v1.0.0.info') {
      return { body: { Time: oldIso }, ok: true, status: 200 }
    }
    if (url === 'https://proxy.test/example.com/upgradeable/@v/v1.1.0.info') {
      return { body: { Time: oldIso }, ok: true, status: 200 }
    }
    if (url === 'https://proxy.test/example.com/upgradeable/@v/v1.2.0.info') {
      return { ok: false, status: 500 }
    }
    if (url === 'https://proxy.test/example.com/upgradeable/@v/v2.0.0.info') {
      return { body: { Time: freshIso }, ok: true, status: 200 }
    }
    if (url === 'https://proxy.test/example.com/current/@v/list') {
      return { ok: true, status: 200, textBody: 'v1.0.0\n' }
    }
    if (url === 'https://proxy.test/example.com/current/@v/v1.0.0.info') {
      return { body: { Time: oldIso }, ok: true, status: 200 }
    }
    return { ok: false, status: 503 }
  }
  assert.equal(await goMod.main(['--soak-days', '7']), 0)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'info' &&
        l.message.includes('planning soak-cleared updates:'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'info' &&
        l.message === '  go get example.com/upgradeable@v1.1.0',
    ),
  )
  assert.equal(
    mockState.logs.some(l => l.message.includes('example.com/current')),
    false,
  )

  // 6. Plan mode when GOPROXY=off (empty entries -> primaryProxyBase defaults to '')
  resetState()
  mockState.setRepoRoot?.(planDir)
  mockState.env['GOPROXY'] = 'off'
  mockState.httpHandler = async () => {
    throw new Error('empty proxy base')
  }
  assert.equal(await goMod.main(['--soak-days', '7']), 0)
})

test('CLI entrypoint responds to --describe --json and --help in isolated subprocess', t => {
  const dir = makeTempDir(t)
  const preloadPath = path.join(dir, 'preload.mjs')
  const pathsUrl = scriptUrl('paths.mts')
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const target = ${JSON.stringify(SCRIPT_URL)}
const pathsTarget = ${JSON.stringify(pathsUrl)}
registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:go-cli-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export const REPO_ROOT = ' + JSON.stringify(${JSON.stringify(dir)}),
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === target && specifier === '../paths.mts') {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === pathsTarget) {
        return { shortCircuit: true, url: 'mock:go-cli-paths' }
      }
    }
    return nextResolve(specifier, context)
  },
})
`,
    'utf8',
  )

  const describeRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const parsed = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(parsed.name, 'go.mts')
  assert.match(parsed.description, /go\.mod/)

  const helpRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH, '--help'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /--soak-days <n>/)

  t.after(() => hooks.deregister())
})
