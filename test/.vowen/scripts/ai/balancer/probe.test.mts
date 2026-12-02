import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { beforeEach, describe, it, mock } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { ResolvedAnthropicKey } from '../../../../../.vowen/scripts/ai/anthropic-key.mts'
import type { RunningProxy } from '../../../../../.vowen/scripts/ai/balancer/active-rung.mts'
import type { BalancerLiveness } from '../../../../../.vowen/scripts/balancer/liveness.mts'
import type { ChildPromise } from '../../../../../.vowen/scripts/process/child-process.mts'

interface ProbeMockState {
  inspectRunningProxy?: (() => Promise<RunningProxy | undefined>) | undefined
  logger?:
    | {
        log: (message: string) => void
        warn: (message: string) => void
      }
    | undefined
  observeBalancerReadiness?:
    | (() => Promise<BalancerLiveness | 'refreshing'>)
    | undefined
  probeHealth?: (() => Promise<boolean>) | undefined
  resetLatencyStore?: (() => void) | undefined
  resolveAnthropicApiKey?:
    | (() => Promise<ResolvedAnthropicKey | undefined>)
    | undefined
  spawn?: ((...args: unknown[]) => ChildPromise) | undefined
  spawnSync?:
    | ((...args: unknown[]) => ReturnType<typeof nodeSpawnSync>)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.probe.test.mocks')
const mockState: ProbeMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const PROBE_PATH = path.join(SCRIPTS_DIR, 'ai/balancer/probe.mts')
const PROBE_URL = pathToFileURL(PROBE_PATH).href
const ANTHROPIC_KEY_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/anthropic-key.mts'),
).href
const CHILD_PROCESS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/child-process.mts'),
).href
const ACTIVE_RUNG_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/balancer/active-rung.mts'),
).href
const LIVENESS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/balancer/liveness.mts'),
).href
const LATENCY_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'balancer/latency.mts'),
).href
const SCRIPT_OUTPUT_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href

const MOCK_QUERY = '?probe-test-mock=1'
const MOCK_SOURCES = new Map<string, string>([
  [
    `${ANTHROPIC_KEY_URL}${MOCK_QUERY}`,
    `import { looksLikeAnthropicApiKey } from ${JSON.stringify(ANTHROPIC_KEY_URL)}
export { looksLikeAnthropicApiKey }
const state = globalThis[Symbol.for('vowen.probe.test.mocks')]
export async function resolveAnthropicApiKey() {
  return state.resolveAnthropicApiKey ? state.resolveAnthropicApiKey() : undefined
}
`,
  ],
  [
    `${CHILD_PROCESS_URL}${MOCK_QUERY}`,
    `import { spawnSync as realSpawnSync } from ${JSON.stringify(CHILD_PROCESS_URL)}
const state = globalThis[Symbol.for('vowen.probe.test.mocks')]
export function spawn(...args) {
  if (state.spawn) {
    return state.spawn(...args)
  }
  throw new Error('Unexpected unmocked spawn call in probe.test.mts')
}
export function spawnSync(...args) {
  if (state.spawnSync) {
    return state.spawnSync(...args)
  }
  return realSpawnSync(...args)
}
`,
  ],
  [
    `${ACTIVE_RUNG_URL}${MOCK_QUERY}`,
    `const state = globalThis[Symbol.for('vowen.probe.test.mocks')]
export async function inspectRunningProxy(...args) {
  return state.inspectRunningProxy ? state.inspectRunningProxy(...args) : undefined
}
`,
  ],
  [
    `${LIVENESS_URL}${MOCK_QUERY}`,
    `export { BALANCER_PORT, observeLiveness, probeServes } from ${JSON.stringify(LIVENESS_URL)}
const state = globalThis[Symbol.for('vowen.probe.test.mocks')]
export async function observeBalancerReadiness() {
  return state.observeBalancerReadiness ? state.observeBalancerReadiness() : 'down'
}
export async function probeHealth() {
  return state.probeHealth ? state.probeHealth() : false
}
`,
  ],
  [
    `${LATENCY_URL}${MOCK_QUERY}`,
    `import { resetLatencyStore as realResetLatencyStore } from ${JSON.stringify(LATENCY_URL)}
const state = globalThis[Symbol.for('vowen.probe.test.mocks')]
export function resetLatencyStore(...args) {
  if (state.resetLatencyStore) {
    return state.resetLatencyStore(...args)
  }
  return realResetLatencyStore(...args)
}
`,
  ],
  [
    `${SCRIPT_OUTPUT_URL}${MOCK_QUERY}`,
    `import { getScriptLogger as realGetScriptLogger } from ${JSON.stringify(SCRIPT_OUTPUT_URL)}
const state = globalThis[Symbol.for('vowen.probe.test.mocks')]
export function getScriptLogger(...args) {
  const real = realGetScriptLogger(...args)
  return {
    ...real,
    log(message) {
      if (state.logger) {
        state.logger.log(message)
        return
      }
      real.log(message)
    },
    warn(message) {
      if (state.logger) {
        state.logger.warn(message)
        return
      }
      real.warn(message)
    },
  }
}
`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === PROBE_URL) {
      const resolved = nextResolve(specifier, context)
      const mockedUrl = `${resolved.url}${MOCK_QUERY}`
      if (MOCK_SOURCES.has(mockedUrl)) {
        return { ...resolved, url: mockedUrl }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const source = MOCK_SOURCES.get(url)
    if (source !== undefined) {
      return {
        format: 'module',
        shortCircuit: true,
        source,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  BALANCER_ENV_KEY_MARKER,
  clearBalancerApiKeyFromEnvFile,
  clearBalancerBaseUrlFromEnvFile,
  ensureBalancerHealthy,
  isEphemeralEnvFile,
  main,
  proxyDescendantPids,
  proxySpawnEnv,
  resolveWritableEnvFile,
  retireProxy,
  spawnProxyDetached,
  writeBalancerApiKeyToEnvFile,
  writeBalancerBaseUrlToEnvFile,
} = await import('../../../../../.vowen/scripts/ai/balancer/probe.mts')

function createFakePsDir(
  dir: string,
  config: { readonly exitCode?: number | undefined; readonly output?: string },
): string {
  const psScript = path.join(dir, 'ps')
  writeFileSync(
    psScript,
    `#!/bin/sh
cat <<'VOWEN_EOF'
${config.output ?? ''}
VOWEN_EOF
exit ${config.exitCode ?? 0}
`,
  )
  chmodSync(psScript, 0o755)
  return dir
}

function advanceTimeThroughBudget(
  t: { after: (fn: () => void) => void },
  stepMs = 1500,
) {
  let tick = 1000
  const dateNowMock = mock.method(Date, 'now', () => {
    tick += stepMs
    return tick
  })
  t.after(() => dateNowMock.mock.restore())
  return dateNowMock
}

describe('probe', () => {
  beforeEach(() => {
    mockState.inspectRunningProxy = undefined
    mockState.logger = undefined
    mockState.observeBalancerReadiness = undefined
    mockState.probeHealth = undefined
    mockState.resetLatencyStore = undefined
    mockState.resolveAnthropicApiKey = undefined
    mockState.spawn = undefined
    mockState.spawnSync = undefined
  })

  it('collects proxy descendant PIDs from ps snapshots and handles cycles/failures', t => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-probe-ps-'))
    t.after(() => rmSync(tmp, { recursive: true, force: true }))

    const savedPath = process.env.PATH
    t.after(() => {
      process.env.PATH = savedPath
    })

    // 1. Non-zero exit from ps -> empty array
    const failDir = mkdtempSync(path.join(tmp, 'fail-'))
    createFakePsDir(failDir, { exitCode: 1, output: '101 100\n' })
    process.env.PATH = `${failDir}:${savedPath ?? ''}`
    assert.deepEqual(proxyDescendantPids(100), [])

    // 2. Non-string stdout -> empty array
    mockState.spawnSync = () =>
      ({
        pid: 1,
        output: [],
        stdout: Buffer.from('101 100\n'),
        stderr: '',
        status: 0,
        signal: null,
      }) as unknown as ReturnType<typeof nodeSpawnSync>
    assert.deepEqual(proxyDescendantPids(100), [])
    mockState.spawnSync = undefined

    // 3. Valid ps tree with header, siblings, grandchildren, and cycle back to root
    const treeDir = mkdtempSync(path.join(tmp, 'tree-'))
    createFakePsDir(treeDir, {
      output: [
        '  PID  PPID',
        '  101   100',
        '  102   100',
        '  103   101',
        '  100   103',
        '  999     1',
        '',
      ].join('\n'),
    })
    process.env.PATH = `${treeDir}:${savedPath ?? ''}`
    assert.deepEqual(proxyDescendantPids(100), [101, 102, 103])
    assert.deepEqual(proxyDescendantPids(555), [])
  })

  it('retires proxy tree and reports whether the port became free', async t => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-probe-retire-'))
    t.after(() => rmSync(tmp, { recursive: true, force: true }))

    const savedPath = process.env.PATH
    t.after(() => {
      process.env.PATH = savedPath
    })

    const psDir = mkdtempSync(path.join(tmp, 'ps-'))
    createFakePsDir(psDir, {
      output: '  PID  PPID\n  201   200\n  202   200\n',
    })
    process.env.PATH = `${psDir}:${savedPath ?? ''}`

    const signalled: Array<{
      pid: number
      signal: string | number | undefined
    }> = []
    const killMock = mock.method(
      process,
      'kill',
      (pid: number, signal?: NodeJS.Signals | number) => {
        signalled.push({ pid, signal })
        if (pid === 202 || pid === 200) {
          throw new Error('ESRCH')
        }
        return true
      },
    )
    t.after(() => killMock.mock.restore())

    // 1. Port becomes free on second poll
    let healthChecks = 0
    mockState.probeHealth = async () => {
      healthChecks += 1
      return healthChecks < 2
    }
    assert.equal(await retireProxy(200), true)
    assert.deepEqual(signalled, [
      { pid: 201, signal: 'SIGTERM' },
      { pid: 202, signal: 'SIGTERM' },
      { pid: 200, signal: 'SIGTERM' },
    ])

    // 2. Port stays occupied until budget expires -> false
    advanceTimeThroughBudget(t)
    mockState.probeHealth = async () => true
    assert.equal(await retireProxy(200), false)
  })

  it('identifies ephemeral env files and safely resolves writable env targets', t => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-probe-envfile-'))
    t.after(() => rmSync(tmp, { recursive: true, force: true }))

    const savedEnvFile = process.env.CLAUDE_ENV_FILE
    t.after(() => {
      if (savedEnvFile === undefined) {
        delete process.env.CLAUDE_ENV_FILE
      } else {
        process.env.CLAUDE_ENV_FILE = savedEnvFile
      }
    })

    const fakeHome = path.join(tmp, 'home')
    const fakeTmp = path.join(tmp, 'ephemeral-tmp')
    const realDir = path.join(tmp, 'real-repo')
    mkdirSync(fakeHome, { recursive: true })
    mkdirSync(fakeTmp, { recursive: true })
    mkdirSync(realDir, { recursive: true })

    const homeMock = mock.method(os, 'homedir', () => fakeHome)
    const tmpMock = mock.method(os, 'tmpdir', () => fakeTmp)
    t.after(() => {
      homeMock.mock.restore()
      tmpMock.mock.restore()
    })

    const sessionEnvPath = path.join(
      fakeHome,
      '.claude',
      'session-env',
      'abc',
      'env.sh',
    )
    const tmpEnvPath = path.join(fakeTmp, 'session.env')
    const realExistingPath = path.join(realDir, '.env')
    const realMissingPath = path.join(realDir, '.env.missing')
    writeFileSync(realExistingPath, 'export EXISTING=1\n', 'utf8')

    assert.equal(isEphemeralEnvFile(sessionEnvPath), true)
    assert.equal(isEphemeralEnvFile(tmpEnvPath), true)
    assert.equal(isEphemeralEnvFile(realExistingPath), false)

    // Unset -> undefined
    delete process.env.CLAUDE_ENV_FILE
    assert.equal(resolveWritableEnvFile(), undefined)

    // Ephemeral via env -> returned unchanged
    process.env.CLAUDE_ENV_FILE = tmpEnvPath
    assert.equal(resolveWritableEnvFile(), tmpEnvPath)

    // Real existing file -> copied to tmp, original untouched, env re-pointed
    const copyExisting = resolveWritableEnvFile({ envFile: realExistingPath })
    assert.ok(copyExisting)
    assert.notEqual(copyExisting, realExistingPath)
    assert.ok(copyExisting.startsWith(fakeTmp))
    assert.equal(readFileSync(copyExisting, 'utf8'), 'export EXISTING=1\n')
    assert.equal(process.env.CLAUDE_ENV_FILE, copyExisting)

    // Real missing file -> empty copy created in tmp
    const copyMissing = resolveWritableEnvFile({ envFile: realMissingPath })
    assert.ok(copyMissing)
    assert.equal(existsSync(realMissingPath), false)
    assert.equal(readFileSync(copyMissing, 'utf8'), '')
    assert.equal(process.env.CLAUDE_ENV_FILE, copyMissing)

    // mkdtempSync failure -> catch returns undefined
    const missingParentTmp = path.join(tmp, 'does-not-exist', 'nested')
    tmpMock.mock.mockImplementation(() => missingParentTmp)
    assert.equal(
      resolveWritableEnvFile({ envFile: realExistingPath }),
      undefined,
    )
  })

  it('writes and clears balancer API key lines in env files without touching manual keys', async t => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-probe-keyenv-'))
    t.after(() => rmSync(tmp, { recursive: true, force: true }))

    const savedEnvFile = process.env.CLAUDE_ENV_FILE
    t.after(() => {
      if (savedEnvFile === undefined) {
        delete process.env.CLAUDE_ENV_FILE
      } else {
        process.env.CLAUDE_ENV_FILE = savedEnvFile
      }
    })
    delete process.env.CLAUDE_ENV_FILE

    // No env file
    assert.equal(await writeBalancerApiKeyToEnvFile(), false)
    assert.equal(clearBalancerApiKeyFromEnvFile(), false)

    const envFile = path.join(tmp, 'session.env')

    // Missing file on clear
    assert.equal(clearBalancerApiKeyFromEnvFile({ envFile }), false)

    // Resolved key undefined -> false
    mockState.resolveAnthropicApiKey = async () => undefined
    assert.equal(await writeBalancerApiKeyToEnvFile({ envFile }), false)

    // Resolved key fails shape check -> false
    mockState.resolveAnthropicApiKey = async () => ({
      key: 'not-an-anthropic-key',
      source: 'env',
    })
    assert.equal(await writeBalancerApiKeyToEnvFile({ envFile }), false)

    // Valid resolved key -> writes marked line
    const validKey = 'sk-ant-api03-valid-test-key-0123456789'
    writeFileSync(
      envFile,
      "export ANTHROPIC_API_KEY='sk-ant-manual-keep-0123456789'\n",
      'utf8',
    )
    mockState.resolveAnthropicApiKey = async () => ({
      key: validKey,
      source: 'env',
    })
    assert.equal(await writeBalancerApiKeyToEnvFile({ envFile }), true)
    const afterWrite = readFileSync(envFile, 'utf8')
    assert.match(
      afterWrite,
      new RegExp(
        `export ANTHROPIC_API_KEY='${validKey}' ${BALANCER_ENV_KEY_MARKER}`,
      ),
    )

    // Clear removes only marked line and preserves manual key
    assert.equal(clearBalancerApiKeyFromEnvFile({ envFile }), true)
    assert.equal(
      readFileSync(envFile, 'utf8'),
      "export ANTHROPIC_API_KEY='sk-ant-manual-keep-0123456789'\n",
    )

    // Second clear finds nothing to remove -> false
    assert.equal(clearBalancerApiKeyFromEnvFile({ envFile }), false)

    // Directory path triggers EISDIR in write and clear catch blocks -> false
    const dirAsFile = path.join(tmp, 'dir-as-file')
    mkdirSync(dirAsFile)
    assert.equal(
      await writeBalancerApiKeyToEnvFile({ envFile: dirAsFile }),
      false,
    )
    assert.equal(clearBalancerApiKeyFromEnvFile({ envFile: dirAsFile }), false)
  })

  it('writes and clears balancer base URL lines in env files without touching manual URLs', t => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-probe-urlenv-'))
    t.after(() => rmSync(tmp, { recursive: true, force: true }))

    const savedEnvFile = process.env.CLAUDE_ENV_FILE
    t.after(() => {
      if (savedEnvFile === undefined) {
        delete process.env.CLAUDE_ENV_FILE
      } else {
        process.env.CLAUDE_ENV_FILE = savedEnvFile
      }
    })
    delete process.env.CLAUDE_ENV_FILE

    assert.equal(writeBalancerBaseUrlToEnvFile(), false)
    assert.equal(clearBalancerBaseUrlFromEnvFile(), false)

    const envFile = path.join(tmp, 'session.env')
    assert.equal(clearBalancerBaseUrlFromEnvFile({ envFile }), false)

    writeFileSync(
      envFile,
      "export ANTHROPIC_BASE_URL='https://api.anthropic.com'\n",
      'utf8',
    )
    assert.equal(writeBalancerBaseUrlToEnvFile({ envFile }), true)
    assert.match(
      readFileSync(envFile, 'utf8'),
      /export ANTHROPIC_BASE_URL='http:\/\/localhost:7778'/,
    )

    assert.equal(clearBalancerBaseUrlFromEnvFile({ envFile }), true)
    assert.equal(
      readFileSync(envFile, 'utf8'),
      "export ANTHROPIC_BASE_URL='https://api.anthropic.com'\n",
    )
    assert.equal(clearBalancerBaseUrlFromEnvFile({ envFile }), false)

    const dirAsFile = path.join(tmp, 'dir-as-file')
    mkdirSync(dirAsFile)
    assert.equal(writeBalancerBaseUrlToEnvFile({ envFile: dirAsFile }), false)
    assert.equal(clearBalancerBaseUrlFromEnvFile({ envFile: dirAsFile }), false)
  })

  it('builds proxySpawnEnv from settings and spawns proxy detached safely', async t => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-probe-spawn-'))
    t.after(() => rmSync(tmp, { recursive: true, force: true }))

    const homeMock = mock.method(os, 'homedir', () => tmp)
    t.after(() => homeMock.mock.restore())

    // Without settings file -> omits AI_BALANCER_PRIMARY_PROVIDER
    assert.deepEqual(proxySpawnEnv({ FOO: 'bar' }), { FOO: 'bar' })

    // With settings file -> injects AI_BALANCER_PRIMARY_PROVIDER
    const claudeDir = path.join(tmp, '.claude')
    mkdirSync(claudeDir, { recursive: true })
    writeFileSync(
      path.join(claudeDir, 'settings.json'),
      JSON.stringify({ env: { AI_BALANCER_PRIMARY_PROVIDER: 'fireworks-ai' } }),
      'utf8',
    )
    assert.deepEqual(proxySpawnEnv({ FOO: 'bar' }), {
      AI_BALANCER_PRIMARY_PROVIDER: 'fireworks-ai',
      FOO: 'bar',
    })

    // spawnProxyDetached forwards args, env, detaches, unrefs, and catches rejection
    let unreffed = 0
    const spawnCalls: Array<{
      command: unknown
      args: unknown
      options: unknown
    }> = []
    mockState.spawn = (command, args, options) => {
      spawnCalls.push({ command, args, options })
      const promise = Promise.reject(new Error('spawn failed')) as ChildPromise
      Object.defineProperty(promise, 'process', {
        value: {
          unref: () => {
            unreffed += 1
          },
        },
      })
      return promise
    }
    spawnProxyDetached()
    await new Promise(resolve => {
      setTimeout(resolve, 10)
    })
    assert.equal(unreffed, 1)
    assert.equal(spawnCalls.length, 1)
    const spawnCall = spawnCalls[0]
    assert.ok(spawnCall)
    assert.equal(spawnCall.command, process.execPath)
    assert.deepEqual((spawnCall.args as string[]).slice(1), ['--port', '7778'])
    const spawnOpts = spawnCall.options as {
      detached?: boolean
      stdio?: string
      env?: NodeJS.ProcessEnv
    }
    assert.equal(spawnOpts.detached, true)
    assert.equal(spawnOpts.stdio, 'ignore')
    assert.equal(spawnOpts.env?.AI_BALANCER_PRIMARY_PROVIDER, 'fireworks-ai')
  })

  it('ensureBalancerHealthy handles refreshing, serving, down, stalled, degraded, and failure paths', async t => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-probe-healthy-'))
    t.after(() => rmSync(tmp, { recursive: true, force: true }))

    const homeMock = mock.method(os, 'homedir', () => tmp)
    t.after(() => homeMock.mock.restore())

    let resetCalls = 0
    mockState.resetLatencyStore = () => {
      resetCalls += 1
    }

    let spawnCalls = 0
    mockState.spawn = () => {
      spawnCalls += 1
      const promise = Promise.resolve({
        code: 0,
        signal: null,
        stdout: '',
        stderr: '',
        process: {} as ChildPromise['process'],
      }) as ChildPromise
      Object.defineProperty(promise, 'process', {
        value: { unref: () => undefined },
      })
      return promise
    }

    // 1. refreshing -> returns true immediately
    mockState.observeBalancerReadiness = async () => 'refreshing'
    assert.equal(await ensureBalancerHealthy(), true)
    assert.equal(resetCalls, 0)
    assert.equal(spawnCalls, 0)

    // 2. serving -> returns true immediately
    mockState.observeBalancerReadiness = async () => 'serving'
    assert.equal(await ensureBalancerHealthy(), true)
    assert.equal(resetCalls, 0)
    assert.equal(spawnCalls, 0)

    // 3. down + revive() returns true -> resets latency, does not spawn, polls health
    mockState.observeBalancerReadiness = async () => 'down'
    mockState.probeHealth = async () => true
    assert.equal(await ensureBalancerHealthy({ revive: () => true }), true)
    assert.equal(resetCalls, 1)
    assert.equal(spawnCalls, 0)

    // 4. down + default revive -> spawns and waits for probeHealth
    let downPolls = 0
    mockState.probeHealth = async () => {
      downPolls += 1
      return downPolls >= 2
    }
    assert.equal(await ensureBalancerHealthy(), true)
    assert.equal(resetCalls, 2)
    assert.equal(spawnCalls, 1)

    // 5. stalled + running proxy refuses to retire -> returns false before reset/spawn
    const savedPath = process.env.PATH
    t.after(() => {
      process.env.PATH = savedPath
    })
    const psDir = mkdtempSync(path.join(tmp, 'ps-'))
    createFakePsDir(psDir, { output: '  PID  PPID\n' })
    process.env.PATH = `${psDir}:${savedPath ?? ''}`

    const killMock = mock.method(process, 'kill', () => true)
    t.after(() => killMock.mock.restore())

    mockState.observeBalancerReadiness = async () => 'stalled'
    mockState.inspectRunningProxy = async () => ({
      cwd: tmp,
      cwdExists: true,
      pid: 777,
      pinnedPrimary: undefined,
      startedAt: undefined,
    })
    const budgetMock = advanceTimeThroughBudget(t)
    mockState.probeHealth = async () => true
    assert.equal(await ensureBalancerHealthy(), false)
    assert.equal(resetCalls, 2)
    assert.equal(spawnCalls, 1)

    // 6. stalled + no running proxy found -> skips retire, resets, spawns, times out -> false
    mockState.inspectRunningProxy = async () => undefined
    mockState.probeHealth = async () => false
    assert.equal(await ensureBalancerHealthy(), false)
    assert.equal(resetCalls, 3)
    assert.equal(spawnCalls, 2)

    // 7. degraded + running proxy retires -> resets, spawns, becomes healthy -> true
    budgetMock.mock.restore()
    killMock.mock.restore()
    const killMock2 = mock.method(process, 'kill', () => true)
    t.after(() => killMock2.mock.restore())
    mockState.observeBalancerReadiness = async () => 'degraded'
    mockState.inspectRunningProxy = async () => ({
      cwd: tmp,
      cwdExists: true,
      pid: 888,
      pinnedPrimary: undefined,
      startedAt: undefined,
    })
    let ticks = 0
    const dateMock = mock.method(Date, 'now', () => {
      ticks += 50
      return ticks
    })
    t.after(() => dateMock.mock.restore())
    let phase = 0
    mockState.probeHealth = async () => {
      phase += 1
      // First check is inside retireProxy (false = port free); second is after spawn (true = serving).
      return phase > 1
    }
    assert.equal(await ensureBalancerHealthy(), true)
    assert.equal(resetCalls, 4)
    assert.equal(spawnCalls, 3)
  })

  it('main logs status on healthy env write, skips log without env file, and warns on failure', async t => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-probe-main-'))
    t.after(() => rmSync(tmp, { recursive: true, force: true }))

    const savedEnvFile = process.env.CLAUDE_ENV_FILE
    t.after(() => {
      if (savedEnvFile === undefined) {
        delete process.env.CLAUDE_ENV_FILE
      } else {
        process.env.CLAUDE_ENV_FILE = savedEnvFile
      }
    })

    const stdoutChunks: string[] = []
    const stderrChunks: string[] = []
    mockState.logger = {
      log(message) {
        stdoutChunks.push(message)
      },
      warn(message) {
        stderrChunks.push(message)
      },
    }

    // 1. Healthy + writable env file -> writes URL and logs to stdout
    const envFile = path.join(tmp, 'session.env')
    process.env.CLAUDE_ENV_FILE = envFile
    mockState.observeBalancerReadiness = async () => 'serving'
    await main()
    assert.match(
      readFileSync(envFile, 'utf8'),
      /export ANTHROPIC_BASE_URL='http:\/\/localhost:7778'/,
    )
    assert.match(
      stdoutChunks.join(''),
      /\[ai-balancer\] proxy serving on :7778; session routed through it\./,
    )

    // 2. Healthy + no env file -> silent return
    stdoutChunks.length = 0
    delete process.env.CLAUDE_ENV_FILE
    await main()
    assert.equal(stdoutChunks.length, 0)
    assert.equal(stderrChunks.length, 0)

    // 3. Unhealthy -> warns on stderr
    advanceTimeThroughBudget(t)
    mockState.observeBalancerReadiness = async () => 'down'
    mockState.probeHealth = async () => false
    mockState.spawn = () => {
      const promise = Promise.resolve({
        code: 0,
        signal: null,
        stdout: '',
        stderr: '',
        process: {} as ChildPromise['process'],
      }) as ChildPromise
      Object.defineProperty(promise, 'process', {
        value: { unref: () => undefined },
      })
      return promise
    }
    await main()
    assert.match(
      stderrChunks.join(''),
      /\[ai-balancer\] proxy did not answer — session stays provider-direct\./,
    )
  })

  it('supports CLI --describe/--help, main entrypoint execution, and resolveProxyScript fallback walks', t => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-probe-cli-'))
    t.after(() => rmSync(tmp, { recursive: true, force: true }))

    // 1. CLI --describe and --help
    const descRes = nodeSpawnSync(
      process.execPath,
      [PROBE_PATH, '--describe'],
      {
        encoding: 'utf8',
      },
    )
    assert.equal(descRes.status, 0, descRes.stderr)
    assert.match(descRes.stdout, /ai-balancer proxy/)

    const helpRes = nodeSpawnSync(process.execPath, [PROBE_PATH, '--help'], {
      encoding: 'utf8',
    })
    assert.equal(helpRes.status, 0, helpRes.stderr)
    assert.match(helpRes.stdout, /Usage: node/)

    // 2. Run probe.mts directly as main module with mocked liveness and no env file
    const livenessMockPath = path.join(tmp, 'liveness-mock.mjs')
    const cliPreloadPath = path.join(tmp, 'cli-preload.mjs')
    writeFileSync(
      livenessMockPath,
      `export const BALANCER_PORT = 7778
export async function observeLiveness() { return 'serving' }
export async function probeServes() { return { served: true, serveMs: 1 } }
export async function observeBalancerReadiness() { return 'serving' }
export async function probeHealth() { return true }
`,
    )
    writeFileSync(
      cliPreloadPath,
      `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL === ${JSON.stringify(PROBE_URL)} && specifier === './liveness.mts') {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(livenessMockPath).href)} }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
    )
    const cliEnv = { ...process.env }
    delete cliEnv.CLAUDE_ENV_FILE
    const mainRes = nodeSpawnSync(
      process.execPath,
      ['--import', cliPreloadPath, PROBE_PATH],
      { encoding: 'utf8', env: cliEnv },
    )
    assert.equal(mainRes.status, 0, mainRes.stderr)

    // 3. resolveProxyScript() walk finds BALANCER_PROXY_RELATIVE_PATH when sibling is absent
    const fsFoundMockPath = path.join(tmp, 'fs-found-mock.mjs')
    const urlIdentityPreloadPath = path.join(tmp, 'found-preload.mjs')
    const expectedBeside = fileURLToPath(
      new URL(
        '../../../../../.vowen/scripts/ai/balancer/proxy.mts',
        import.meta.url,
      ),
    )
    writeFileSync(
      fsFoundMockPath,
      `import * as realFs from 'node:fs'
export * from 'node:fs'
let calls = 0
export function existsSync(p) {
  if (p === ${JSON.stringify(expectedBeside)}) {
    calls += 1
    return calls > 1
  }
  return realFs.existsSync(p)
}
`,
    )
    writeFileSync(
      urlIdentityPreloadPath,
      `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL === ${JSON.stringify(PROBE_URL)} && specifier === 'node:fs') {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(fsFoundMockPath).href)} }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
    )
    const walkFoundRes = nodeSpawnSync(
      process.execPath,
      [
        '--import',
        urlIdentityPreloadPath,
        '--input-type=module',
        '-e',
        `import ${JSON.stringify(PROBE_URL)}`,
      ],
      { encoding: 'utf8' },
    )
    assert.equal(walkFoundRes.status, 0, walkFoundRes.stderr)

    // 4. resolveProxyScript() walk hits filesystem root and falls back to beside
    const fsNeverMockPath = path.join(tmp, 'fs-never-mock.mjs')
    const urlShallowMockPath = path.join(tmp, 'url-shallow-mock.mjs')
    const rootFallbackPreloadPath = path.join(tmp, 'root-preload.mjs')
    writeFileSync(
      fsNeverMockPath,
      `export * from 'node:fs'
export function existsSync() { return false }
`,
    )
    writeFileSync(
      urlShallowMockPath,
      `export * from 'node:url'
export function fileURLToPath() { return '/a/b/proxy.mts' }
`,
    )
    writeFileSync(
      rootFallbackPreloadPath,
      `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL === ${JSON.stringify(PROBE_URL)}) {
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(fsNeverMockPath).href)} }
      }
      if (specifier === 'node:url') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(urlShallowMockPath).href)} }
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
    )
    const rootFallbackRes = nodeSpawnSync(
      process.execPath,
      [
        '--import',
        rootFallbackPreloadPath,
        '--input-type=module',
        '-e',
        `import ${JSON.stringify(PROBE_URL)}`,
      ],
      { encoding: 'utf8' },
    )
    assert.equal(rootFallbackRes.status, 0, rootFallbackRes.stderr)
  })
})
