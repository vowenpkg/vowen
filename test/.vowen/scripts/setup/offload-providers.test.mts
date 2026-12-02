import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  CLI_PINS,
  SCRIPT_META,
  interactiveQueue,
  readinessTable,
} from '../../../../.vowen/scripts/setup/offload-providers.mts'
import type { MachineState } from '../../../../.vowen/scripts/setup/offload-providers.mts'

const scriptPath = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/setup/offload-providers.mts',
    import.meta.url,
  ),
)

interface OffloadChildOptions {
  readonly args?: readonly string[] | undefined
  readonly env?: Record<string, string | undefined> | undefined
  readonly settingsContent?: string | undefined
}

interface SpawnLogEntry {
  readonly args: string[]
  readonly command: string
  readonly shell?: boolean | undefined
}

function runOffloadChild(
  dir: string,
  options: OffloadChildOptions = {},
): {
  readonly aiClientCalls: unknown[]
  readonly spawnCalls: SpawnLogEntry[]
  readonly status: number | null
  readonly stderr: string
  readonly stdout: string
} {
  const claudeHome = path.join(dir, 'claude-home')
  mkdirSync(claudeHome, { recursive: true })
  if (options.settingsContent !== undefined) {
    writeFileSync(
      path.join(claudeHome, 'settings.json'),
      options.settingsContent,
      'utf8',
    )
  }

  const spawnLog = path.join(dir, 'spawn-calls.jsonl')
  const aiClientLog = path.join(dir, 'ai-client-calls.jsonl')
  const childProcessMock = path.join(dir, 'mock-child-process.mjs')
  const pathsMock = path.join(dir, 'mock-paths.mjs')
  const platformMock = path.join(dir, 'mock-platform.mjs')
  const runtimeMock = path.join(dir, 'mock-runtime.mjs')
  const executableMock = path.join(dir, 'mock-executable.mjs')
  const odaiMock = path.join(dir, 'mock-odai.mjs')
  const aiClientsMock = path.join(dir, 'mock-ai-clients.mjs')
  const scriptOutputMock = path.join(dir, 'mock-script-output.mjs')
  const preload = path.join(dir, 'preload.mjs')

  const realScriptOutputUrl = pathToFileURL(
    fileURLToPath(
      new URL(
        '../../../../.vowen/scripts/process/script-output.mts',
        import.meta.url,
      ),
    ),
  ).href

  writeFileSync(
    scriptOutputMock,
    `import { getScriptLogger as realGetScriptLogger, scriptStdio } from ${JSON.stringify(realScriptOutputUrl)}
export { scriptStdio }
export function getScriptLogger(opts) {
  const base = realGetScriptLogger(opts)
  return {
    ...base,
    success(message) {
      base.log(message)
    },
  }
}
`,
  )

  writeFileSync(
    childProcessMock,
    `import { EventEmitter } from 'node:events'
import { appendFileSync } from 'node:fs'

export function spawn(command, args, opts) {
  appendFileSync(
    process.env.MOCK_SPAWN_LOG,
    JSON.stringify({ command, args, shell: opts?.shell }) + '\\n',
  )
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stdout.setEncoding = () => {}
  child.stderr = new EventEmitter()
  child.stderr.setEncoding = () => {}

  queueMicrotask(() => {
    if (command === 'security') {
      const account = args[args.length - 1]
      const mode = JSON.parse(process.env.MOCK_KEYCHAIN_MODES || '{}')[account] || 'missing'
      if (mode === 'error') {
        child.emit('error', new Error('security unavailable'))
        return
      }
      if (mode === 'ok') {
        child.stdout.emit('data', 'present\\n')
        child.emit('close', 0, null)
        return
      }
      child.stderr.emit('data', 'SecKeychainSearchCopyNext: not found\\n')
      child.emit('close', 44, null)
      return
    }
    if (command === 'pnpm') {
      const pnpmMode = process.env.MOCK_PNPM_MODE || 'ok'
      if (pnpmMode === 'ok') {
        child.stdout.emit('data', 'installed\\n')
        child.emit('close', 0, null)
        return
      }
      child.stderr.emit('data', 'pnpm add failed\\n')
      child.emit('close', 1, null)
      return
    }
    child.emit('close', 1, null)
  })
  return child
}
`,
  )

  writeFileSync(
    pathsMock,
    `export const CLAUDE_HOME = ${JSON.stringify(claudeHome)}\n`,
  )

  writeFileSync(
    platformMock,
    `export function isWin32() {
  return process.env.MOCK_WIN32 === '1'
}
`,
  )

  writeFileSync(
    runtimeMock,
    `export function getEnvValue(name) {
  const value = process.env[name]
  return value && value.length > 0 ? value : undefined
}
`,
  )

  writeFileSync(
    executableMock,
    `export function whichSync(name) {
  const bins = JSON.parse(process.env.MOCK_WHICH_BINS || '[]')
  return bins.includes(name) ? '/mock/bin/' + name : undefined
}
`,
  )

  writeFileSync(
    odaiMock,
    `export function odaiServerUrl() {
  return 'http://127.0.0.1:8080'
}
export async function odaiServerAnswers() {
  return process.env.MOCK_ODAI_SERVER_UP === '1'
}
export function resolveOdaiBin() {
  return process.env.MOCK_ODAI_BIN || undefined
}
`,
  )

  writeFileSync(
    aiClientsMock,
    `import { appendFileSync } from 'node:fs'
export function resolveManagedAiClient(name) {
  if (name === 'opencode' && process.env.MOCK_MANAGED_OPENCODE === '1') {
    return '/mock/managed/opencode'
  }
  return undefined
}
export async function main(opts) {
  appendFileSync(
    process.env.MOCK_AI_CLIENT_LOG,
    JSON.stringify(opts) + '\\n',
  )
  return 0
}
`,
  )

  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/offload-providers.mts')) {
      if (specifier === 'node:child_process') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(childProcessMock).href)} }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(pathsMock).href)} }
      }
      if (specifier === '../constants/platform.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(platformMock).href)} }
      }
      if (specifier === '../paths/runtime.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(runtimeMock).href)} }
      }
      if (specifier === './security/lib/executable.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(executableMock).href)} }
      }
      if (specifier === '../ai/odai.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(odaiMock).href)} }
      }
      if (specifier === './ai-clients/index.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(aiClientsMock).href)} }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(scriptOutputMock).href)} }
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    FIREWORKS_API_KEY: '',
    MOCK_AI_CLIENT_LOG: aiClientLog,
    MOCK_SPAWN_LOG: spawnLog,
    SYNTHETIC_API_KEY: '',
    TYPESAFE_API_KEY: '',
    ...options.env,
  }

  const result = spawnSync(
    process.execPath,
    ['--import', preload, scriptPath, ...(options.args ?? [])],
    { encoding: 'utf8', env },
  )

  const spawnCalls = existsSync(spawnLog)
    ? readFileSync(spawnLog, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line) as SpawnLogEntry)
    : []
  const aiClientCalls = existsSync(aiClientLog)
    ? readFileSync(aiClientLog, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line) as unknown)
    : []

  return {
    aiClientCalls,
    spawnCalls,
    status: result.status,
    stderr: result.stderr,
    stdout: result.stdout,
  }
}

describe('offload-providers.mts', () => {
  it('exports CLI_PINS, SCRIPT_META, interactiveQueue, and readinessTable', () => {
    assert.equal(CLI_PINS['odai'], '@vowen/odai@0.2.1')
    assert.equal(SCRIPT_META.json, 'result')
    assert.match(SCRIPT_META.describe, /provision the offload ladder/u)

    const allMissing: MachineState = {
      codexServerUp: false,
      fireworksKey: false,
      odaiBin: false,
      odaiServerUp: false,
      opencodeBin: false,
      syntheticKey: false,
      typesafeKey: false,
    }
    const missingQueue = interactiveQueue(allMissing)
    assert.equal(missingQueue.length, 5)
    assert.match(missingQueue[0]!, /^fireworks:/u)
    assert.match(missingQueue[1]!, /^synthetic:/u)
    assert.match(missingQueue[2]!, /^typesafe:/u)
    assert.match(missingQueue[3]!, /^opencode:/u)
    assert.match(missingQueue[4]!, /^odai:/u)

    const missingTable = readinessTable(allMissing)
    assert.equal(missingTable.length, 5)
    assert.equal(missingTable[0]!.ready, false)
    assert.equal(missingTable[1]!.ready, false)
    assert.equal(missingTable[2]!.ready, false)
    assert.equal(missingTable[3]!.ready, true)
    assert.match(missingTable[3]!.detail, /codex CLI absent/u)
    assert.equal(missingTable[4]!.ready, false)
    assert.equal(missingTable[4]!.detail, 'odai bin absent')

    const odaiBinNoServer: MachineState = {
      codexServerUp: true,
      fireworksKey: true,
      odaiBin: true,
      odaiServerUp: false,
      opencodeBin: true,
      syntheticKey: true,
      typesafeKey: true,
    }
    assert.deepEqual(interactiveQueue(odaiBinNoServer), [
      'odai backend: start llama-server on 127.0.0.1:8080 with a model loaded (odai answers 69 - clean skip - until one answers)',
    ])
    const noServerTable = readinessTable(odaiBinNoServer)
    assert.match(noServerTable[3]!.detail, /codex CLI present/u)
    assert.match(noServerTable[4]!.detail, /no llama-server answering/u)

    const allReady: MachineState = {
      ...odaiBinNoServer,
      odaiServerUp: true,
    }
    assert.deepEqual(interactiveQueue(allReady), [])
    const readyTable = readinessTable(allReady)
    assert.equal(
      readyTable.every(entry => entry.ready),
      true,
    )
    assert.equal(readyTable[4]!.detail, 'odai bin + llama-server answering')
  })

  it('answers --describe without side effects', () => {
    const desc = spawnSync(process.execPath, [scriptPath, '--describe'], {
      encoding: 'utf8',
    })
    assert.equal(desc.status, 0, desc.stderr)
    assert.match(desc.stdout, /provision the offload ladder/u)
  })

  it('reports readiness with --check using settings headers, keychain slots, and spawn error fallback', t => {
    const dirA = mkdtempSync(path.join(os.tmpdir(), 'vowen-offload-check-a-'))
    t.after(() => rmSync(dirA, { recursive: true, force: true }))

    const resA = runOffloadChild(dirA, {
      args: ['--check'],
      env: {
        MOCK_KEYCHAIN_MODES: JSON.stringify({
          'synthetic-api-key': 'error',
          'typesafe-api-key': 'missing',
        }),
        MOCK_WHICH_BINS: JSON.stringify([]),
      },
      settingsContent: JSON.stringify({
        env: { ANTHROPIC_CUSTOM_HEADERS: 'X-Fireworks-Api-Key: secret' },
      }),
    })
    assert.equal(resA.status, 0, resA.stderr)
    assert.match(resA.stdout, /READY\s+fireworks/u)
    assert.match(resA.stdout, /MISSING\s+synthetic/u)
    assert.match(resA.stdout, /MISSING\s+typesafe/u)
    assert.match(resA.stdout, /Steps only a human can clear/u)
    assert.equal(resA.aiClientCalls.length, 0)
    assert.equal(resA.spawnCalls.length, 2)

    const dirB = mkdtempSync(path.join(os.tmpdir(), 'vowen-offload-check-b-'))
    t.after(() => rmSync(dirB, { recursive: true, force: true }))
    const resB = runOffloadChild(dirB, {
      args: ['--check'],
      env: {
        MOCK_KEYCHAIN_MODES: JSON.stringify({
          'fireworks-api-key': 'ok',
        }),
        MOCK_MANAGED_OPENCODE: '1',
        MOCK_ODAI_BIN: '/mock/odai',
        MOCK_ODAI_SERVER_UP: '1',
        MOCK_WHICH_BINS: JSON.stringify(['codex']),
        SYNTHETIC_API_KEY: 'syn-key',
        TYPESAFE_API_KEY: 'ts-key',
      },
      settingsContent: '{invalid-json',
    })
    assert.equal(resB.status, 0, resB.stderr)
    assert.match(resB.stdout, /every configured AI provider is set up/u)
    assert.equal(resB.spawnCalls.length, 1)
    assert.equal(resB.spawnCalls[0]!.command, 'security')
  })

  it('installs missing CLIs when not in --check mode and handles install success and failure', t => {
    const dirOk = mkdtempSync(
      path.join(os.tmpdir(), 'vowen-offload-install-ok-'),
    )
    t.after(() => rmSync(dirOk, { recursive: true, force: true }))

    const okRes = runOffloadChild(dirOk, {
      env: {
        FIREWORKS_API_KEY: 'fw-key',
        MOCK_PNPM_MODE: 'ok',
        SYNTHETIC_API_KEY: 'syn-key',
        TYPESAFE_API_KEY: 'ts-key',
      },
    })
    assert.equal(okRes.status, 0, okRes.stderr)
    assert.deepEqual(okRes.aiClientCalls, [{ argv: ['install', 'opencode'] }])
    assert.equal(
      okRes.spawnCalls.some(
        c => c.command === 'pnpm' && c.args[2] === '@vowen/odai@0.2.1',
      ),
      true,
    )
    assert.match(okRes.stdout, /installing @vowen\/odai@0\.2\.1/u)
    assert.match(okRes.stdout, /odai installed/u)

    const dirFail = mkdtempSync(
      path.join(os.tmpdir(), 'vowen-offload-install-fail-'),
    )
    t.after(() => rmSync(dirFail, { recursive: true, force: true }))

    const failRes = runOffloadChild(dirFail, {
      env: {
        FIREWORKS_API_KEY: 'fw-key',
        MOCK_MANAGED_OPENCODE: '1',
        MOCK_PNPM_MODE: 'fail',
        MOCK_WIN32: '1',
        SYNTHETIC_API_KEY: 'syn-key',
        TYPESAFE_API_KEY: 'ts-key',
      },
    })
    assert.equal(failRes.status, 0, failRes.stderr)
    assert.equal(failRes.aiClientCalls.length, 0)
    const pnpmCall = failRes.spawnCalls.find(c => c.command === 'pnpm')
    assert.equal(pnpmCall?.shell, true)
    assert.match(failRes.stderr, /odai install failed/u)
  })
})
