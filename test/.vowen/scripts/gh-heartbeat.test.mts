import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../.vowen/scripts/gh-heartbeat.mts', import.meta.url),
)

interface LogCall {
  level: 'error' | 'fail' | 'info' | 'log' | 'success' | 'warn'
  message: string
}

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface HeartbeatMockState {
  logs: LogCall[]
  spawnCalls: SpawnCall[]
  spawnStatus: number
}

const MOCK_KEY = Symbol.for('vowen.test.ghHeartbeatMocks')
const mockState: HeartbeatMockState = {
  logs: [],
  spawnCalls: [],
  spawnStatus: 0,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:gh-heartbeat-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghHeartbeatMocks')]
          export function spawnSync(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return { status: state.spawnStatus, stdout: '', stderr: '' }
          }
        `,
      }
    }
    if (url === 'mock:gh-heartbeat-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghHeartbeatMocks')]
          export function getScriptLogger() {
            return {
              info: message => state.logs.push({ level: 'info', message }),
              log: message => state.logs.push({ level: 'log', message }),
              warn: message => state.logs.push({ level: 'warn', message }),
              error: message => state.logs.push({ level: 'error', message }),
              fail: message => state.logs.push({ level: 'fail', message }),
              success: message => state.logs.push({ level: 'success', message }),
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/gh-heartbeat.mts')) {
      if (specifier === './process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:gh-heartbeat-child-process' }
      }
      if (specifier === './process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:gh-heartbeat-script-output' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { heartbeatStampPath, main, probeGhToken, refreshGhHeartbeat } =
  await import('../../../.vowen/scripts/gh-heartbeat.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

test('heartbeatStampPath resolves under .claude/gh-token-issued-at', () => {
  const home = path.join(os.tmpdir(), 'example-home')
  assert.equal(
    heartbeatStampPath(home),
    path.join(home, '.claude', 'gh-token-issued-at'),
  )
})

test('probeGhToken invokes gh api user and checks exit status', () => {
  mockState.spawnCalls.length = 0
  mockState.spawnStatus = 0
  assert.equal(probeGhToken(), true)
  assert.deepEqual(mockState.spawnCalls, [
    {
      command: 'gh',
      args: ['api', 'user', '--jq', '.login'],
      options: { stdio: 'pipe', timeout: 5000 },
    },
  ])

  mockState.spawnStatus = 1
  assert.equal(probeGhToken(), false)
})

test('refreshGhHeartbeat refuses to stamp when probe fails', t => {
  const homeDir = mkdtempSync(path.join(os.tmpdir(), 'gh-hb-fail-'))
  t.after(() => rmSync(homeDir, { recursive: true, force: true }))

  const result = refreshGhHeartbeat({ homeDir, probe: () => false })
  assert.equal(result.stamped, false)
  assert.match(result.reason, /gh token probe failed — not stamping/)
  assert.equal(existsSync(heartbeatStampPath(homeDir)), false)
})

test('refreshGhHeartbeat creates stamp when absent and reports age when present', t => {
  const homeDir = mkdtempSync(path.join(os.tmpdir(), 'gh-hb-stamp-'))
  t.after(() => rmSync(homeDir, { recursive: true, force: true }))

  const first = refreshGhHeartbeat({ homeDir, probe: () => true })
  assert.equal(first.stamped, true)
  assert.equal(first.reason, 'stamp refreshed (was absent)')

  const stampFile = heartbeatStampPath(homeDir)
  assert.equal(existsSync(stampFile), true)
  const written = Number(readFileSync(stampFile, 'utf8'))
  assert.ok(Number.isFinite(written) && written > 0)

  // Pre-existing stamp 5 minutes ago, locked read-only (0o444) to exercise mirror-lock lift.
  const fiveMinAgo = Date.now() - 5 * 60_000
  writeFileSync(stampFile, String(fiveMinAgo), 'utf8')
  chmodSync(stampFile, 0o444)
  t.after(() => {
    if (existsSync(stampFile)) {
      chmodSync(stampFile, 0o644)
    }
  })

  const second = refreshGhHeartbeat({ homeDir, probe: () => true })
  assert.equal(second.stamped, true)
  assert.equal(second.reason, 'stamp refreshed (was 5min old)')
  assert.equal(statSync(stampFile).mode & 0o777, 0o444)

  // Corrupt/non-numeric prior stamp falls back to 'absent'.
  chmodSync(stampFile, 0o644)
  writeFileSync(stampFile, 'not-a-timestamp', 'utf8')
  const third = refreshGhHeartbeat({ homeDir, probe: () => true })
  assert.equal(third.stamped, true)
  assert.equal(third.reason, 'stamp refreshed (was absent)')
})

test('refreshGhHeartbeat defaults homeDir to os.homedir() and probe to probeGhToken', t => {
  const fakeHome = mkdtempSync(path.join(os.tmpdir(), 'gh-hb-defaults-'))
  t.after(() => rmSync(fakeHome, { recursive: true, force: true }))

  t.mock.method(os, 'homedir', () => fakeHome)
  mockState.spawnCalls.length = 0
  mockState.spawnStatus = 0

  const result = refreshGhHeartbeat()
  assert.equal(result.stamped, true)
  assert.equal(result.reason, 'stamp refreshed (was absent)')
  assert.equal(existsSync(heartbeatStampPath(fakeHome)), true)
  assert.equal(mockState.spawnCalls.length, 1)
})

test('main handles failure, normal success, and --quiet success', t => {
  const fakeHome = mkdtempSync(path.join(os.tmpdir(), 'gh-hb-main-'))
  t.after(() => rmSync(fakeHome, { recursive: true, force: true }))
  t.mock.method(os, 'homedir', () => fakeHome)

  const originalArgv = process.argv
  const originalExitCode = process.exitCode
  t.after(() => {
    process.argv = originalArgv
    process.exitCode = originalExitCode
  })

  // Failure path
  mockState.logs.length = 0
  mockState.spawnStatus = 1
  process.argv = ['node', SCRIPT_PATH]
  process.exitCode = undefined
  main()
  assert.equal(process.exitCode, 1)
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]?.level, 'fail')
  assert.match(
    mockState.logs[0]?.message ?? '',
    /\[gh-heartbeat\] gh token probe failed/,
  )

  // Success path (non-quiet)
  mockState.logs.length = 0
  mockState.spawnStatus = 0
  process.argv = ['node', SCRIPT_PATH]
  process.exitCode = 0
  main()
  assert.equal(process.exitCode, 0)
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]?.level, 'success')
  assert.match(
    mockState.logs[0]?.message ?? '',
    /\[gh-heartbeat\] stamp refreshed/,
  )

  // Success path (--quiet)
  mockState.logs.length = 0
  mockState.spawnStatus = 0
  process.argv = ['node', SCRIPT_PATH, '--quiet']
  process.exitCode = 0
  main()
  assert.equal(process.exitCode, 0)
  assert.equal(mockState.logs.length, 0)
})

test('CLI entrypoint executes runMain when invoked as main module', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gh-hb-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const fakeHome = path.join(dir, 'home')
  mkdirSync(fakeHome, { recursive: true })
  const childMock = path.join(dir, 'child.mjs')
  const outputMock = path.join(dir, 'output.mjs')
  const preload = path.join(dir, 'preload.mjs')

  writeFileSync(
    childMock,
    `import process from 'node:process'
export function spawnSync() {
  return { status: process.env.TEST_PROBE_STATUS === '1' ? 1 : 0 }
}
`,
  )
  writeFileSync(
    outputMock,
    `import process from 'node:process'
export function getScriptLogger() {
  return {
    info: msg => process.stdout.write(msg + '\\n'),
    log: msg => process.stdout.write(msg + '\\n'),
    warn: msg => process.stderr.write(msg + '\\n'),
    error: msg => process.stderr.write(msg + '\\n'),
    fail: msg => process.stderr.write(msg + '\\n'),
    success: msg => process.stdout.write(msg + '\\n'),
  }
}
`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/.vowen/scripts/gh-heartbeat.mts')) {
      if (specifier === './process/child-process.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(childMock).href)} }
      }
      if (specifier === './process/script-output.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(outputMock).href)} }
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const describeResult = nodeSpawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeResult.status, 0, describeResult.stderr)
  assert.match(describeResult.stdout, /probe the gh token/)

  const okRun = nodeSpawnSync(
    process.execPath,
    ['--import', preload, SCRIPT_PATH],
    {
      encoding: 'utf8',
      env: { ...process.env, HOME: fakeHome, TEST_PROBE_STATUS: '0' },
    },
  )
  assert.equal(okRun.status, 0, okRun.stderr)
  assert.match(okRun.stdout, /\[gh-heartbeat\] stamp refreshed \(was absent\)/)
  assert.equal(existsSync(heartbeatStampPath(fakeHome)), true)
})
