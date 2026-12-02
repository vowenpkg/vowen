import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const CLI_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/team-activity/cli.mts', import.meta.url),
)

interface LogCall {
  level: 'error' | 'fail' | 'info' | 'log' | 'warn'
  message: string
}

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface CliMockState {
  heartbeat: { reason: string; stamped: boolean }
  logs: LogCall[]
  spawnCalls: SpawnCall[]
  spawnResponder: (args: readonly string[]) => {
    status: number
    stdout: string
  }
}

const MOCK_KEY = Symbol.for('vowen.test.teamActivityCliMocks')
const mockState: CliMockState = {
  heartbeat: { reason: 'stamp refreshed (was absent)', stamped: true },
  logs: [],
  spawnCalls: [],
  spawnResponder: () => ({ status: 0, stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:ta-cli-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.teamActivityCliMocks')]
          export function spawnSync(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            const res = state.spawnResponder(args)
            return { status: res.status, stdout: res.stdout, stderr: '' }
          }
        `,
      }
    }
    if (url === 'mock:ta-cli-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.teamActivityCliMocks')]
          export function getScriptArgs() { return [] }
          export function getScriptLogger() {
            return {
              info: message => state.logs.push({ level: 'info', message }),
              log: message => state.logs.push({ level: 'log', message }),
              warn: message => state.logs.push({ level: 'warn', message }),
              error: message => state.logs.push({ level: 'error', message }),
              fail: message => state.logs.push({ level: 'fail', message }),
            }
          }
        `,
      }
    }
    if (url === 'mock:ta-cli-heartbeat') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.teamActivityCliMocks')]
          export function refreshGhHeartbeat() {
            return state.heartbeat
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/team-activity/cli.mts')) {
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:ta-cli-child-process' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:ta-cli-script-output' }
      }
      if (specifier === '../gh-heartbeat.mts') {
        return { shortCircuit: true, url: 'mock:ta-cli-heartbeat' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { main, makeGhRunner, parseArgv } =
  await import('../../../../.vowen/scripts/team-activity/cli.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

test('parseArgv parses explicit subcommands, implicit scan, and --quiet', () => {
  assert.deepEqual(parseArgv([]), {
    command: 'scan',
    configPath: undefined,
    quiet: false,
  })
  assert.deepEqual(parseArgv(['scan', 'watch.json', '--quiet']), {
    command: 'scan',
    configPath: 'watch.json',
    quiet: true,
  })
  assert.deepEqual(parseArgv(['init', 'watch.json']), {
    command: 'init',
    configPath: 'watch.json',
    quiet: false,
  })
  assert.deepEqual(parseArgv(['render', 'watch.json']), {
    command: 'render',
    configPath: 'watch.json',
    quiet: false,
  })
  assert.deepEqual(parseArgv(['--quiet', 'watch.json']), {
    command: 'scan',
    configPath: 'watch.json',
    quiet: true,
  })
})

test('makeGhRunner invokes gh with cwd and returns stdout on exit 0 or undefined on non-zero', () => {
  mockState.spawnCalls.length = 0
  mockState.spawnResponder = () => ({ status: 0, stdout: 'ok\n' })
  const runner = makeGhRunner('/tmp/repo')
  assert.equal(runner(['api', 'user']), 'ok\n')
  assert.deepEqual(mockState.spawnCalls, [
    {
      args: ['api', 'user'],
      command: 'gh',
      options: { cwd: '/tmp/repo', stdio: 'pipe' },
    },
  ])

  mockState.spawnResponder = () => ({ status: 1, stdout: 'err' })
  assert.equal(runner(['api', 'user']), undefined)
})

test('main fails loud on unimplemented subcommand, missing config path, bad config, and failed heartbeat', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'team-activity-cli-err-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  mockState.logs.length = 0
  assert.equal(main(['init', 'watch.json']), 1)
  assert.equal(mockState.logs[0]?.level, 'fail')
  assert.match(
    mockState.logs[0]?.message ?? '',
    /command 'init' is not available yet/,
  )

  mockState.logs.length = 0
  assert.equal(main(['scan']), 1)
  assert.equal(mockState.logs[0]?.level, 'fail')
  assert.match(mockState.logs[0]?.message ?? '', /no config path/)

  mockState.logs.length = 0
  assert.equal(main([path.join(dir, 'missing.json')]), 1)
  assert.equal(mockState.logs[0]?.level, 'fail')
  assert.match(
    mockState.logs[0]?.message ?? '',
    /team-activity config unreadable/,
  )

  const configPath = path.join(dir, 'watch.json')
  writeFileSync(
    configPath,
    JSON.stringify({ name: 'watch', org: 'acme', selfLogin: 'alice' }),
    'utf8',
  )
  mockState.heartbeat = { reason: 'gh token probe failed', stamped: false }
  mockState.logs.length = 0
  assert.equal(main([configPath]), 1)
  assert.equal(mockState.logs[0]?.level, 'fail')
  assert.match(mockState.logs[0]?.message ?? '', /gh token probe failed/)
})

test('main runs scan, writes state, and handles quiet vs non-quiet and changed vs all-quiet reports', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'team-activity-cli-ok-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const configPath = path.join(dir, 'watch.json')
  writeFileSync(
    configPath,
    JSON.stringify({
      includeIssues: false,
      name: 'watch',
      org: 'acme',
      repos: ['acme/web'],
      selfLogin: 'alice',
    }),
    'utf8',
  )

  mockState.heartbeat = { reason: 'stamp refreshed', stamped: true }

  // 1. All quiet, non-quiet mode -> prints full quiet summary
  mockState.spawnResponder = () => ({ status: 0, stdout: '' })
  mockState.logs.length = 0
  assert.equal(main(['scan', configPath]), 0)
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]?.level, 'log')
  assert.match(mockState.logs[0]?.message ?? '', /^SCAN: all quiet —/)

  const statePath = `${configPath}.state.json`
  assert.equal(existsSync(statePath), true)
  const writtenState = JSON.parse(readFileSync(statePath, 'utf8')) as {
    scannedAt: string
  }
  assert.ok(writtenState.scannedAt.length > 0)

  // 2. All quiet, --quiet mode -> prints only headline before ' — '
  mockState.logs.length = 0
  assert.equal(main(['scan', configPath, '--quiet']), 0)
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]?.message, 'SCAN: all quiet')

  // 3. Scan changed, --quiet mode -> still prints full CHANGES report
  mockState.spawnResponder = args => {
    if (args[0] === 'api' && args[2] === 'GET') {
      return {
        status: 0,
        stdout: JSON.stringify({
          createdAt: '2026-01-01T00:00:00Z',
          draft: false,
          isPr: true,
          labels: [],
          login: 'bob',
          number: 9,
          repo: 'acme/web',
          title: 'Needs review',
          updatedAt: '2026-01-01T00:00:00Z',
          url: 'https://github.com/acme/web/pull/9',
        }),
      }
    }
    if (args[0] === 'pr' && args[1] === 'view') {
      return {
        status: 0,
        stdout: JSON.stringify({
          commenters: [],
          decision: 'REVIEW_REQUIRED',
          reviewers: [],
        }),
      }
    }
    return { status: 0, stdout: '' }
  }
  mockState.logs.length = 0
  assert.equal(main(['scan', configPath, '--quiet']), 0)
  assert.equal(mockState.logs.length, 1)
  assert.match(
    mockState.logs[0]?.message ?? '',
    /^SCAN: CHANGES\n- needs review: acme\/web#9/,
  )
})

test('CLI entrypoint executes runMain when invoked as main module', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'team-activity-cli-sub-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const configPath = path.join(dir, 'watch.json')
  writeFileSync(
    configPath,
    JSON.stringify({
      includeIssues: false,
      name: 'watch',
      org: 'acme',
      repos: ['acme/web'],
      selfLogin: 'alice',
    }),
    'utf8',
  )

  const childMock = path.join(dir, 'child.mjs')
  const heartbeatMock = path.join(dir, 'heartbeat.mjs')
  const preload = path.join(dir, 'preload.mjs')

  writeFileSync(
    childMock,
    `export function spawnSync() { return { status: 0, stdout: '', stderr: '' } }\n`,
  )
  writeFileSync(
    heartbeatMock,
    `export function refreshGhHeartbeat() { return { stamped: true, reason: 'ok' } }\n`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/.vowen/scripts/team-activity/cli.mts')) {
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(childMock).href)} }
      }
      if (specifier === '../gh-heartbeat.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(heartbeatMock).href)} }
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const describeResult = nodeSpawnSync(
    process.execPath,
    [CLI_PATH, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeResult.status, 0, describeResult.stderr)
  assert.match(describeResult.stdout, /scans configured repos/)

  const scanResult = nodeSpawnSync(
    process.execPath,
    ['--import', preload, CLI_PATH, 'scan', configPath, '--quiet'],
    { encoding: 'utf8' },
  )
  assert.equal(scanResult.status, 0, scanResult.stderr)
  assert.equal(scanResult.stdout.trim(), 'SCAN: all quiet')
})
