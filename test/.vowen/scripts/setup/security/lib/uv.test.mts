import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { UV } from '../../../../../../.vowen/scripts/setup/security/lib/tool-config.mts'

interface SpawnCall {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
}

interface UvMockState {
  spawnCalls: SpawnCall[]
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => Promise<{
    code: number
    exitCode: number
    stdout: string | Buffer
    stderr: string | Buffer
  }>
}

const MOCK_KEY = Symbol.for('vowen.test.setupSecurityUvMocks')
const UV_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/setup/security/lib/uv.mts'),
).href

const mockState: UvMockState = {
  spawnCalls: [],
  spawnHandler: async () => ({
    code: 0,
    exitCode: 0,
    stdout: '',
    stderr: '',
  }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:setup-uv-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[${JSON.stringify(MOCK_KEY)}] || globalThis[Symbol.for('vowen.test.setupSecurityUvMocks')]
          export function spawn(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.split('?')[0] === UV_URL &&
      specifier === './child-process.mts'
    ) {
      return { shortCircuit: true, url: 'mock:setup-uv-child-process' }
    }
    return nextResolve(specifier, context)
  },
})

const { checkPinnedUvVersion } =
  await import('../../../../../../.vowen/scripts/setup/security/lib/uv.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = async () => ({
    code: 0,
    exitCode: 0,
    stdout: '',
    stderr: '',
  })
}

test('checkPinnedUvVersion returns true when binary reports pinned uv version', async () => {
  resetMocks()
  mockState.spawnHandler = async () => ({
    code: 0,
    exitCode: 0,
    stdout: `  uv ${UV.version} (abcdef123 2026-10-20)\n`,
    stderr: '',
  })

  const ok = await checkPinnedUvVersion('/usr/local/bin/uv')
  assert.equal(ok, true)
  assert.deepEqual(mockState.spawnCalls, [
    {
      command: '/usr/local/bin/uv',
      args: ['--version'],
      options: { stdio: 'pipe' },
    },
  ])
})

test('checkPinnedUvVersion returns false on version or binary mismatch', async () => {
  resetMocks()
  mockState.spawnHandler = async () => ({
    code: 0,
    exitCode: 0,
    stdout: 'uv 0.0.1\n',
    stderr: '',
  })
  assert.equal(await checkPinnedUvVersion('/usr/local/bin/uv'), false)

  mockState.spawnHandler = async () => ({
    code: 0,
    exitCode: 0,
    stdout: `other-tool ${UV.version}\n`,
    stderr: '',
  })
  assert.equal(await checkPinnedUvVersion('/usr/local/bin/other'), false)
})

test('checkPinnedUvVersion returns false when spawn rejects', async () => {
  resetMocks()
  mockState.spawnHandler = async () => {
    throw new Error('ENOENT')
  }

  assert.equal(await checkPinnedUvVersion('/missing/uv'), false)
})
