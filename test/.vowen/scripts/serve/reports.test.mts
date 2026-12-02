import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as ReportsModule from '../../../../.vowen/scripts/serve/reports.mts'

interface SpawnCall {
  args: string[]
  command: string
  options: Record<string, unknown>
}

interface LogCall {
  level: 'error' | 'fail' | 'info' | 'log' | 'success' | 'warn'
  message: string
}

interface ModelSelectionCall {
  id: string
  provider: string
}

type RequestListener = (req: IncomingMessage, res: ServerResponse) => void

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'serve-reports-test-'))
const reportsRoot = path.join(tempRoot, 'reports')
const reviewReportDir = path.join(reportsRoot, 'pr-inventory', 'example-org')
mkdirSync(reportsRoot, { recursive: true })

const MOCK_KEY = Symbol.for('vowen.serve.reports.test.mocks')
const mockState = {
  allocatedPort: 49_310,
  closeCalls: 0,
  isWin32: false,
  lastListener: undefined as RequestListener | undefined,
  listenCalls: [] as Array<{ host: string; port: number }>,
  listenError: undefined as Error | undefined,
  logs: [] as LogCall[],
  modelSelections: [] as ModelSelectionCall[],
  netConnectTargets: [] as Array<{ host: string; port: number }>,
  netMode: 'down' as 'down' | 'timeout' | 'up',
  netSequence: [] as boolean[],
  reportsUrlBase: 'https://vowen-reports.localhost',
  scriptArgs: [] as string[],
  sleeps: [] as number[],
  spawnCalls: [] as SpawnCall[],
  spawnHandler: (
    _command: string,
    _args: readonly string[],
    _options: Record<string, unknown>,
  ): unknown => {
    const promise = Promise.resolve({
      code: 0,
      process: { unref: () => {} },
      signal: null,
      stderr: '',
      stdout: '',
    })
    return Object.assign(promise, { process: { unref: () => {} } })
  },
  whichBin: undefined as string | undefined,
  writeModelSelectionError: undefined as Error | undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const SCRIPT_PATH = path.join(SCRIPTS_DIR, 'serve/reports.mts')
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const QUERY = '?serve-reports-test=1'

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

const MOCK_PLATFORM_URL = `mock:serve-reports-platform${QUERY}`
const MOCK_OUTPUT_URL = `mock:serve-reports-output${QUERY}`
const MOCK_WHICH_URL = `mock:serve-reports-which${QUERY}`
const MOCK_CHILD_URL = `mock:serve-reports-child${QUERY}`
const MOCK_TIMERS_URL = `mock:serve-reports-timers${QUERY}`
const MOCK_MODEL_CHOICES_URL = `mock:serve-reports-model-choices${QUERY}`
const MOCK_REPORTS_URL_URL = `mock:serve-reports-url${QUERY}`
const MOCK_REPORT_PATH_URL = `mock:serve-reports-path${QUERY}`
const MOCK_HTTP_URL = `mock:serve-reports-http${QUERY}`
const MOCK_NET_URL = `mock:serve-reports-net${QUERY}`

const WRAPPER_SOURCES = new Map<string, string>([
  [
    MOCK_PLATFORM_URL,
    `
const state = globalThis[Symbol.for('vowen.serve.reports.test.mocks')]
export * from '${scriptUrl('constants/platform.mts')}'
export function isWin32() {
  return state.isWin32
}
`,
  ],
  [
    MOCK_OUTPUT_URL,
    `
const state = globalThis[Symbol.for('vowen.serve.reports.test.mocks')]
export * from '${scriptUrl('process/script-output.mts')}'
export function getScriptArgs() {
  return [...state.scriptArgs]
}
export function getScriptLogger() {
  return {
    error: message => state.logs.push({ level: 'error', message: String(message) }),
    fail: message => state.logs.push({ level: 'fail', message: String(message) }),
    info: message => state.logs.push({ level: 'info', message: String(message) }),
    log: message => state.logs.push({ level: 'log', message: String(message) }),
    success: message => state.logs.push({ level: 'success', message: String(message) }),
    warn: message => state.logs.push({ level: 'warn', message: String(message) }),
  }
}
`,
  ],
  [
    MOCK_WHICH_URL,
    `
const state = globalThis[Symbol.for('vowen.serve.reports.test.mocks')]
export * from '${scriptUrl('exe/path/which.mts')}'
export function whichLocalBin() {
  return state.whichBin
}
`,
  ],
  [
    MOCK_CHILD_URL,
    `
const state = globalThis[Symbol.for('vowen.serve.reports.test.mocks')]
export * from '${scriptUrl('process/child-process.mts')}'
export function spawn(command, args = [], options = {}) {
  state.spawnCalls.push({ command, args: [...args], options })
  return state.spawnHandler(command, args, options)
}
`,
  ],
  [
    MOCK_TIMERS_URL,
    `
const state = globalThis[Symbol.for('vowen.serve.reports.test.mocks')]
export * from '${scriptUrl('promises/timers.mts')}'
export async function sleep(ms) {
  state.sleeps.push(ms)
}
`,
  ],
  [
    MOCK_MODEL_CHOICES_URL,
    `
const state = globalThis[Symbol.for('vowen.serve.reports.test.mocks')]
export * from '${scriptUrl('ai/model-choices.mts')}'
export function writeModelSelection(provider, id) {
  if (state.writeModelSelectionError) {
    throw state.writeModelSelectionError
  }
  state.modelSelections.push({ provider, id })
}
`,
  ],
  [
    MOCK_REPORTS_URL_URL,
    `
const state = globalThis[Symbol.for('vowen.serve.reports.test.mocks')]
export * from '${scriptUrl('reports/url.mts')}'
export const REPORTS_PORT = state.allocatedPort
export function reportsUrl(relativePath = '') {
  const suffix = relativePath.replace(/^\\/+/, '')
  return state.reportsUrlBase + '/' + suffix
}
`,
  ],
  [
    MOCK_REPORT_PATH_URL,
    `
export * from '${scriptUrl('spend/report/path.mts')}'
export function vowenReportsRoot() {
  return ${JSON.stringify(reportsRoot)}
}
`,
  ],
  [
    MOCK_HTTP_URL,
    `
import { EventEmitter } from 'node:events'
const state = globalThis[Symbol.for('vowen.serve.reports.test.mocks')]
export * from 'node:http'
export function createServer(listener) {
  state.lastListener = listener
  const server = new EventEmitter()
  server.listen = (port, host, cb) => {
    state.listenCalls.push({ port, host })
    queueMicrotask(() => {
      if (state.listenError) {
        server.emit('error', state.listenError)
      } else if (cb) {
        cb()
      }
    })
    return server
  }
  server.close = () => {
    state.closeCalls += 1
    return server
  }
  return server
}
`,
  ],
  [
    MOCK_NET_URL,
    `
import { EventEmitter } from 'node:events'
const state = globalThis[Symbol.for('vowen.serve.reports.test.mocks')]
export * from 'node:net'
export function connect(options) {
  state.netConnectTargets.push({ host: options.host, port: options.port })
  let mode = state.netMode
  if (state.netSequence.length > 0) {
    mode = state.netSequence.shift() ? 'up' : 'down'
  }
  const socket = new EventEmitter()
  socket.setTimeout = () => socket
  socket.destroy = () => socket
  queueMicrotask(() => {
    if (mode === 'up') {
      socket.emit('connect')
    } else if (mode === 'timeout') {
      socket.emit('timeout')
    } else {
      socket.emit('error', new Error('ECONNREFUSED'))
    }
  })
  return socket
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
      const mapping: Record<string, string> = {
        '../ai/model-choices.mts': MOCK_MODEL_CHOICES_URL,
        '../constants/platform.mts': MOCK_PLATFORM_URL,
        '../exe/path/which.mts': MOCK_WHICH_URL,
        '../process/child-process.mts': MOCK_CHILD_URL,
        '../process/script-output.mts': MOCK_OUTPUT_URL,
        '../promises/timers.mts': MOCK_TIMERS_URL,
        '../reports/url.mts': MOCK_REPORTS_URL_URL,
        '../spend/report/path.mts': MOCK_REPORT_PATH_URL,
        'node:http': MOCK_HTTP_URL,
        'node:net': MOCK_NET_URL,
      }
      const mapped = mapping[specifier]
      if (mapped !== undefined) {
        return { shortCircuit: true, url: mapped }
      }
    }
    return nextResolve(specifier, context)
  },
})

const reports = (await import(SCRIPT_URL)) as typeof ReportsModule

function resetMocks(): void {
  mockState.closeCalls = 0
  mockState.isWin32 = false
  mockState.lastListener = undefined
  mockState.listenCalls = []
  mockState.listenError = undefined
  mockState.logs = []
  mockState.modelSelections = []
  mockState.netConnectTargets = []
  mockState.netMode = 'down'
  mockState.netSequence = []
  mockState.reportsUrlBase = 'https://vowen-reports.localhost'
  mockState.scriptArgs = []
  mockState.sleeps = []
  mockState.spawnCalls = []
  mockState.spawnHandler = () => {
    const promise = Promise.resolve({
      code: 0,
      process: { unref: () => {} },
      signal: null,
      stderr: '',
      stdout: '',
    })
    return Object.assign(promise, { process: { unref: () => {} } })
  }
  mockState.whichBin = undefined
  mockState.writeModelSelectionError = undefined
}

interface DispatchResponse {
  body: string
  headers: Record<string, unknown>
  json: <T>() => T
  statusCode: number
}

async function dispatch(
  listener: RequestListener,
  options: {
    body?: string | Buffer | undefined
    chunks?: Buffer[] | undefined
    headers?: Record<string, string> | undefined
    ignoreDestroyed?: boolean | undefined
    method?: string | undefined
    url?: string | undefined
  },
): Promise<DispatchResponse> {
  const req = Object.assign(new EventEmitter(), {
    destroy() {
      req.destroyed = true
    },
    destroyed: false,
    headers: options.headers ?? {},
    method: options.method ?? 'GET',
    url: options.url,
  }) as unknown as IncomingMessage & EventEmitter & { destroyed: boolean }

  const stream = new PassThrough()
  const chunks: Buffer[] = []
  const headers: Record<string, unknown> = {}
  let statusCode = 200
  let resolveDone!: () => void
  const done = new Promise<void>(resolve => {
    resolveDone = resolve
  })
  stream.on('data', chunk => {
    chunks.push(Buffer.from(chunk))
  })
  stream.on('finish', () => {
    resolveDone()
  })

  const res = Object.assign(stream, {
    setHeader(name: string, value: unknown) {
      headers[name.toLowerCase()] = value
      return res
    },
    writeHead(status: number, extraHeaders?: Record<string, unknown>) {
      statusCode = status
      if (extraHeaders) {
        for (const [k, v] of Object.entries(extraHeaders)) {
          headers[k.toLowerCase()] = v
        }
      }
      return res
    },
  }) as unknown as ServerResponse

  listener(req, res)

  queueMicrotask(() => {
    if (options.chunks) {
      for (const chunk of options.chunks) {
        if (req.destroyed && !options.ignoreDestroyed) {
          break
        }
        req.emit('data', chunk)
      }
    } else if (options.body !== undefined) {
      req.emit('data', Buffer.from(options.body))
    }
    req.emit('end')
  })

  await done
  const body = Buffer.concat(chunks).toString('utf8')
  return {
    body,
    headers,
    json<T>() {
      return JSON.parse(body) as T
    },
    statusCode,
  }
}

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  rmSync(tempRoot, { force: true, recursive: true })
})

test('resolveWithinRoot handles index, extensions, root dot, and directory traversal', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'resolve-root-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  writeFileSync(path.join(dir, 'summary.html'), '<h1>Summary</h1>')

  assert.equal(
    reports.resolveWithinRoot(dir, '/', 'spend-report/index.html'),
    path.join(dir, 'spend-report/index.html'),
  )
  assert.equal(
    reports.resolveWithinRoot(dir, '///', 'spend-report/index.html'),
    path.join(dir, 'spend-report/index.html'),
  )
  assert.equal(
    reports.resolveWithinRoot(dir, '/summary', 'index.html'),
    path.join(dir, 'summary.html'),
  )
  assert.equal(
    reports.resolveWithinRoot(dir, '/missing', 'index.html'),
    path.join(dir, 'missing'),
  )
  assert.equal(
    reports.resolveWithinRoot(dir, '/styles.css', 'index.html'),
    path.join(dir, 'styles.css'),
  )
  assert.equal(reports.resolveWithinRoot(dir, '/.', 'index.html'), dir)
  assert.equal(
    reports.resolveWithinRoot(dir, '/../etc/passwd', 'index.html'),
    undefined,
  )
  assert.equal(
    reports.resolveWithinRoot(dir, '/%2e%2e/secret.txt', 'index.html'),
    undefined,
  )
})

test('handleModelSelect validates method, payload size, JSON, provider, and catalog', async () => {
  resetMocks()
  const handler: RequestListener = (req, res) =>
    reports.handleModelSelect(req, res)

  const getRes = await dispatch(handler, { method: 'GET' })
  assert.equal(getRes.statusCode, 405)
  assert.equal(getRes.headers['allow'], 'POST')
  assert.equal(getRes.body, 'method not allowed')

  const bigRes = await dispatch(handler, {
    chunks: [
      Buffer.alloc(reports.MAX_BODY_BYTES + 1, 'a'),
      Buffer.from('extra'),
    ],
    ignoreDestroyed: true,
    method: 'POST',
  })
  assert.equal(bigRes.statusCode, 413)
  assert.equal(bigRes.body, 'body too large')

  const badJsonRes = await dispatch(handler, {
    body: '{bad',
    method: 'POST',
  })
  assert.equal(badJsonRes.statusCode, 400)
  assert.equal(badJsonRes.body, 'body must be JSON')

  const nullRes = await dispatch(handler, {
    body: 'null',
    method: 'POST',
  })
  assert.equal(nullRes.statusCode, 400)
  assert.equal(nullRes.body, 'provider and model must be strings')

  const badTypesRes = await dispatch(handler, {
    body: JSON.stringify({ model: 42, provider: 'openai' }),
    method: 'POST',
  })
  assert.equal(badTypesRes.statusCode, 400)
  assert.equal(badTypesRes.body, 'provider and model must be strings')

  const unknownProvRes = await dispatch(handler, {
    body: JSON.stringify({ model: 'x', provider: 'unknown-provider' }),
    method: 'POST',
  })
  assert.equal(unknownProvRes.statusCode, 400)
  assert.equal(unknownProvRes.body, 'unknown provider')

  mockState.writeModelSelectionError = new Error('not in catalog')
  const badModelRes = await dispatch(handler, {
    body: JSON.stringify({ model: 'nope', provider: 'openai' }),
    method: 'POST',
  })
  assert.equal(badModelRes.statusCode, 400)
  assert.equal(badModelRes.body, 'model is not in this provider catalog')

  mockState.writeModelSelectionError = undefined
  const okRes = await dispatch(handler, {
    body: JSON.stringify({ model: 'gpt-6-sol', provider: 'openai' }),
    method: 'POST',
  })
  assert.equal(okRes.statusCode, 200)
  assert.deepEqual(okRes.json(), { ok: true })
  assert.deepEqual(mockState.modelSelections, [
    { id: 'gpt-6-sol', provider: 'openai' },
  ])
})

test('serveReports serves static files, content types, 404s, model selection, close, and listen errors', async t => {
  resetMocks()
  const siteDir = mkdtempSync(path.join(os.tmpdir(), 'serve-static-'))
  t.after(() => rmSync(siteDir, { force: true, recursive: true }))
  mkdirSync(path.join(siteDir, 'sub'), { recursive: true })
  writeFileSync(path.join(siteDir, 'index.html'), '<h1>Home</h1>')
  writeFileSync(path.join(siteDir, 'report.html'), '<h1>Report</h1>')
  writeFileSync(path.join(siteDir, 'app.js'), 'console.log(1)')
  writeFileSync(path.join(siteDir, 'styles.css'), 'body{}')
  writeFileSync(path.join(siteDir, 'data.json'), '{"a":1}')
  writeFileSync(path.join(siteDir, 'icon.svg'), '<svg/>')
  writeFileSync(path.join(siteDir, 'img.png'), 'png')
  writeFileSync(path.join(siteDir, 'notes.txt'), 'plain')

  const close = await reports.serveReports({
    indexName: 'index.html',
    port: 4310,
    root: siteDir,
  })
  const listener = mockState.lastListener!
  assert.ok(listener)
  assert.deepEqual(mockState.listenCalls, [{ host: '127.0.0.1', port: 4310 }])

  // Undefined req.url falls back to '/'
  const homeRes = await dispatch(listener, { url: undefined })
  assert.equal(homeRes.statusCode, 200)
  assert.equal(homeRes.headers['cache-control'], 'no-store')
  assert.equal(homeRes.headers['content-type'], 'text/html; charset=utf-8')
  assert.equal(homeRes.body, '<h1>Home</h1>')

  const extlessRes = await dispatch(listener, { url: '/report' })
  assert.equal(extlessRes.statusCode, 200)
  assert.equal(extlessRes.body, '<h1>Report</h1>')

  for (const [file, contentType] of [
    ['app.js', 'text/javascript; charset=utf-8'],
    ['styles.css', 'text/css; charset=utf-8'],
    ['data.json', 'application/json; charset=utf-8'],
    ['icon.svg', 'image/svg+xml'],
    ['img.png', 'image/png'],
    ['notes.txt', 'application/octet-stream'],
  ] as const) {
    const res = await dispatch(listener, { url: `/${file}` })
    assert.equal(res.statusCode, 200)
    assert.equal(res.headers['content-type'], contentType)
  }

  for (const missingPath of ['/missing.html', '/sub', '/%2e%2e/secret']) {
    const res = await dispatch(listener, { url: missingPath })
    assert.equal(res.statusCode, 404)
    assert.equal(res.body, 'not found')
  }

  const modelRes = await dispatch(listener, {
    body: JSON.stringify({ model: 'gpt-6-luna', provider: 'openai' }),
    method: 'POST',
    url: reports.MODEL_SELECT_PATH,
  })
  assert.equal(modelRes.statusCode, 200)
  assert.deepEqual(modelRes.json(), { ok: true })

  close()
  assert.equal(mockState.closeCalls, 1)

  mockState.listenError = new Error('EADDRINUSE')
  await assert.rejects(
    () =>
      reports.serveReports({
        indexName: 'index.html',
        port: 4310,
        root: siteDir,
      }),
    /EADDRINUSE/,
  )
})

test('serveReports /api/review-requests handles GET, auth, validation, roster loading, inventory, and persistence', async t => {
  resetMocks()
  const siteDir = mkdtempSync(path.join(os.tmpdir(), 'serve-review-'))
  t.after(() => rmSync(siteDir, { force: true, recursive: true }))
  t.after(() => rmSync(reviewReportDir, { force: true, recursive: true }))

  await reports.serveReports({
    indexName: 'index.html',
    port: 4310,
    root: siteDir,
  })
  const listener = mockState.lastListener!

  // Initial GET when files do not exist
  const initialGet = await dispatch(listener, {
    url: reports.REVIEW_REQUESTS_PATH,
  })
  assert.equal(initialGet.statusCode, 200)
  assert.equal(initialGet.headers['cache-control'], 'no-store')
  const initialBody = initialGet.json<{
    nonce: string
    requests: unknown[]
    reviewers: string[]
  }>()
  assert.match(initialBody.nonce, /^[0-9a-f]{64}$/)
  assert.deepEqual(initialBody.requests, [])
  assert.deepEqual(initialBody.reviewers, [])

  const nonce = initialBody.nonce
  const validHeaders = {
    host: 'vowen-reports.localhost',
    origin: 'https://vowen-reports.localhost',
    'x-review-nonce': nonce,
  }

  // readReviewRequests handles non-array JSON and filters invalid rows
  mkdirSync(reviewReportDir, { recursive: true })
  const reqFile = path.join(reviewReportDir, 'review-requests.json')
  writeFileSync(reqFile, JSON.stringify({ notAnArray: true }))
  const nonArrayGet = await dispatch(listener, {
    url: reports.REVIEW_REQUESTS_PATH,
  })
  assert.deepEqual(nonArrayGet.json<{ requests: unknown[] }>().requests, [])

  writeFileSync(
    reqFile,
    JSON.stringify([
      null,
      { id: 'bad' },
      {
        createdAt: '2026-01-01T00:00:00.000Z',
        id: '11111111-1111-1111-1111-111111111111',
        prNumber: 12,
        repository: 'example-org/repo',
        reviewer: 'developer-surfaces',
        reviewerType: 'team',
        status: 'failed',
      },
    ]),
  )
  const filteredGet = await dispatch(listener, {
    url: reports.REVIEW_REQUESTS_PATH,
  })
  const filteredBody = filteredGet.json<{
    requests: Array<{ id: string; status: string }>
  }>()
  assert.equal(filteredBody.requests.length, 1)
  assert.equal(filteredBody.requests[0]?.status, 'failed')

  // Method not allowed
  const putRes = await dispatch(listener, {
    method: 'PUT',
    url: reports.REVIEW_REQUESTS_PATH,
  })
  assert.equal(putRes.statusCode, 405)
  assert.equal(putRes.headers['allow'], 'GET, POST')

  // Origin / host checks
  for (const headers of [
    {},
    { host: 'vowen-reports.localhost', origin: 'not a valid url' },
    { host: 'other.localhost', origin: 'https://vowen-reports.localhost' },
    { host: 'evil.localhost', origin: 'https://evil.localhost' },
  ] as Array<Record<string, string>>) {
    const res = await dispatch(listener, {
      headers,
      method: 'POST',
      url: reports.REVIEW_REQUESTS_PATH,
    })
    assert.equal(res.statusCode, 403)
    assert.equal(res.body, 'same-origin request required')
  }

  // Nonce checks
  for (const badNonce of [undefined, 'short', '0'.repeat(64)]) {
    const headers: Record<string, string> = {
      host: 'vowen-reports.localhost',
      origin: 'https://vowen-reports.localhost',
    }
    if (badNonce !== undefined) {
      headers['x-review-nonce'] = badNonce
    }
    const res = await dispatch(listener, {
      headers,
      method: 'POST',
      url: reports.REVIEW_REQUESTS_PATH,
    })
    assert.equal(res.statusCode, 403)
    assert.equal(res.body, 'valid review nonce required')
  }

  // Body > MAX_BODY_BYTES
  const tooLargeRes = await dispatch(listener, {
    chunks: [
      Buffer.alloc(reports.MAX_BODY_BYTES + 1, 'x'),
      Buffer.from('extra'),
    ],
    headers: validHeaders,
    method: 'POST',
    url: reports.REVIEW_REQUESTS_PATH,
  })
  assert.equal(tooLargeRes.statusCode, 413)
  assert.equal(tooLargeRes.body, 'body too large')

  // Invalid JSON body
  const badJsonRes = await dispatch(listener, {
    body: '{invalid',
    headers: validHeaders,
    method: 'POST',
    url: reports.REVIEW_REQUESTS_PATH,
  })
  assert.equal(badJsonRes.statusCode, 400)
  assert.equal(badJsonRes.body, 'body must be JSON')

  // Non-object JSON body
  const nullBodyRes = await dispatch(listener, {
    body: 'null',
    headers: validHeaders,
    method: 'POST',
    url: reports.REVIEW_REQUESTS_PATH,
  })
  assert.equal(nullBodyRes.statusCode, 400)
  assert.equal(nullBodyRes.body, 'invalid review request fields')

  // Individual review request before reviewers are loaded -> 409
  const preRosterRes = await dispatch(listener, {
    body: JSON.stringify({
      id: '22222222-2222-2222-2222-222222222222',
      prNumber: 12,
      repository: 'example-org/repo',
      reviewer: 'alice',
      reviewerType: 'individual',
    }),
    headers: validHeaders,
    method: 'POST',
    url: reports.REVIEW_REQUESTS_PATH,
  })
  assert.equal(preRosterRes.statusCode, 409)
  assert.equal(
    preRosterRes.body,
    'load reviewers before requesting an individual',
  )

  // load-reviewers: failure -> cooldown -> empty stdout -> concurrent success -> cached hit
  let fakeNow = 1_000_000
  const nowMock = t.mock.method(Date, 'now', () => fakeNow)
  t.after(() => nowMock.mock.restore())

  mockState.isWin32 = true
  mockState.spawnHandler = () =>
    Promise.resolve({
      code: 1,
      process: {},
      signal: null,
      stderr: '',
      stdout: '',
    })
  const rosterFailRes = await dispatch(listener, {
    body: JSON.stringify({ action: 'load-reviewers' }),
    headers: validHeaders,
    method: 'POST',
    url: reports.REVIEW_REQUESTS_PATH,
  })
  assert.equal(rosterFailRes.statusCode, 503)
  assert.equal(rosterFailRes.body, 'reviewer roster unavailable')
  assert.equal(mockState.spawnCalls[0]?.options['shell'], true)

  fakeNow = 1_010_000
  const callsBeforeCooldown = mockState.spawnCalls.length
  const cooldownRes = await dispatch(listener, {
    body: JSON.stringify({ action: 'load-reviewers' }),
    headers: validHeaders,
    method: 'POST',
    url: reports.REVIEW_REQUESTS_PATH,
  })
  assert.equal(cooldownRes.statusCode, 503)
  assert.equal(mockState.spawnCalls.length, callsBeforeCooldown)

  fakeNow = 2_000_000
  mockState.spawnHandler = () =>
    Promise.resolve({
      code: 0,
      process: {},
      signal: null,
      stderr: '',
      stdout: undefined as unknown as string,
    })
  const emptyRosterRes = await dispatch(listener, {
    body: JSON.stringify({ action: 'load-reviewers' }),
    headers: validHeaders,
    method: 'POST',
    url: reports.REVIEW_REQUESTS_PATH,
  })
  assert.equal(emptyRosterRes.statusCode, 503)

  fakeNow = 3_000_000
  mockState.isWin32 = false
  let releaseSpawn!: (value: unknown) => void
  mockState.spawnHandler = () =>
    new Promise(resolve => {
      releaseSpawn = resolve
    })
  const firstRosterReq = dispatch(listener, {
    body: JSON.stringify({ action: 'load-reviewers' }),
    headers: validHeaders,
    method: 'POST',
    url: reports.REVIEW_REQUESTS_PATH,
  })
  const secondRosterReq = dispatch(listener, {
    body: JSON.stringify({ action: 'load-reviewers' }),
    headers: validHeaders,
    method: 'POST',
    url: reports.REVIEW_REQUESTS_PATH,
  })
  while (!releaseSpawn) {
    await new Promise(resolve => setTimeout(resolve, 2))
  }
  releaseSpawn({
    code: 0,
    process: {},
    signal: null,
    stderr: '',
    stdout: 'bob\nALICE\nbob\ninvalid login!\n',
  })
  const [rosterRes1, rosterRes2] = await Promise.all([
    firstRosterReq,
    secondRosterReq,
  ])
  assert.equal(rosterRes1.statusCode, 200)
  assert.equal(rosterRes2.statusCode, 200)
  assert.deepEqual(rosterRes1.json(), { reviewers: ['ALICE', 'bob'] })
  assert.deepEqual(rosterRes2.json(), { reviewers: ['ALICE', 'bob'] })

  const cachedRosterRes = await dispatch(listener, {
    body: JSON.stringify({ action: 'load-reviewers' }),
    headers: validHeaders,
    method: 'POST',
    url: reports.REVIEW_REQUESTS_PATH,
  })
  assert.equal(cachedRosterRes.statusCode, 200)
  assert.deepEqual(cachedRosterRes.json(), { reviewers: ['ALICE', 'bob'] })

  // GET after reviewerCache is populated includes cached logins
  const postCacheGet = await dispatch(listener, {
    url: reports.REVIEW_REQUESTS_PATH,
  })
  assert.deepEqual(postCacheGet.json<{ reviewers: string[] }>().reviewers, [
    'ALICE',
    'bob',
  ])

  // Reviewer validation: unknown individual and non-team name
  for (const payload of [
    {
      id: '22222222-2222-2222-2222-222222222222',
      prNumber: 12,
      repository: 'example-org/repo',
      reviewer: 'charlie',
      reviewerType: 'individual',
    },
    {
      id: '22222222-2222-2222-2222-222222222222',
      prNumber: 12,
      repository: 'example-org/repo',
      reviewer: 'other-team',
      reviewerType: 'team',
    },
  ]) {
    const res = await dispatch(listener, {
      body: JSON.stringify(payload),
      headers: validHeaders,
      method: 'POST',
      url: reports.REVIEW_REQUESTS_PATH,
    })
    assert.equal(res.statusCode, 400)
    assert.equal(res.body, 'reviewer must belong to developer-surfaces')
  }

  // Inventory missing -> 503
  const invMissingRes = await dispatch(listener, {
    body: JSON.stringify({
      id: '22222222-2222-2222-2222-222222222222',
      prNumber: 12,
      repository: 'example-org/repo',
      reviewer: 'developer-surfaces',
      reviewerType: 'team',
    }),
    headers: validHeaders,
    method: 'POST',
    url: reports.REVIEW_REQUESTS_PATH,
  })
  assert.equal(invMissingRes.statusCode, 503)
  assert.equal(invMissingRes.body, 'pull request inventory is unavailable')

  // Inventory null / PR missing -> 404
  const invFile = path.join(reviewReportDir, 'inventory.json')
  writeFileSync(invFile, 'null')
  const invNullRes = await dispatch(listener, {
    body: JSON.stringify({
      id: '22222222-2222-2222-2222-222222222222',
      prNumber: 12,
      repository: 'example-org/repo',
      reviewer: 'developer-surfaces',
      reviewerType: 'team',
    }),
    headers: validHeaders,
    method: 'POST',
    url: reports.REVIEW_REQUESTS_PATH,
  })
  assert.equal(invNullRes.statusCode, 404)
  assert.equal(invNullRes.body, 'pull request is not in the inventory')

  writeFileSync(
    invFile,
    JSON.stringify({
      rows: [null, { number: 12, repo: 'example-org/repo' }],
    }),
  )

  // Create team request (ignores prior failed request) -> 201
  const createTeamRes = await dispatch(listener, {
    body: JSON.stringify({
      id: '22222222-2222-2222-2222-222222222222',
      prNumber: 12,
      repository: 'example-org/repo',
      reviewer: 'developer-surfaces',
      reviewerType: 'team',
    }),
    headers: validHeaders,
    method: 'POST',
    url: reports.REVIEW_REQUESTS_PATH,
  })
  assert.equal(createTeamRes.statusCode, 201)
  const createdTeam = createTeamRes.json<{
    duplicate: boolean
    ok: boolean
    request: { reviewer: string; status: string }
  }>()
  assert.equal(createdTeam.ok, true)
  assert.equal(createdTeam.duplicate, false)
  assert.equal(createdTeam.request.status, 'queued')

  // Duplicate team request -> 200 duplicate: true
  const dupTeamRes = await dispatch(listener, {
    body: JSON.stringify({
      id: '33333333-3333-3333-3333-333333333333',
      prNumber: 12,
      repository: 'example-org/repo',
      reviewer: 'developer-surfaces',
      reviewerType: 'team',
    }),
    headers: validHeaders,
    method: 'POST',
    url: reports.REVIEW_REQUESTS_PATH,
  })
  assert.equal(dupTeamRes.statusCode, 200)
  assert.equal(dupTeamRes.json<{ duplicate: boolean }>().duplicate, true)

  // Create individual request (case-insensitive normalization) -> 201
  const createIndivRes = await dispatch(listener, {
    body: JSON.stringify({
      id: '44444444-4444-4444-4444-444444444444',
      prNumber: 12,
      repository: 'example-org/repo',
      reviewer: 'alice',
      reviewerType: 'individual',
    }),
    headers: validHeaders,
    method: 'POST',
    url: reports.REVIEW_REQUESTS_PATH,
  })
  assert.equal(createIndivRes.statusCode, 201)
  assert.equal(
    createIndivRes.json<{ request: { reviewer: string } }>().request.reviewer,
    'ALICE',
  )

  // Write failure when target path is a directory -> 500
  rmSync(reqFile, { force: true, recursive: true })
  mkdirSync(reqFile, { recursive: true })
  const writeFailRes = await dispatch(listener, {
    body: JSON.stringify({
      id: '55555555-5555-5555-5555-555555555555',
      prNumber: 12,
      repository: 'example-org/repo',
      reviewer: 'bob',
      reviewerType: 'individual',
    }),
    headers: validHeaders,
    method: 'POST',
    url: reports.REVIEW_REQUESTS_PATH,
  })
  assert.equal(writeFailRes.statusCode, 500)
  assert.equal(writeFailRes.body, 'could not save review request')
})

test('registerRoute checks portless binary and spawn status', async () => {
  resetMocks()

  mockState.whichBin = undefined
  assert.equal(await reports.registerRoute(), false)

  mockState.whichBin = '/tmp/bin/portless'
  mockState.spawnHandler = () =>
    Promise.resolve({
      code: 0,
      process: {},
      signal: null,
      stderr: '',
      stdout: '',
    })
  assert.equal(await reports.registerRoute(), true)
  assert.equal(mockState.spawnCalls.length, 1)
  assert.equal(mockState.spawnCalls[0]?.command, '/tmp/bin/portless')
  assert.deepEqual(mockState.spawnCalls[0]?.args, [
    'alias',
    'vowen-reports',
    String(mockState.allocatedPort),
    '--force',
  ])

  mockState.spawnHandler = () => Promise.reject(new Error('alias failed'))
  assert.equal(await reports.registerRoute(), false)
})

test('isServerUp checks connect, error, and timeout outcomes', async () => {
  resetMocks()

  mockState.netMode = 'up'
  assert.equal(await reports.isServerUp(4310), true)
  assert.deepEqual(mockState.netConnectTargets, [
    { host: '127.0.0.1', port: 4310 },
  ])

  mockState.netMode = 'down'
  assert.equal(await reports.isServerUp(4310), false)

  mockState.netMode = 'timeout'
  assert.equal(await reports.isServerUp(4310), false)
})

test('ensureReportsServer handles already-up, spawn failure, delayed start, and timeout', async () => {
  resetMocks()

  mockState.netMode = 'up'
  assert.equal(await reports.ensureReportsServer(), true)
  assert.equal(mockState.spawnCalls.length, 0)

  mockState.netMode = 'down'
  mockState.spawnHandler = () => {
    throw new Error('spawn failed')
  }
  assert.equal(await reports.ensureReportsServer(), false)

  mockState.netSequence = [false, false, true]
  mockState.spawnHandler = () => {
    const p = Promise.reject(new Error('detached exit'))
    return Object.assign(p, { process: undefined })
  }
  assert.equal(await reports.ensureReportsServer(), true)
  assert.deepEqual(mockState.sleeps, [reports.SERVER_START_POLL_MS])

  mockState.sleeps = []
  mockState.netSequence = []
  mockState.netMode = 'down'
  mockState.spawnHandler = () => {
    const p = Promise.resolve({ code: 0, signal: null, stderr: '', stdout: '' })
    return Object.assign(p, { process: { unref: () => {} } })
  }
  assert.equal(await reports.ensureReportsServer(), false)
  assert.equal(mockState.sleeps.length, reports.SERVER_START_ATTEMPTS)
})

test('main handles --print-url, listen failure, missing portless, and full route registration', async () => {
  resetMocks()

  mockState.scriptArgs = ['--print-url']
  assert.equal(await reports.main(), 0)
  assert.deepEqual(mockState.logs, [
    { level: 'log', message: 'https://vowen-reports.localhost/' },
  ])

  mockState.logs = []
  mockState.scriptArgs = ['--index', 'custom/index.html']
  mockState.listenError = new Error('EADDRINUSE')
  assert.equal(await reports.main(), 1)
  assert.equal(mockState.logs[0]?.level, 'fail')
  assert.match(
    mockState.logs[0]?.message ?? '',
    /Could not start the reports server: EADDRINUSE/,
  )

  mockState.listenError = undefined
  mockState.logs = []
  mockState.scriptArgs = []
  mockState.whichBin = undefined
  assert.equal(await reports.main(), 0)
  assert.equal(mockState.logs[0]?.level, 'warn')
  assert.match(mockState.logs[0]?.message ?? '', /portless did not register/)

  mockState.logs = []
  mockState.whichBin = '/tmp/bin/portless'
  mockState.spawnHandler = () =>
    Promise.resolve({
      code: 0,
      process: {},
      signal: null,
      stderr: '',
      stdout: '',
    })
  assert.equal(await reports.main(), 0)
  assert.equal(mockState.logs[0]?.level, 'success')
  assert.match(
    mockState.logs[0]?.message ?? '',
    /Serving vowen reports at https:\/\/vowen-reports\.localhost\//,
  )
})

test('SCRIPT_META and CLI entrypoint support --describe, --help, and reviewer cache preloads', t => {
  assert.equal(reports.SCRIPT_META.json, 'result')
  assert.match(reports.SCRIPT_META.describe, /portless URL/)
  assert.match(reports.SCRIPT_META.help, /--print-url/)

  const dir = mkdtempSync(path.join(os.tmpdir(), 'serve-reports-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const describeRun = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as { name: string }
  assert.equal(manifest.name, 'reports.mts')

  const helpRun = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /--index NAME/)

  const childReportsRoot = path.join(dir, 'reports')
  const childReviewDir = path.join(
    childReportsRoot,
    'pr-inventory',
    'example-org',
  )
  mkdirSync(childReviewDir, { recursive: true })
  const pathMockPath = path.join(dir, 'report-path-mock.mjs')
  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    pathMockPath,
    `export * from ${JSON.stringify(scriptUrl('spend/report/path.mts'))}
export function vowenReportsRoot() {
  return ${JSON.stringify(childReportsRoot)}
}
`,
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const target = ${JSON.stringify(SCRIPT_URL)}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === target && specifier === '../spend/report/path.mts') {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(pathMockPath).href)} }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const reviewerCacheFile = path.join(childReviewDir, 'reviewers.json')
  writeFileSync(reviewerCacheFile, JSON.stringify({ logins: ['bad login!'] }))
  const invalidCacheRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH, '--print-url'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(invalidCacheRun.status, 0, invalidCacheRun.stderr)

  writeFileSync(
    reviewerCacheFile,
    JSON.stringify({ logins: ['alice', 'bob-1'] }),
  )
  const validCacheRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH, '--print-url'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(validCacheRun.status, 0, validCacheRun.stderr)
  assert.match(validCacheRun.stdout, /https:\/\/vowen-reports\.localhost/)
})
