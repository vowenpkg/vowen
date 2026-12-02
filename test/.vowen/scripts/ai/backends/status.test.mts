import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { BackendName } from '../../../../../.vowen/scripts/ai/backends/index.mts'
import type { BackendProbe } from '../../../../../.vowen/scripts/ai/backends/status.mts'
import { withEnv } from '../../../../../.vowen/scripts/env/rewire.mts'

interface LogEntry {
  level: 'error' | 'log' | 'substep'
  message: string
}

interface BackendsStatusMockState {
  detectAvailableBackends?:
    | (() => Promise<ReadonlySet<BackendName>>)
    | undefined
  getScriptArgs?: (() => string[]) | undefined
  logs: LogEntry[]
  resolveOdaiBin?: (() => string | undefined) | undefined
  setCodexHome?: ((dir: string) => void) | undefined
  spawn?:
    | ((
        command: string,
        args?: readonly string[],
        options?: Record<string, unknown>,
      ) => Promise<{
        code: number | null
        signal: NodeJS.Signals | null
        stderr: string | Buffer
        stdout: string | Buffer
      }>)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.backends-status.test.mocks')
const mockState: BackendsStatusMockState = { logs: [] }
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_PATH = path.join(SCRIPTS_DIR, 'ai/backends/status.mts')
const TARGET_URL = pathToFileURL(TARGET_PATH).href

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

const MOCK_SPECS = new Map<string, string>([
  ['./index.mts', 'vowen-mock://backends-status/backends.mts'],
  [
    '../../process/script-output.mts',
    'vowen-mock://backends-status/script-output.mts',
  ],
  [
    '../../process/child-process.mts',
    'vowen-mock://backends-status/child-process.mts',
  ],
  ['../../paths.mts', 'vowen-mock://backends-status/paths.mts'],
  ['../odai.mts', 'vowen-mock://backends-status/odai.mts'],
])

const WRAPPER_SOURCES = new Map<string, string>([
  [
    'vowen-mock://backends-status/backends.mts',
    `
const state = globalThis[Symbol.for('vowen.backends-status.test.mocks')]
export async function detectAvailableBackends() {
  return state.detectAvailableBackends ? state.detectAvailableBackends() : new Set()
}
`,
  ],
  [
    'vowen-mock://backends-status/script-output.mts',
    `
import * as real from '${scriptUrl('process/script-output.mts')}'
const state = globalThis[Symbol.for('vowen.backends-status.test.mocks')]
const loggerProxy = {
  log(message) { state.logs.push({ level: 'log', message }) },
  substep(message) { state.logs.push({ level: 'substep', message }) },
  error(message) { state.logs.push({ level: 'error', message }) },
}
export function getScriptLogger() {
  return loggerProxy
}
export function getScriptArgs() {
  return state.getScriptArgs ? state.getScriptArgs() : real.getScriptArgs()
}
`,
  ],
  [
    'vowen-mock://backends-status/child-process.mts',
    `
const state = globalThis[Symbol.for('vowen.backends-status.test.mocks')]
export async function spawn(command, args, options) {
  if (!state.spawn) {
    throw new Error('Unexpected unmocked spawn: ' + command)
  }
  return state.spawn(command, args, options)
}
`,
  ],
  [
    'vowen-mock://backends-status/paths.mts',
    `
import * as real from '${scriptUrl('paths.mts')}'
const state = globalThis[Symbol.for('vowen.backends-status.test.mocks')]
export let CODEX_HOME = real.CODEX_HOME
state.setCodexHome = value => { CODEX_HOME = value }
`,
  ],
  [
    'vowen-mock://backends-status/odai.mts',
    `
const state = globalThis[Symbol.for('vowen.backends-status.test.mocks')]
export function resolveOdaiBin() {
  return state.resolveOdaiBin ? state.resolveOdaiBin() : undefined
}
`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const mockUrl = MOCK_SPECS.get(specifier)
      if (mockUrl !== undefined) {
        return { format: 'module', shortCircuit: true, url: mockUrl }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const source = WRAPPER_SOURCES.get(url)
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
  main,
  parseRequired,
  probeAiBackends,
  probeProviderAlive,
  readOpencodeProviders,
  summarizeAiBackends,
} = await import('../../../../../.vowen/scripts/ai/backends/status.mts')

describe('backends-status', () => {
  beforeEach(() => {
    mockState.detectAvailableBackends = undefined
    mockState.getScriptArgs = undefined
    mockState.logs.length = 0
    mockState.resolveOdaiBin = undefined
    mockState.spawn = undefined
  })

  it('summarizes all backend readiness combinations and fixes', () => {
    const allDown: BackendProbe = {
      anthropicKeyed: false,
      codexAuthed: false,
      installed: new Set(),
      odaiBin: undefined,
      opencodeProviders: new Set(),
      rejectedProviders: new Set(),
    }
    const downStatuses = summarizeAiBackends(allDown)
    assert.equal(downStatuses.length, 5)
    for (const status of downStatuses) {
      assert.equal(status.ready, false, status.key)
      assert.ok(status.fix, status.key)
    }

    const installedUnauthed: BackendProbe = {
      anthropicKeyed: true,
      codexAuthed: false,
      installed: new Set(['codex', 'opencode']),
      odaiBin: '/usr/local/bin/odai',
      opencodeProviders: new Set(),
      rejectedProviders: new Set(),
    }
    const unauthedStatuses = summarizeAiBackends(installedUnauthed)
    assert.equal(unauthedStatuses[0]!.ready, true)
    assert.equal(unauthedStatuses[0]!.fix, undefined)
    assert.equal(unauthedStatuses[1]!.ready, false)
    assert.equal(unauthedStatuses[1]!.fix, 'codex login')
    assert.equal(unauthedStatuses[2]!.ready, false)
    assert.match(unauthedStatuses[2]!.fix ?? '', /Fireworks AI/)
    assert.equal(unauthedStatuses[3]!.ready, false)
    assert.match(unauthedStatuses[3]!.fix ?? '', /Synthetic/)
    assert.equal(unauthedStatuses[4]!.ready, true)
    assert.equal(unauthedStatuses[4]!.fix, undefined)

    const mixedOpencode: BackendProbe = {
      anthropicKeyed: true,
      codexAuthed: true,
      installed: new Set(['codex', 'opencode']),
      odaiBin: '/usr/local/bin/odai',
      opencodeProviders: new Set(['fireworks', 'synthetic']),
      rejectedProviders: new Set(['synthetic']),
    }
    const mixedStatuses = summarizeAiBackends(mixedOpencode)
    assert.equal(mixedStatuses[1]!.ready, true)
    assert.equal(mixedStatuses[1]!.fix, undefined)
    assert.equal(mixedStatuses[2]!.ready, true)
    assert.equal(mixedStatuses[2]!.fix, undefined)
    assert.equal(mixedStatuses[3]!.ready, false)
    assert.match(
      mixedStatuses[3]!.fix ?? '',
      /credential rejected by the API — re-auth Synthetic/,
    )
  })

  it('reads opencode providers from spawn output and handles failures', async () => {
    mockState.spawn = async () => ({
      code: 0,
      signal: null,
      stderr: '',
      stdout: '  Fireworks AI (api)\n  Synthetic (api)\n',
    })
    assert.deepEqual([...(await readOpencodeProviders())].toSorted(), [
      'fireworks',
      'synthetic',
    ])

    mockState.spawn = async () => ({
      code: 0,
      signal: null,
      stderr: '',
      stdout: Buffer.from('fireworks'),
    })
    assert.deepEqual([...(await readOpencodeProviders())], [])

    mockState.spawn = async () => {
      throw new Error('spawn failed')
    }
    assert.deepEqual([...(await readOpencodeProviders())], [])
  })

  it('probes whether an opencode provider credential is alive', async () => {
    const calls: Array<{ args: readonly string[] | undefined; cmd: string }> =
      []
    mockState.spawn = async (cmd, args) => {
      calls.push({ args, cmd })
      return {
        code: 0,
        signal: null,
        stderr: '',
        stdout: 'fireworks-ai/model-1\n',
      }
    }
    assert.equal(await probeProviderAlive('fireworks'), true)
    assert.equal(await probeProviderAlive('synthetic'), true)
    assert.equal(await probeProviderAlive('custom'), true)
    assert.deepEqual(calls, [
      { args: ['models', 'fireworks-ai'], cmd: 'opencode' },
      { args: ['models', 'synthetic'], cmd: 'opencode' },
      { args: ['models', 'custom'], cmd: 'opencode' },
    ])

    mockState.spawn = async () => ({
      code: 0,
      signal: null,
      stderr: '',
      stdout: '   \n',
    })
    assert.equal(await probeProviderAlive('fireworks'), false)

    mockState.spawn = async () => ({
      code: 0,
      signal: null,
      stderr: '',
      stdout: Buffer.from('non-string'),
    })
    assert.equal(await probeProviderAlive('fireworks'), false)

    mockState.spawn = async () => {
      throw new Error('timeout')
    }
    assert.equal(await probeProviderAlive('fireworks'), false)
  })

  it('probes machine backends across codex, opencode, env, and odai', async t => {
    const codexDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-codex-home-'))
    t.after(() => {
      rmSync(codexDir, { recursive: true, force: true })
    })
    mockState.setCodexHome?.(codexDir)

    mockState.detectAvailableBackends = async () => new Set(['codex'])
    mockState.resolveOdaiBin = () => undefined

    await withEnv({ ANTHROPIC_API_KEY: undefined }, async () => {
      const probe = await probeAiBackends()
      assert.equal(probe.anthropicKeyed, false)
      assert.equal(probe.codexAuthed, false)
      assert.equal(probe.odaiBin, undefined)
      assert.deepEqual([...probe.opencodeProviders], [])
      assert.deepEqual([...probe.rejectedProviders], [])
    })

    writeFileSync(path.join(codexDir, 'auth.json'), '{}')
    mockState.detectAvailableBackends = async () =>
      new Set(['codex', 'opencode'])
    mockState.resolveOdaiBin = () => '/usr/local/bin/odai'
    mockState.spawn = async (_cmd, args) => {
      if (args?.[0] === 'auth') {
        return {
          code: 0,
          signal: null,
          stderr: '',
          stdout: 'Fireworks\nSynthetic\n',
        }
      }
      if (args?.[1] === 'fireworks-ai') {
        return {
          code: 0,
          signal: null,
          stderr: '',
          stdout: 'fireworks-ai/model-1\n',
        }
      }
      return {
        code: 1,
        signal: null,
        stderr: 'unauthorized',
        stdout: '',
      }
    }

    await withEnv({ ANTHROPIC_API_KEY: 'sk-ant-test' }, async () => {
      const probe = await probeAiBackends()
      assert.equal(probe.anthropicKeyed, true)
      assert.equal(probe.codexAuthed, true)
      assert.equal(probe.odaiBin, '/usr/local/bin/odai')
      assert.deepEqual([...probe.opencodeProviders].toSorted(), [
        'fireworks',
        'synthetic',
      ])
      assert.deepEqual([...probe.rejectedProviders], ['synthetic'])
    })
  })

  it('parses --require flags with comma-separated tokens and empty guards', () => {
    assert.deepEqual(
      [...parseRequired(['--other', 'x', '--require', 'codex, fireworks'])],
      ['codex', 'fireworks'],
    )
    assert.deepEqual(
      [...parseRequired(['--require', ' , synthetic , ', '--require', ''])],
      ['synthetic'],
    )
    assert.deepEqual([...parseRequired(['--require'])], [])
  })

  it('runs main report and enforces --require exit codes', async t => {
    const codexDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-codex-main-'))
    t.after(() => {
      rmSync(codexDir, { recursive: true, force: true })
    })
    mkdirSync(codexDir, { recursive: true })
    writeFileSync(path.join(codexDir, 'auth.json'), '{}')
    mockState.setCodexHome?.(codexDir)
    mockState.detectAvailableBackends = async () => new Set(['codex'])
    mockState.resolveOdaiBin = () => undefined

    await withEnv({ ANTHROPIC_API_KEY: undefined }, async () => {
      const okCode = await main([])
      assert.equal(okCode, 0)
      assert.ok(
        mockState.logs.some(
          entry =>
            entry.level === 'log' &&
            entry.message === 'AI fallback backends (1/5 ready):',
        ),
      )
      assert.ok(
        mockState.logs.some(
          entry =>
            entry.level === 'substep' && entry.message.startsWith('fix: '),
        ),
      )

      mockState.logs.length = 0
      assert.equal(await main(['--require', 'codex']), 0)
      assert.equal(
        mockState.logs.some(entry => entry.level === 'error'),
        false,
      )

      mockState.logs.length = 0
      assert.equal(await main(['--require', 'codex,fireworks,local']), 1)
      const errorEntry = mockState.logs.find(entry => entry.level === 'error')
      assert.ok(errorEntry)
      assert.match(errorEntry.message, /fireworks, local/)
    })
  })

  it('executes the CLI entrypoint cleanly in a subprocess via registerHooks preload', () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-backends-cli-'))
    try {
      const preloadPath = path.join(tempDir, 'preload.mjs')
      const codexDir = path.join(tempDir, 'codex')
      mkdirSync(codexDir, { recursive: true })
      writeFileSync(path.join(codexDir, 'auth.json'), '{}')
      const scriptFileUrl = pathToFileURL(TARGET_PATH).href

      writeFileSync(
        preloadPath,
        `
import { registerHooks } from 'node:module'
const targetUrl = ${JSON.stringify(scriptFileUrl)}
const specs = new Map([
  ['./index.mts', 'vowen-mock://cli/backends.mts'],
  ['../../process/child-process.mts', 'vowen-mock://cli/child-process.mts'],
  ['../../paths.mts', 'vowen-mock://cli/paths.mts'],
  ['../odai.mts', 'vowen-mock://cli/odai.mts'],
])
const wrappers = new Map([
  ['vowen-mock://cli/backends.mts', 'export async function detectAvailableBackends() { return new Set(["codex", "opencode"]) }'],
  ['vowen-mock://cli/child-process.mts', 'export async function spawn(_cmd, args) { if (args && args[0] === "auth") { return { code: 0, signal: null, stderr: "", stdout: "Fireworks Synthetic" } } return { code: 0, signal: null, stderr: "", stdout: "model-1" } }'],
  ['vowen-mock://cli/paths.mts', 'export const CODEX_HOME = ${JSON.stringify(codexDir)}'],
  ['vowen-mock://cli/odai.mts', 'export function resolveOdaiBin() { return "/usr/local/bin/odai" }'],
])
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetUrl) {
      const mockUrl = specs.get(specifier)
      if (mockUrl !== undefined) {
        return { format: 'module', shortCircuit: true, url: mockUrl }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const src = wrappers.get(url)
    if (src !== undefined) {
      return { format: 'module', shortCircuit: true, source: src }
    }
    return nextLoad(url, context)
  },
})
`,
      )

      const result = nodeSpawnSync(
        process.execPath,
        ['--import', pathToFileURL(preloadPath).href, TARGET_PATH],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            ANTHROPIC_API_KEY: 'sk-ant-cli-test-key-123456',
          },
        },
      )
      assert.equal(result.status, 0, result.stderr)
      assert.match(result.stdout, /AI fallback backends \(5\/5 ready\):/)
    } finally {
      rmSync(tempDir, { recursive: true, force: true })
    }
  })
})
