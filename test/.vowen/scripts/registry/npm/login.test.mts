import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as LoginModule from '../../../../../.vowen/scripts/registry/npm/login.mts'
import type { NpmPublishContext } from '../../../../../.vowen/scripts/registry/npm/publish-context.mts'

interface MockState {
  logs: Array<{ level: 'fail' | 'log'; message: string }>
  runCaptureCalls: Array<{
    args: readonly string[]
    cmd: string
    cwd: string
    options: Record<string, unknown> | undefined
  }>
  runCaptureImpl: () => Promise<{
    code: number
    stderr?: string
    stdout: string
  }>
  scratchCwd: string
  stageCommand: {
    argsPrefix: readonly string[]
    command: string
    env: NodeJS.ProcessEnv
  }
  webAuthCalls: Array<Record<string, unknown>>
  webAuthImpl: () => Promise<number>
}

const MOCK_KEY = Symbol.for('vowen.test.npmLoginMocks')
const mockState: MockState = {
  logs: [],
  runCaptureCalls: [],
  runCaptureImpl: async () => ({ code: 0, stdout: 'alice\n' }),
  scratchCwd: '/tmp/vowen-npm-scratch',
  stageCommand: {
    argsPrefix: ['--silent'],
    command: '/mock/bin/npm',
    env: { MOCK_NPM_ENV: '1' },
  },
  webAuthCalls: [],
  webAuthImpl: async () => 0,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const targetUrl = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/registry/npm/login.mts'),
).href

const WRAPPER_SOURCES = new Map<string, string>([
  [
    'mock:login-web-auth',
    `
      const state = globalThis[Symbol.for('vowen.test.npmLoginMocks')]
      export async function runNpmWebAuth(config) {
        state.webAuthCalls.push(config)
        return await state.webAuthImpl()
      }
    `,
  ],
  [
    'mock:login-npm-shared',
    `
      const state = globalThis[Symbol.for('vowen.test.npmLoginMocks')]
      export function npmScratchCwd() {
        return state.scratchCwd
      }
    `,
  ],
  [
    'mock:login-registry-shared',
    `
      const state = globalThis[Symbol.for('vowen.test.npmLoginMocks')]
      export const logger = {
        fail: message => state.logs.push({ level: 'fail', message }),
        log: message => state.logs.push({ level: 'log', message }),
      }
      export async function runCapture(cmd, args, cwd, options) {
        state.runCaptureCalls.push({ args: [...args], cmd, cwd, options })
        return await state.runCaptureImpl()
      }
    `,
  ],
  [
    'mock:login-stage-command',
    `
      const state = globalThis[Symbol.for('vowen.test.npmLoginMocks')]
      export function resolveNpmStageCommand() {
        return state.stageCommand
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
    if (context.parentURL === targetUrl) {
      if (specifier === '../../npm/auth/run.mts') {
        return { shortCircuit: true, url: 'mock:login-web-auth' }
      }
      if (specifier === './shared.mts') {
        return { shortCircuit: true, url: 'mock:login-npm-shared' }
      }
      if (specifier === '../shared.mts') {
        return { shortCircuit: true, url: 'mock:login-registry-shared' }
      }
      if (specifier === './stage-command.mts') {
        return { shortCircuit: true, url: 'mock:login-stage-command' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { ensureNpmLogin } =
  (await import('../../../../../.vowen/scripts/registry/npm/login.mts')) as typeof LoginModule

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.logs.length = 0
  mockState.runCaptureCalls.length = 0
  mockState.webAuthCalls.length = 0
  mockState.runCaptureImpl = async () => ({ code: 0, stdout: 'alice\n' })
  mockState.webAuthImpl = async () => 0
}

test('ensureNpmLogin returns true immediately when whoami succeeds', async () => {
  resetMocks()
  const ok = await ensureNpmLogin()
  assert.equal(ok, true)
  assert.deepEqual(mockState.runCaptureCalls, [
    {
      args: ['--silent', 'whoami'],
      cmd: '/mock/bin/npm',
      cwd: '/tmp/vowen-npm-scratch',
      options: { env: { MOCK_NPM_ENV: '1' } },
    },
  ])
  assert.equal(mockState.webAuthCalls.length, 0)
  assert.equal(mockState.logs.length, 0)
})

test('ensureNpmLogin runs shared browser login and returns true on success', async () => {
  resetMocks()
  mockState.runCaptureImpl = async () => ({ code: 1, stdout: '' })
  mockState.webAuthImpl = async () => 0
  const publishContext = { kind: 'approve' } as unknown as NpmPublishContext

  const ok = await ensureNpmLogin({ publishContext })
  assert.equal(ok, true)
  assert.deepEqual(mockState.logs, [
    {
      level: 'log',
      message: 'Not logged in to npm — starting the shared browser login…',
    },
  ])
  assert.equal(mockState.webAuthCalls.length, 1)
  assert.deepEqual(mockState.webAuthCalls[0], {
    argv: ['login'],
    cwd: '/tmp/vowen-npm-scratch',
    env: process.env,
    platform: process.platform,
    publishContext,
  })
})

test('ensureNpmLogin logs failure and returns false when browser login exits non-zero', async () => {
  resetMocks()
  mockState.runCaptureImpl = async () => ({ code: 1, stdout: '' })
  mockState.webAuthImpl = async () => 2

  const ok = await ensureNpmLogin()
  assert.equal(ok, false)
  assert.deepEqual(mockState.logs, [
    {
      level: 'log',
      message: 'Not logged in to npm — starting the shared browser login…',
    },
    {
      level: 'fail',
      message:
        'npm login exited 2. Resolve the npm CLI authentication error shown above, then retry.',
    },
  ])
})
