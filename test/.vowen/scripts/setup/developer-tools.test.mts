import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type { Logger } from '../../../../.vowen/scripts/logger/logger.mts'
import type {
  RunCommand,
  RunCommandResult,
} from '../../../../.vowen/scripts/setup/ecosystems.mts'

interface LogEntry {
  level: 'error' | 'fail' | 'info' | 'log' | 'success' | 'warn'
  message: string
}

interface ConfirmCall {
  default?: boolean
  message: string
}

interface DevToolsMockState {
  confirmCalls: ConfirmCall[]
  confirmResult: boolean
  inCI: boolean
}

const MOCK_KEY = Symbol.for('vowen.test.developerToolsMocks')
const mockState: DevToolsMockState = {
  confirmCalls: [],
  confirmResult: true,
  inCI: false,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:dev-tools-ci') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.developerToolsMocks')]
          export function isCI() {
            return state.inCI
          }
        `,
      }
    }
    if (url === 'mock:dev-tools-prompts') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.developerToolsMocks')]
          export async function confirm(config) {
            state.confirmCalls.push(config)
            return state.confirmResult
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/setup/developer-tools.mts')
    ) {
      if (specifier === '../env/ci.mts') {
        return { shortCircuit: true, url: 'mock:dev-tools-ci' }
      }
      if (specifier === '../stdio/prompts.mts') {
        return { shortCircuit: true, url: 'mock:dev-tools-prompts' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { setupDeveloperTools } =
  await import('../../../../.vowen/scripts/setup/developer-tools.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

function resetMocks(): void {
  mockState.confirmCalls.length = 0
  mockState.confirmResult = true
  mockState.inCI = false
}

function createStubLogger(): { entries: LogEntry[]; logger: Logger } {
  const entries: LogEntry[] = []
  const record =
    (level: LogEntry['level']) =>
    (message: string): void => {
      entries.push({ level, message })
    }
  return {
    entries,
    logger: {
      error: record('error'),
      fail: record('fail'),
      info: record('info'),
      log: record('log'),
      success: record('success'),
      warn: record('warn'),
    } as unknown as Logger,
  }
}

async function withTTY(
  stdinTTY: boolean,
  stdoutTTY: boolean,
  operation: () => Promise<void>,
): Promise<void> {
  const stdinDesc = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
  const stdoutDesc = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY')
  Object.defineProperty(process.stdin, 'isTTY', {
    configurable: true,
    value: stdinTTY,
  })
  Object.defineProperty(process.stdout, 'isTTY', {
    configurable: true,
    value: stdoutTTY,
  })
  try {
    await operation()
  } finally {
    if (stdinDesc) {
      Object.defineProperty(process.stdin, 'isTTY', stdinDesc)
    } else {
      delete (process.stdin as { isTTY?: boolean }).isTTY
    }
    if (stdoutDesc) {
      Object.defineProperty(process.stdout, 'isTTY', stdoutDesc)
    } else {
      delete (process.stdout as { isTTY?: boolean }).isTTY
    }
  }
}

test('setupDeveloperTools skips on non-macOS hosts', async () => {
  resetMocks()
  const { entries, logger } = createStubLogger()
  const commands: Array<{ command: string; args: readonly string[] }> = []
  const runCommand: RunCommand = async (command, args) => {
    commands.push({ command, args })
    return { exitCode: 0, stderr: '', stdout: '' }
  }

  const result = await setupDeveloperTools({
    logger,
    platform: 'linux',
    runCommand,
  })

  assert.deepEqual(result, {
    ok: true,
    reason: 'non-macOS host',
    skipped: true,
  })
  assert.equal(commands.length, 0)
  assert.deepEqual(entries, [
    {
      level: 'log',
      message: 'setup:developer-tools — skipped: non-macOS host',
    },
  ])
})

test('setupDeveloperTools skips locally when stdin or stdout is not a TTY', async () => {
  resetMocks()
  mockState.inCI = false

  for (const [stdinTTY, stdoutTTY] of [
    [false, true],
    [true, false],
  ] as const) {
    const { entries, logger } = createStubLogger()
    const commands: string[] = []
    await withTTY(stdinTTY, stdoutTTY, async () => {
      const result = await setupDeveloperTools({
        logger,
        platform: 'darwin',
        runCommand: async command => {
          commands.push(command)
          return { exitCode: 0, stderr: '', stdout: '' }
        },
      })
      assert.deepEqual(result, {
        ok: true,
        reason: 'no interactive terminal',
        skipped: true,
      })
    })
    assert.equal(commands.length, 0)
    assert.equal(mockState.confirmCalls.length, 0)
    assert.deepEqual(entries, [
      {
        level: 'log',
        message: 'setup:developer-tools — skipped: no interactive terminal',
      },
    ])
  }
})

test('setupDeveloperTools skips locally when the developer declines the prompt', async () => {
  resetMocks()
  mockState.inCI = false
  mockState.confirmResult = false
  const { entries, logger } = createStubLogger()
  const commands: string[] = []

  await withTTY(true, true, async () => {
    const result = await setupDeveloperTools({
      logger,
      platform: 'darwin',
      runCommand: async command => {
        commands.push(command)
        return { exitCode: 0, stderr: '', stdout: '' }
      },
    })
    assert.deepEqual(result, {
      ok: true,
      reason: 'developer declined',
      skipped: true,
    })
  })

  assert.equal(mockState.confirmCalls.length, 1)
  assert.equal(mockState.confirmCalls[0]?.default, true)
  assert.match(mockState.confirmCalls[0]?.message ?? '', /Developer Tools/u)
  assert.equal(commands.length, 0)
  assert.deepEqual(entries, [
    {
      level: 'log',
      message: 'setup:developer-tools — skipped: developer declined',
    },
  ])
})

test('setupDeveloperTools fails when sudo enrollment returns non-zero', async () => {
  resetMocks()
  mockState.inCI = true
  const { entries, logger } = createStubLogger()
  const commands: Array<{ command: string; args: readonly string[] }> = []

  const result = await setupDeveloperTools({
    logger,
    platform: 'darwin',
    runCommand: async (command, args) => {
      commands.push({ command, args })
      return { exitCode: 2, stderr: 'denied', stdout: '' }
    },
  })

  assert.deepEqual(result, {
    ok: false,
    reason: 'Developer Tools enrollment failed',
    skipped: false,
  })
  assert.deepEqual(commands, [
    {
      command: 'sudo',
      args: ['spctl', 'developer-mode', 'enable-terminal'],
    },
  ])
  assert.equal(entries[0]?.level, 'log')
  assert.equal(entries[1]?.level, 'fail')
  assert.match(entries[1]?.message ?? '', /exited 2/u)
})

test('setupDeveloperTools enables enrollment in CI without opening System Settings', async () => {
  resetMocks()
  mockState.inCI = true
  const { entries, logger } = createStubLogger()
  const commands: Array<{ command: string; args: readonly string[] }> = []

  const result = await setupDeveloperTools({
    logger,
    platform: 'darwin',
    runCommand: async (command, args) => {
      commands.push({ command, args })
      return { exitCode: 0, stderr: '', stdout: '' }
    },
  })

  assert.deepEqual(result, { ok: true, skipped: false })
  assert.deepEqual(commands, [
    {
      command: 'sudo',
      args: ['spctl', 'developer-mode', 'enable-terminal'],
    },
  ])
  assert.deepEqual(entries, [
    {
      level: 'log',
      message:
        'setup:developer-tools — requesting macOS Developer Tools enrollment',
    },
    {
      level: 'success',
      message: 'Developer Tools enrollment requested for the CI process tree.',
    },
  ])
})

test('setupDeveloperTools opens System Settings interactively and warns if open fails', async () => {
  resetMocks()
  mockState.inCI = false
  mockState.confirmResult = true

  for (const openExitCode of [0, 1]) {
    const { entries, logger } = createStubLogger()
    const commands: Array<{ command: string; args: readonly string[] }> = []
    const responses: Record<string, RunCommandResult> = {
      open: { exitCode: openExitCode, stderr: '', stdout: '' },
      sudo: { exitCode: 0, stderr: '', stdout: '' },
    }

    await withTTY(true, true, async () => {
      const result = await setupDeveloperTools({
        logger,
        platform: 'darwin',
        runCommand: async (command, args) => {
          commands.push({ command, args })
          return responses[command]!
        },
      })
      assert.deepEqual(result, { ok: true, skipped: false })
    })

    assert.deepEqual(commands, [
      {
        command: 'sudo',
        args: ['spctl', 'developer-mode', 'enable-terminal'],
      },
      {
        command: 'open',
        args: [
          'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy',
        ],
      },
    ])
    const warnings = entries.filter(entry => entry.level === 'warn')
    if (openExitCode === 0) {
      assert.equal(warnings.length, 0)
    } else {
      assert.equal(warnings.length, 1)
      assert.match(warnings[0]!.message, /System Settings could not be opened/u)
    }
    const successes = entries.filter(entry => entry.level === 'success')
    assert.equal(successes.length, 1)
    assert.match(successes[0]!.message, /enable this terminal/u)
  }
})

test('CLI entrypoint runs setupDeveloperTools and maps result.ok to exit code', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-dev-tools-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const scriptPath = path.resolve(
    process.cwd(),
    '.vowen/scripts/setup/developer-tools.mts',
  )
  const ecoMockPath = path.join(dir, 'ecosystems.mjs')
  const ciMockPath = path.join(dir, 'ci.mjs')
  const preloadPath = path.join(dir, 'preload.mjs')

  writeFileSync(
    ecoMockPath,
    `export function resolveEcosystemOptions() {
  const noop = () => {}
  return {
    commandExists: () => false,
    logger: { error: noop, fail: noop, info: noop, log: noop, success: noop, warn: noop },
    platform: process.env.VOWEN_TEST_PLATFORM || 'linux',
    repoRoot: process.cwd(),
    runCommand: async () => ({
      exitCode: Number(process.env.VOWEN_TEST_SUDO_EXIT || '0'),
      stderr: '',
      stdout: '',
    }),
  }
}
export function skipResult(logger, step, reason) {
  logger.log(step + ' — skipped: ' + reason)
  return { ok: true, reason, skipped: true }
}
`,
  )
  writeFileSync(ciMockPath, 'export function isCI() { return true }\n')
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/setup/developer-tools.mts')) {
      if (specifier === './ecosystems.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(ecoMockPath).href)} }
      }
      if (specifier === '../env/ci.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(ciMockPath).href)} }
      }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const okRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, scriptPath],
    {
      encoding: 'utf8',
      env: { ...process.env, VOWEN_TEST_PLATFORM: 'linux' },
    },
  )
  assert.equal(okRun.status, 0, okRun.stderr)

  const failRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, scriptPath],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        VOWEN_TEST_PLATFORM: 'darwin',
        VOWEN_TEST_SUDO_EXIT: '1',
      },
    },
  )
  assert.equal(failRun.status, 1, failRun.stderr)
})
