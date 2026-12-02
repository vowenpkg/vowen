import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test from 'node:test'

interface LoginMockState {
  closeCalls: number
  logs: string[]
  openCalls: string[]
  openImpl: (url: string) => Promise<void>
  questionCalls: string[]
  questionImpl: (prompt: string) => Promise<string>
  readlineCalls: Array<{ input: unknown; output: unknown }>
}

const MOCK_KEY = Symbol.for('vowen.test.mcpSlackLoginMocks')
const mockState: LoginMockState = {
  closeCalls: 0,
  logs: [],
  openCalls: [],
  openImpl: async () => {},
  questionCalls: [],
  questionImpl: async () => 'ready',
  readlineCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:slack-login-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpSlackLoginMocks')]
          export function getScriptLogger() {
            return {
              log: message => state.logs.push(message),
            }
          }
        `,
      }
    }
    if (url === 'mock:slack-login-open-url') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpSlackLoginMocks')]
          export async function openMcpAuthorizationUrl(url) {
            state.openCalls.push(url)
            return await state.openImpl(url)
          }
        `,
      }
    }
    if (url === 'mock:slack-login-readline') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpSlackLoginMocks')]
          export function createInterface(options) {
            state.readlineCalls.push(options)
            return {
              question: async prompt => {
                state.questionCalls.push(prompt)
                return await state.questionImpl(prompt)
              },
              close: () => {
                state.closeCalls += 1
              },
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/mcp/auth/slack/login.mts')
    ) {
      if (specifier === '../../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:slack-login-logger' }
      }
      if (specifier === '../../connection/open-url.mts') {
        return { shortCircuit: true, url: 'mock:slack-login-open-url' }
      }
      if (specifier === 'node:readline/promises') {
        return { shortCircuit: true, url: 'mock:slack-login-readline' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { signInToSlack } =
  await import('../../../../../../.vowen/scripts/mcp/auth/slack/login.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.closeCalls = 0
  mockState.logs.length = 0
  mockState.openCalls.length = 0
  mockState.openImpl = async () => {}
  mockState.questionCalls.length = 0
  mockState.questionImpl = async () => 'ready'
  mockState.readlineCalls.length = 0
}

async function withStdinTty<T>(
  isTTY: boolean | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  const original = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
  Object.defineProperty(process.stdin, 'isTTY', {
    configurable: true,
    value: isTTY,
    writable: true,
  })
  try {
    return await fn()
  } finally {
    if (original) {
      Object.defineProperty(process.stdin, 'isTTY', original)
    } else {
      delete (process.stdin as { isTTY?: boolean }).isTTY
    }
  }
}

test('signInToSlack continues with native client when browser opener rejects with Error or non-Error', async () => {
  resetMocks()
  mockState.openImpl = async () => {
    throw new Error('Could not open browser')
  }
  assert.equal(await signInToSlack(), true)
  assert.deepEqual(mockState.openCalls, ['https://sigil.app'])
  assert.deepEqual(mockState.logs, [
    'Could not open browser',
    'Continuing with Slack authentication in the native client.',
  ])

  resetMocks()
  mockState.openImpl = async () => {
    throw 'non-error failure'
  }
  assert.equal(await signInToSlack(), true)
  assert.deepEqual(mockState.logs, [
    'The Sigil browser opener failed.',
    'Continuing with Slack authentication in the native client.',
  ])
})

test('signInToSlack returns false when stdin is not a TTY', async () => {
  resetMocks()
  const result = await withStdinTty(false, () => signInToSlack())
  assert.equal(result, false)
  assert.equal(mockState.readlineCalls.length, 0)
  assert.deepEqual(mockState.logs, [
    'Sigil was sent to your default browser. Complete sign-in and open Slack for your workspace. Complete any security-key prompt in the browser.',
    'Human sign-in is pending. After you finish, run pnpm mcp slack. Select the intended Slack workspace during consent.',
  ])
})

test('signInToSlack prompts TTY user, matches ready case-insensitively, and closes readline interface', async () => {
  resetMocks()
  mockState.questionImpl = async () => '  ReAdY  '
  const accepted = await withStdinTty(true, () => signInToSlack())
  assert.equal(accepted, true)
  assert.equal(mockState.closeCalls, 1)
  assert.equal(mockState.readlineCalls.length, 1)
  assert.equal(mockState.readlineCalls[0]?.input, process.stdin)
  assert.equal(mockState.readlineCalls[0]?.output, process.stderr)
  assert.match(mockState.questionCalls[0] ?? '', /type ready/)

  resetMocks()
  mockState.questionImpl = async () => ''
  const declined = await withStdinTty(true, () => signInToSlack())
  assert.equal(declined, false)
  assert.equal(mockState.closeCalls, 1)

  resetMocks()
  mockState.questionImpl = async () => {
    throw new Error('stdin aborted')
  }
  await assert.rejects(
    () => withStdinTty(true, () => signInToSlack()),
    /stdin aborted/,
  )
  assert.equal(mockState.closeCalls, 1)
})
