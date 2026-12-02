import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

interface LogoutMockState {
  commandCalls: Array<{
    config: Record<string, unknown>
    invocation: { args: readonly string[]; command: string }
  }>
  commandResult: { code?: number | undefined; outcome: string; stdout: string }
  logs: Array<{ level: 'fail' | 'log'; message: string }>
}

const MOCK_KEY = Symbol.for('vowen.test.mcpSlackLogoutMocks')
const mockState: LogoutMockState = {
  commandCalls: [],
  commandResult: { code: 0, outcome: 'completed', stdout: '' },
  logs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:slack-logout-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpSlackLogoutMocks')]
          export function getScriptLogger() {
            return {
              log: message => state.logs.push({ level: 'log', message }),
              fail: message => state.logs.push({ level: 'fail', message }),
            }
          }
        `,
      }
    }
    if (url === 'mock:slack-logout-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpSlackLogoutMocks')]
          export async function runMcpCommand(invocation, config) {
            state.commandCalls.push({ invocation, config })
            return state.commandResult
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/mcp/auth/slack/logout.mts')
    ) {
      if (specifier === '../../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:slack-logout-logger' }
      }
      if (specifier === '../../connection/process.mts') {
        return { shortCircuit: true, url: 'mock:slack-logout-process' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { signOutOfSlack } =
  await import('../../../../../../.vowen/scripts/mcp/auth/slack/logout.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.commandCalls.length = 0
  mockState.commandResult = { code: 0, outcome: 'completed', stdout: '' }
  mockState.logs.length = 0
}

test('signOutOfSlack logs success and returns 0 when logout completes with code 0', async () => {
  resetMocks()
  const code = await signOutOfSlack('Claude Code', 'claude', '/tmp/work', 5000)
  assert.equal(code, 0)
  assert.deepEqual(mockState.commandCalls, [
    {
      config: { cwd: '/tmp/work', timeoutMs: 5000 },
      invocation: { args: ['mcp', 'logout', 'feet-slack'], command: 'claude' },
    },
  ])
  assert.deepEqual(mockState.logs, [
    { level: 'log', message: 'Logged out of hosted Slack MCP in Claude Code.' },
  ])
})

test('signOutOfSlack logs failure and returns non-zero code or 1 fallback on failure', async () => {
  resetMocks()
  mockState.commandResult = { code: 3, outcome: 'completed', stdout: '' }
  assert.equal(await signOutOfSlack('Codex', 'codex', '/tmp/work', 4000), 3)
  assert.deepEqual(mockState.logs, [
    {
      level: 'fail',
      message:
        'Slack logout failed through Codex. Run `pnpm mcp slack` to inspect the native connection.',
    },
  ])

  resetMocks()
  mockState.commandResult = { code: 0, outcome: 'timed-out', stdout: '' }
  assert.equal(await signOutOfSlack('Codex', 'codex', '/tmp/work', 4000), 1)

  resetMocks()
  mockState.commandResult = { code: undefined, outcome: 'failed', stdout: '' }
  assert.equal(await signOutOfSlack('Codex', 'codex', '/tmp/work', 4000), 1)

  resetMocks()
  mockState.commandResult = { code: -2, outcome: 'completed', stdout: '' }
  assert.equal(await signOutOfSlack('Codex', 'codex', '/tmp/work', 4000), 1)
})
