import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

interface LogEntry {
  level: 'fail' | 'info' | 'success'
  message: string
}

interface ExecFileCall {
  args: readonly string[]
  file: string
  options: unknown
}

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface PromoteMockState {
  execFileCalls: ExecFileCall[]
  execFileHandler: (
    file: string,
    args: readonly string[],
    options: unknown,
  ) => Promise<{ stdout: string | undefined }>
  logs: LogEntry[]
  scriptArgs: string[]
  sleepCalls: number[]
  spawnCalls: SpawnCall[]
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => EventEmitter
}

const tempDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-promote-'))
const tempPackageJson = path.join(tempDir, 'package.json')
writeFileSync(tempPackageJson, JSON.stringify({ name: '@vowen/promote-test' }))

const MOCK_KEY = Symbol.for('vowen.test.npmPromoteMocks')
const mockState: PromoteMockState = {
  execFileCalls: [],
  execFileHandler: async () => ({ stdout: '' }),
  logs: [],
  scriptArgs: [],
  sleepCalls: [],
  spawnCalls: [],
  spawnHandler: () => {
    const emitter = new EventEmitter()
    queueMicrotask(() => emitter.emit('close', 0))
    return emitter
  },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:promote-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmPromoteMocks')]
          export function execFile(file, args, optionsOrCb, maybeCb) {
            const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb
            const options = typeof optionsOrCb === 'function' ? undefined : optionsOrCb
            state.execFileCalls.push({ file, args, options })
            state.execFileHandler(file, args, options).then(
              result => queueMicrotask(() => cb(null, result)),
              err => queueMicrotask(() => cb(err)),
            )
          }
          export function spawn(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:promote-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmPromoteMocks')]
          export function getScriptArgs() {
            return state.scriptArgs
          }
          export function scriptStdio(stdio) {
            return stdio
          }
          export function getScriptLogger() {
            return {
              info: message => state.logs.push({ level: 'info', message }),
              fail: message => state.logs.push({ level: 'fail', message }),
              success: message => state.logs.push({ level: 'success', message }),
            }
          }
        `,
      }
    }
    if (url === 'mock:promote-timers') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmPromoteMocks')]
          export async function sleep(ms) {
            state.sleepCalls.push(ms)
          }
        `,
      }
    }
    if (url === 'mock:promote-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const PACKAGE_JSON = ${JSON.stringify(tempPackageJson)}`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/registry/npm/promote.mts')
    ) {
      if (specifier === 'node:child_process') {
        return { shortCircuit: true, url: 'mock:promote-child-process' }
      }
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:promote-script-output' }
      }
      if (specifier === '../../promises/timers.mts') {
        return { shortCircuit: true, url: 'mock:promote-timers' }
      }
      if (specifier === '../../paths.mts') {
        return { shortCircuit: true, url: 'mock:promote-paths' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  SCRIPT_META,
  exitCodeOf,
  flag,
  main,
  publishedVersion,
  runInherit,
  toolVersion,
} = await import('../../../../../.vowen/scripts/registry/npm/promote.mts')

test.after(() => {
  process.exitCode = undefined
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempDir, { recursive: true, force: true })
})

function resetMocks(): void {
  mockState.execFileCalls.length = 0
  mockState.execFileHandler = async () => ({ stdout: '' })
  mockState.logs.length = 0
  mockState.scriptArgs = []
  mockState.sleepCalls.length = 0
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = () => {
    const emitter = new EventEmitter()
    queueMicrotask(() => emitter.emit('close', 0))
    return emitter
  }
  process.exitCode = undefined
}

function withPlatform<T>(
  platform: NodeJS.Platform,
  tty: boolean,
  fn: () => Promise<T>,
): Promise<T> {
  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
  const originalTty = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY')
  Object.defineProperty(process, 'platform', {
    configurable: true,
    value: platform,
  })
  Object.defineProperty(process.stdout, 'isTTY', {
    configurable: true,
    value: tty,
  })
  return fn().finally(() => {
    if (originalPlatform) {
      Object.defineProperty(process, 'platform', originalPlatform)
    }
    if (originalTty) {
      Object.defineProperty(process.stdout, 'isTTY', originalTty)
    }
  })
}

test('flag and exitCodeOf parse argv and spawn errors safely', () => {
  assert.equal(flag(['--version', '1.2.3'], '--version'), '1.2.3')
  assert.equal(flag(['--dry-run'], '--version'), undefined)

  assert.equal(exitCodeOf({ code: 1 }), undefined)
  assert.equal(exitCodeOf(Object.assign(new Error('failed'), { code: 3 })), 3)
  assert.equal(
    exitCodeOf(Object.assign(new Error('enoent'), { code: 'ENOENT' })),
    undefined,
  )
})

test('runInherit captures close codes and error events', async () => {
  resetMocks()
  mockState.spawnHandler = () => {
    const emitter = new EventEmitter()
    queueMicrotask(() => emitter.emit('close', 0))
    return emitter
  }
  assert.equal(await runInherit('pnpm', ['--version']), 0)
  assert.equal(mockState.spawnCalls[0]?.command, 'pnpm')
  assert.deepEqual(mockState.spawnCalls[0]?.args, ['--version'])

  mockState.spawnHandler = () => {
    const emitter = new EventEmitter()
    queueMicrotask(() => emitter.emit('close', null))
    return emitter
  }
  assert.equal(await runInherit('pnpm', ['--version']), 1)

  mockState.spawnHandler = () => {
    const emitter = new EventEmitter()
    queueMicrotask(() =>
      emitter.emit('error', Object.assign(new Error('exit'), { code: 7 })),
    )
    return emitter
  }
  assert.equal(await runInherit('pnpm', ['--version']), 7)

  mockState.spawnHandler = () => {
    const emitter = new EventEmitter()
    queueMicrotask(() =>
      emitter.emit(
        'error',
        Object.assign(new Error('missing'), { code: 'ENOENT' }),
      ),
    )
    return emitter
  }
  assert.equal(await runInherit('pnpm', ['--version']), 1)
})

test('toolVersion and publishedVersion normalize stdout and handle rejections', async () => {
  resetMocks()
  mockState.execFileHandler = async () => ({ stdout: '11.19.0\n' })
  assert.equal(await toolVersion('pnpm'), '11.19.0')

  mockState.execFileHandler = async () => ({ stdout: 'not-a-version' })
  assert.equal(await toolVersion('pnpm'), undefined)

  mockState.execFileHandler = async () => ({ stdout: undefined })
  assert.equal(await toolVersion('pnpm'), undefined)

  mockState.execFileHandler = async () => {
    throw new Error('ENOENT')
  }
  assert.equal(await toolVersion('pnpm'), undefined)

  mockState.execFileHandler = async () => ({ stdout: '2.3.4\n' })
  assert.equal(await publishedVersion('@vowen/promote-test'), '2.3.4')

  mockState.execFileHandler = async () => ({ stdout: '  \n' })
  assert.equal(await publishedVersion('@vowen/promote-test'), undefined)

  mockState.execFileHandler = async () => ({ stdout: undefined })
  assert.equal(await publishedVersion('@vowen/promote-test'), undefined)

  mockState.execFileHandler = async () => {
    throw new Error('network error')
  }
  assert.equal(await publishedVersion('@vowen/promote-test'), undefined)
})

test('main validates required flags and exits early when already public', async () => {
  resetMocks()
  mockState.scriptArgs = []
  await main()
  assert.equal(process.exitCode, 1)
  assert.equal(
    mockState.logs.some(
      l => l.level === 'fail' && l.message.includes('--version <x.y.z>'),
    ),
    true,
  )

  resetMocks()
  mockState.scriptArgs = ['--version', '1.2.3']
  mockState.execFileHandler = async () => ({ stdout: '1.2.3\n' })
  await main()
  assert.equal(process.exitCode, undefined)
  assert.equal(
    mockState.logs.some(
      l =>
        l.level === 'info' &&
        l.message === 'promote: @vowen/promote-test@1.2.3 is already public.',
    ),
    true,
  )

  resetMocks()
  mockState.scriptArgs = ['--version', '1.2.3']
  mockState.execFileHandler = async () => ({ stdout: '1.2.2\n' })
  await main()
  assert.equal(process.exitCode, 1)
  assert.equal(
    mockState.logs.some(
      l => l.level === 'fail' && l.message.includes('--stage-id <id>'),
    ),
    true,
  )
})

test('main handles unavailable OTP strategy and dry-run plans', async () => {
  resetMocks()
  mockState.scriptArgs = ['--version', '1.2.3', '--stage-id', 'stage-1']
  mockState.execFileHandler = async file => {
    if (file === 'npm') {
      return { stdout: '10.0.0\n' }
    }
    return { stdout: '10.0.0\n' }
  }
  await withPlatform('win32', false, async () => {
    await main()
  })
  assert.equal(process.exitCode, 1)
  assert.equal(
    mockState.logs.some(
      l =>
        l.level === 'fail' &&
        l.message.includes('no way to answer the 2FA challenge'),
    ),
    true,
  )

  resetMocks()
  mockState.scriptArgs = [
    '--version',
    '1.2.3',
    '--stage-id',
    'stage-1',
    '--dry-run',
  ]
  mockState.execFileHandler = async (file, args) => {
    if (file === 'npm' && args[0] === 'view') {
      return { stdout: '1.2.2\n' }
    }
    return { stdout: '11.19.0\n' }
  }
  await withPlatform('darwin', false, async () => {
    await main()
  })
  assert.equal(process.exitCode, undefined)
  assert.equal(mockState.spawnCalls.length, 0)
  assert.equal(
    mockState.logs.some(
      l =>
        l.level === 'info' &&
        l.message === 'promote: dry run — nothing executed.',
    ),
    true,
  )
})

test('main handles approve failures, polling timeouts, and successful promotion', async () => {
  // Approve command fails with non-zero exit code.
  resetMocks()
  mockState.scriptArgs = ['--version', '1.2.3', '--stage-id', 'stage-1']
  mockState.execFileHandler = async (file, args) => {
    if (file === 'npm' && args[0] === 'view') {
      return { stdout: '1.2.2\n' }
    }
    return { stdout: '11.19.0\n' }
  }
  mockState.spawnHandler = () => {
    const emitter = new EventEmitter()
    queueMicrotask(() => emitter.emit('close', 2))
    return emitter
  }
  await withPlatform('darwin', true, async () => {
    await main()
  })
  assert.equal(process.exitCode, 1)
  assert.equal(
    mockState.logs.some(
      l => l.level === 'fail' && l.message === 'promote: the approve exited 2.',
    ),
    true,
  )

  // Approve succeeds and registry serves the new version after one poll retry.
  resetMocks()
  mockState.scriptArgs = ['--version', '1.2.3', '--stage-id', 'stage-1']
  let viewAttempts = 0
  mockState.execFileHandler = async (file, args) => {
    if (file === 'npm' && args[0] === 'view') {
      viewAttempts += 1
      if (viewAttempts === 1) {
        return { stdout: '1.2.2\n' }
      }
      if (viewAttempts === 2) {
        return { stdout: '' }
      }
      return { stdout: '1.2.3\n' }
    }
    return { stdout: '11.19.0\n' }
  }
  await withPlatform('darwin', false, async () => {
    await main()
  })
  assert.equal(process.exitCode, undefined)
  assert.deepEqual(mockState.sleepCalls, [6000])
  assert.equal(
    mockState.logs.some(
      l =>
        l.level === 'success' &&
        l.message === 'promote: @vowen/promote-test@1.2.3 is public.',
    ),
    true,
  )

  // Approve succeeds, but registry never serves the expected version (exhausts 20 attempts).
  resetMocks()
  mockState.scriptArgs = ['--version', '1.2.3', '--stage-id', 'stage-1']
  mockState.execFileHandler = async (file, args) => {
    if (file === 'npm' && args[0] === 'view') {
      return { stdout: '' }
    }
    return { stdout: '11.19.0\n' }
  }
  await withPlatform('darwin', false, async () => {
    await main()
  })
  assert.equal(process.exitCode, 1)
  assert.equal(mockState.sleepCalls.length, 20)
  assert.equal(
    mockState.logs.some(
      l =>
        l.level === 'fail' &&
        l.message ===
          'promote: the registry still serves nothing; expected 1.2.3.',
    ),
    true,
  )

  process.exitCode = undefined
  assert.equal(SCRIPT_META.json, 'result')
})
