import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SCRIPTS_DIR = fileURLToPath(
  new URL('../../../../.vowen/scripts', import.meta.url),
)
const TARGET_PATH = path.join(SCRIPTS_DIR, 'sync', 'inline-action-pins.mts')
const TARGET_URL = pathToFileURL(TARGET_PATH).href
const ACTION_PORT_MAP_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'github', 'action-port-map.mts'),
).href
const MOCK_QUERY = '?inline-action-pins-test-mock=1'
const MOCK_KEY = Symbol.for('vowen.test.inlineActionPinsMocks')

interface SpawnSyncMockResult {
  status: number | null
  stdout?: string | Buffer | null | undefined
  stderr?: string | Buffer | null | undefined
}

interface LogEntry {
  level: 'error' | 'fail' | 'info' | 'log' | 'warn'
  message: string
}

interface CompositePortEntry {
  upstream: string
  portedAt: string
  portedSha?: string | undefined
}

interface MockState {
  logs: LogEntry[]
  spawnSync?:
    | ((
        command: string,
        args: readonly string[],
        options: Record<string, unknown>,
      ) => SpawnSyncMockResult)
    | undefined
  scriptStdio?: ((stdio: unknown) => unknown) | undefined
  compositeActionPorts?:
    | Readonly<Record<string, readonly CompositePortEntry[]>>
    | undefined
}

const mockState: MockState = {
  logs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const MOCK_SPECIFIERS = new Map<string, string>([
  [
    '../process/child-process.mts',
    `
const state = globalThis[Symbol.for('vowen.test.inlineActionPinsMocks')]
export function spawnSync(command, args = [], options = {}) {
  if (!state.spawnSync) {
    throw new Error('Unexpected unmocked spawnSync: ' + command + ' ' + args.join(' '))
  }
  return state.spawnSync(command, args, options)
}
`,
  ],
  [
    '../process/script-output.mts',
    `
const state = globalThis[Symbol.for('vowen.test.inlineActionPinsMocks')]
export function getScriptLogger() {
  return {
    info: message => state.logs.push({ level: 'info', message }),
    log: message => state.logs.push({ level: 'log', message }),
    warn: message => state.logs.push({ level: 'warn', message }),
    error: message => state.logs.push({ level: 'error', message }),
    fail: message => state.logs.push({ level: 'fail', message }),
  }
}
export function scriptStdio(stdio) {
  return state.scriptStdio ? state.scriptStdio(stdio) : stdio
}
`,
  ],
  [
    '../github/action-port-map.mts',
    `
import * as real from ${JSON.stringify(ACTION_PORT_MAP_URL)}
const state = globalThis[Symbol.for('vowen.test.inlineActionPinsMocks')]
export const splitSlug = real.splitSlug
export const COMPOSITE_ACTION_PORTS = new Proxy(real.COMPOSITE_ACTION_PORTS, {
  get(target, prop) {
    const map = state.compositeActionPorts ?? target
    return Reflect.get(map, prop, map)
  },
  ownKeys(target) {
    const map = state.compositeActionPorts ?? target
    return Reflect.ownKeys(map)
  },
  getOwnPropertyDescriptor(target, prop) {
    const map = state.compositeActionPorts ?? target
    return Reflect.getOwnPropertyDescriptor(map, prop)
  },
})
`,
  ],
])

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL && MOCK_SPECIFIERS.has(specifier)) {
      const resolved = nextResolve(specifier, context)
      return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url.endsWith(MOCK_QUERY)) {
      const cleanUrl = url.slice(0, -MOCK_QUERY.length)
      for (const [specifier, source] of MOCK_SPECIFIERS) {
        const expected = pathToFileURL(
          path.resolve(path.dirname(TARGET_PATH), specifier),
        ).href
        if (cleanUrl === expected) {
          return {
            format: 'module',
            shortCircuit: true,
            source,
          }
        }
      }
    }
    return nextLoad(url, context)
  },
})

const mod =
  await import('../../../../.vowen/scripts/sync/inline-action-pins.mts')
const { classifyPortPin, fetchLatestReleaseTag, main } = mod

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetState(t: test.TestContext): void {
  mockState.logs.length = 0
  mockState.spawnSync = undefined
  mockState.scriptStdio = undefined
  mockState.compositeActionPorts = undefined
  const originalArgv = process.argv
  t.after(() => {
    process.argv = originalArgv
  })
}

test('fetchLatestReleaseTag returns trimmed tag and passes gh api args', t => {
  resetState(t)
  let capturedCmd = ''
  let capturedArgs: readonly string[] = []
  let capturedOptions: Record<string, unknown> = {}

  mockState.spawnSync = (cmd, args, options) => {
    capturedCmd = cmd
    capturedArgs = args
    capturedOptions = options
    return { status: 0, stdout: '  v3.2.1\n' }
  }

  assert.equal(fetchLatestReleaseTag('actions/checkout'), 'v3.2.1')
  assert.equal(capturedCmd, 'gh')
  assert.deepEqual(capturedArgs, [
    'api',
    'repos/actions/checkout/releases/latest',
    '--jq',
    '.tag_name',
  ])
  assert.equal(capturedOptions['stdioString'], true)
})

test('fetchLatestReleaseTag returns undefined on HTTP 404 and classifies failures', t => {
  resetState(t)

  mockState.spawnSync = () => ({ status: 1, stderr: 'gh: HTTP 404 Not Found' })
  assert.equal(fetchLatestReleaseTag('owner/missing'), undefined)

  const cases: Array<{
    stderr: string | Buffer | undefined
    status: number | null
    expected: RegExp
  }> = [
    {
      stderr: 'HTTP 401 Unauthorized',
      status: 1,
      expected: /authentication failure \(exit 1\)/,
    },
    {
      stderr: 'run gh auth login first',
      status: 1,
      expected: /authentication failure \(exit 1\)/,
    },
    {
      stderr: 'set GH_TOKEN',
      status: 1,
      expected: /authentication failure \(exit 1\)/,
    },
    {
      stderr: 'HTTP 403 Forbidden',
      status: 1,
      expected: /authorization failure \(exit 1\)/,
    },
    {
      stderr: 'HTTP 429 Too Many Requests',
      status: 1,
      expected: /rate limit failure \(exit 1\)/,
    },
    {
      stderr: 'x509: certificate signed by unknown authority',
      status: 1,
      expected: /TLS failure \(exit 1\)/,
    },
    {
      stderr: undefined,
      status: null,
      expected: /transport failure \(exit unknown\)/,
    },
    {
      stderr: Buffer.from('raw bytes'),
      status: 2,
      expected: /transport failure \(exit 2\)/,
    },
  ]

  for (const c of cases) {
    mockState.spawnSync = () => ({ status: c.status, stderr: c.stderr })
    assert.throws(() => fetchLatestReleaseTag('owner/repo'), c.expected)
  }
})

test('fetchLatestReleaseTag throws on empty, null, or non-string stdout', t => {
  resetState(t)

  for (const stdout of ['', '   \n', 'null\n', null]) {
    mockState.spawnSync = () => ({ status: 0, stdout })
    assert.throws(
      () => fetchLatestReleaseTag('owner/repo'),
      /invalid tag response/,
    )
  }
})

test('classifyPortPin distinguishes branch, unknown, current, and behind', () => {
  assert.equal(
    classifyPortPin(
      {
        upstream: 'actions/toolkit',
        portedAt: 'main',
        portedSha: 'abc1234',
      },
      undefined,
    ),
    'branch',
  )
  assert.equal(
    classifyPortPin({ upstream: 'owner/repo', portedAt: 'v1.0.0' }, undefined),
    'unknown',
  )
  assert.equal(
    classifyPortPin({ upstream: 'owner/repo', portedAt: 'v1.0.0' }, 'v1.0.0'),
    'current',
  )
  assert.equal(
    classifyPortPin({ upstream: 'owner/repo', portedAt: 'v1.0.0' }, 'v1.1.0'),
    'behind',
  )
})

test('main reports all verdicts and respects --strict for behind and unknown pins', async t => {
  resetState(t)
  mockState.compositeActionPorts = {
    empty: [],
    'invalid-slug': [{ upstream: 'not-a-slug', portedAt: 'v1.0.0' }],
    'branch-port': [
      { upstream: 'actions/toolkit', portedAt: 'main', portedSha: 'deadbeef' },
    ],
    'current-port': [{ upstream: 'owner/current', portedAt: 'v1.0.0' }],
    'behind-port': [{ upstream: 'owner/behind', portedAt: 'v1.0.0' }],
    'not-found-port': [{ upstream: 'owner/notfound', portedAt: 'v1.0.0' }],
    'error-throw-port': [{ upstream: 'owner/errthrow', portedAt: 'v1.0.0' }],
    'non-error-throw-port': [
      { upstream: 'owner/nonerrthrow', portedAt: 'v1.0.0' },
    ],
  }

  mockState.spawnSync = (_cmd, args) => {
    const endpoint = args[1] ?? ''
    if (endpoint === 'repos/owner/current/releases/latest') {
      return { status: 0, stdout: 'v1.0.0\n' }
    }
    if (endpoint === 'repos/owner/behind/releases/latest') {
      return { status: 0, stdout: 'v2.0.0\n' }
    }
    if (endpoint === 'repos/owner/notfound/releases/latest') {
      return { status: 1, stderr: 'HTTP 404' }
    }
    if (endpoint === 'repos/owner/errthrow/releases/latest') {
      return { status: 1, stderr: 'HTTP 403' }
    }
    if (endpoint === 'repos/owner/nonerrthrow/releases/latest') {
      // eslint-disable-next-line no-throw-literal -- exercise non-Error catch path
      throw 'raw string failure'
    }
    throw new Error(`Unexpected endpoint: ${endpoint}`)
  }

  process.argv = ['node', TARGET_PATH]
  assert.equal(await main(), 0)
  assert.ok(
    mockState.logs.some(
      e =>
        e.level === 'log' &&
        e.message.includes('branch-port -> actions/toolkit: branch pin'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      e =>
        e.level === 'log' &&
        e.message.includes('current-port -> owner/current: current at v1.0.0.'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      e =>
        e.level === 'fail' &&
        e.message.includes('behind-port -> owner/behind: BEHIND'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      e =>
        e.level === 'warn' &&
        e.message.includes(
          'not-found-port -> owner/notfound: latest release unavailable',
        ),
    ),
  )
  assert.ok(
    mockState.logs.some(
      e =>
        e.level === 'warn' &&
        e.message.includes(
          'error-throw-port -> owner/errthrow: Release lookup failed',
        ),
    ),
  )
  assert.ok(
    mockState.logs.some(
      e =>
        e.level === 'warn' &&
        e.message.includes(
          'non-error-throw-port -> owner/nonerrthrow: release lookup failed',
        ),
    ),
  )
  assert.ok(
    mockState.logs.some(
      e =>
        e.level === 'error' &&
        e.message.includes('1 port(s) behind their upstream.'),
    ),
  )

  process.argv = ['node', TARGET_PATH, '--strict']
  assert.equal(await main(), 1)
})

test('main returns 1 in --strict mode when only unknown pins exist, and 0 when clean', async t => {
  resetState(t)
  mockState.compositeActionPorts = {
    'not-found-port': [{ upstream: 'owner/notfound', portedAt: 'v1.0.0' }],
  }
  mockState.spawnSync = () => ({ status: 1, stderr: 'HTTP 404' })

  process.argv = ['node', TARGET_PATH, '--strict']
  assert.equal(await main(), 1)

  mockState.compositeActionPorts = {
    'current-port': [{ upstream: 'owner/current', portedAt: 'v1.0.0' }],
  }
  mockState.spawnSync = () => ({ status: 0, stdout: 'v1.0.0\n' })
  assert.equal(await main(), 0)
})

test('inline-action-pins CLI handles --describe --json, --help, and --strict via isMainModule', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'inline-action-pins-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const hookPath = path.join(dir, 'hooks.mjs')
  const childProcessUrl = pathToFileURL(
    path.join(SCRIPTS_DIR, 'process', 'child-process.mts'),
  ).href
  writeFileSync(
    hookPath,
    `import { registerHooks } from 'node:module'

const TARGET_URL = ${JSON.stringify(TARGET_URL)}
const ACTION_PORT_MAP_URL = ${JSON.stringify(ACTION_PORT_MAP_URL)}
const CHILD_PROCESS_URL = ${JSON.stringify(childProcessUrl)}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL === TARGET_URL &&
      (specifier === '../github/action-port-map.mts' ||
        specifier === '../process/child-process.mts')
    ) {
      const resolved = nextResolve(specifier, context)
      return { ...resolved, url: resolved.url + '?cli-mock=1' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === ACTION_PORT_MAP_URL + '?cli-mock=1') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export function splitSlug(s) {
            const i = s.indexOf('/')
            return i > 0 ? { owner: s.slice(0, i), repo: s.slice(i + 1) } : undefined
          }
          export const COMPOSITE_ACTION_PORTS = {
            demo: [{ upstream: 'owner/demo', portedAt: 'v1.0.0' }]
          }
        \`,
      }
    }
    if (url === CHILD_PROCESS_URL + '?cli-mock=1') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`export function spawnSync() { return { status: 0, stdout: 'v1.0.0\\\\n', stderr: '' } }\`,
      }
    }
    return nextLoad(url, context)
  },
})
`,
  )

  const runCli = (args: string[]) => {
    const env = { ...process.env }
    delete env['NODE_COMPILE_CACHE']
    return nodeSpawnSync(
      process.execPath,
      ['--import', hookPath, TARGET_PATH, ...args],
      { cwd: dir, encoding: 'utf8', env },
    )
  }

  const described = runCli(['--describe', '--json'])
  assert.equal(described.status, 0, described.stderr)
  const meta = JSON.parse(described.stdout) as {
    description: string
    name: string
  }
  assert.equal(meta.name, 'inline-action-pins.mts')
  assert.match(meta.description, /inline-action port pins/)

  const helped = runCli(['--help'])
  assert.equal(helped.status, 0, helped.stderr)
  assert.match(
    helped.stdout,
    /Usage: node \.vowen\/scripts\/sync\/inline-action-pins\.mts/,
  )

  const checked = runCli(['--strict'])
  assert.equal(checked.status, 0, checked.stderr)
  assert.match(checked.stdout, /demo -> owner\/demo: current at v1\.0\.0/)
})
