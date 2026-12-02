import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const LINUX_MODULE_PATH = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/auth/keychain/linux.mts',
    import.meta.url,
  ),
)
const LINUX_MODULE_URL = pathToFileURL(LINUX_MODULE_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.auth.keychain.linux.mocks')

interface SpawnCall {
  command: string
  args: string[]
  options: Record<string, unknown>
}

interface LinuxMockState {
  spawnCalls: SpawnCall[]
  spawnImpl: (
    command: string,
    args: string[],
    options: Record<string, unknown>,
  ) => Promise<{ code: number | null; stdout: string }> & {
    process: { stdin?: { end: (data: string) => void } }
  }
}

const mockState: LinuxMockState = {
  spawnCalls: [],
  spawnImpl: (command, args, options) => {
    mockState.spawnCalls.push({ command, args, options })
    const promise = Promise.resolve({ code: 0, stdout: '' }) as Promise<{
      code: number | null
      stdout: string
    }> & {
      process: { stdin?: { end: (data: string) => void } }
    }
    promise.process = { stdin: { end: () => undefined } }
    return promise
  },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = mockState

const CHILD_PROCESS_MOCK_URL = `data:text/javascript,${encodeURIComponent(`
const state = globalThis[Symbol.for('vowen.test.auth.keychain.linux.mocks')]
export function spawn(command, args, options) {
  return state.spawnImpl(command, args, options)
}
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL === LINUX_MODULE_URL &&
      specifier === '../../process/child-process.mts'
    ) {
      return { shortCircuit: true, url: CHILD_PROCESS_MOCK_URL }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
})

const { deleteLinuxSecret, readLinuxSecret, writeLinuxSecret } =
  await import('../../../../../.vowen/scripts/auth/keychain/linux.mts')

test('readLinuxSecret trims output, ignores empty values, and returns undefined on failure', async () => {
  const calls: Array<{ args: readonly string[]; input: string | undefined }> =
    []

  const secret = await readLinuxSecret('vowen-svc', 'alice', {
    run: async (args, input) => {
      calls.push({ args, input })
      return { status: 0, stdout: '  token-123 \n' }
    },
  })
  assert.equal(secret, 'token-123')
  assert.deepEqual(calls, [
    {
      args: ['lookup', 'service', 'vowen-svc', 'user', 'alice'],
      input: undefined,
    },
  ])

  const blank = await readLinuxSecret('vowen-svc', 'alice', {
    run: async () => ({ status: 0, stdout: '  \n' }),
  })
  assert.equal(blank, undefined)

  const missing = await readLinuxSecret('vowen-svc', 'alice', {
    run: async () => ({ status: 1, stdout: 'ignored' }),
  })
  assert.equal(missing, undefined)
})

test('writeLinuxSecret passes label and value to secret-tool and throws on non-zero status', async () => {
  const calls: Array<{ args: readonly string[]; input: string | undefined }> =
    []

  await writeLinuxSecret('vowen-svc', 'alice', 'secret-val', {
    run: async (args, input) => {
      calls.push({ args, input })
      return { status: 0, stdout: '' }
    },
  })
  assert.deepEqual(calls, [
    {
      args: [
        'store',
        '--label=vowen-svc credential',
        'service',
        'vowen-svc',
        'user',
        'alice',
      ],
      input: 'secret-val',
    },
  ])

  await assert.rejects(
    async () =>
      await writeLinuxSecret('vowen-svc', 'alice', 'secret-val', {
        run: async () => ({ status: 1, stdout: '' }),
      }),
    /Secret Service storage failed/,
  )
})

test('deleteLinuxSecret returns removed on status 0 and absent otherwise', async () => {
  const calls: Array<{ args: readonly string[]; input: string | undefined }> =
    []

  const removed = await deleteLinuxSecret('vowen-svc', 'alice', {
    run: async (args, input) => {
      calls.push({ args, input })
      return { status: 0, stdout: '' }
    },
  })
  assert.equal(removed, 'removed')
  assert.deepEqual(calls, [
    {
      args: ['clear', 'service', 'vowen-svc', 'user', 'alice'],
      input: undefined,
    },
  ])

  const absent = await deleteLinuxSecret('vowen-svc', 'alice', {
    run: async () => ({ status: 2, stdout: '' }),
  })
  assert.equal(absent, 'absent')
})

test('default runSecretTool spawns secret-tool, writes stdin when provided, and handles spawn errors', async () => {
  mockState.spawnCalls = []
  const endedInputs: string[] = []

  mockState.spawnImpl = (command, args, options) => {
    mockState.spawnCalls.push({ command, args, options })
    const promise = Promise.resolve({
      code: 0,
      stdout: ' stored-secret\n',
    }) as Promise<{ code: number | null; stdout: string }> & {
      process: { stdin?: { end: (data: string) => void } }
    }
    promise.process = {
      stdin: {
        end: data => {
          endedInputs.push(data)
        },
      },
    }
    return promise
  }

  assert.equal(await readLinuxSecret('svc', 'acct'), 'stored-secret')
  await writeLinuxSecret('svc', 'acct', 'pw-1')
  assert.deepEqual(endedInputs, ['pw-1'])
  assert.equal(mockState.spawnCalls[0]?.command, 'secret-tool')
  assert.deepEqual(mockState.spawnCalls[0]?.options, {
    throws: false,
    stdio: ['pipe', 'pipe', 'pipe'],
  })

  mockState.spawnImpl = () => {
    const promise = Promise.resolve({ code: 0, stdout: '' }) as Promise<{
      code: number | null
      stdout: string
    }> & {
      process: { stdin?: { end: (data: string) => void } }
    }
    promise.process = {}
    return promise
  }
  await writeLinuxSecret('svc', 'acct', 'pw-no-stdin')

  mockState.spawnImpl = () => {
    const promise = Promise.reject(new Error('ENOENT')) as Promise<{
      code: number | null
      stdout: string
    }> & {
      process: { stdin?: { end: (data: string) => void } }
    }
    promise.process = {}
    return promise
  }
  assert.equal(await deleteLinuxSecret('svc', 'acct'), 'absent')
})
