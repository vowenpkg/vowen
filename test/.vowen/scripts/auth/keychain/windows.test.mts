import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import os from 'node:os'
import process from 'node:process'
import test from 'node:test'

interface SpawnCall {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
  stdinData: string[]
}

interface WindowsMockState {
  spawnCalls: SpawnCall[]
  spawnHandler: (call: SpawnCall) => Promise<{
    code: number | null
    signal: null
    stdout: string
    stderr: string
  }>
}

const MOCK_KEY = Symbol.for('vowen.test.authKeychainWindowsMocks')
const mockState: WindowsMockState = {
  spawnCalls: [],
  spawnHandler: async () => ({
    code: 0,
    signal: null,
    stdout: '',
    stderr: '',
  }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:auth-windows-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.authKeychainWindowsMocks')]
          export function spawn(command, args = [], options = {}) {
            const stdinData = []
            const call = { command, args, options, stdinData }
            state.spawnCalls.push(call)
            const promise = Promise.resolve().then(() => state.spawnHandler(call))
            promise.process = {
              stdin: {
                end(chunk) {
                  if (chunk !== undefined) {
                    stdinData.push(String(chunk))
                  }
                },
              },
            }
            return promise
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/auth/keychain/windows.mts',
      ) &&
      specifier === '../../process/child-process.mts'
    ) {
      return { shortCircuit: true, url: 'mock:auth-windows-child-process' }
    }
    return nextResolve(specifier, context)
  },
})

const {
  deleteWindowsSecret,
  readWindowsSecret,
  windowsKeychainFilePath,
  writeWindowsSecret,
} = await import('../../../../../.vowen/scripts/auth/keychain/windows.mts')

test.after(() => {
  hooks.deregister()
})

function resetSpawnState(): void {
  mockState.spawnCalls = []
  mockState.spawnHandler = async () => ({
    code: 0,
    signal: null,
    stdout: '',
    stderr: '',
  })
}

function withEnvVar(
  t: test.TestContext,
  key: string,
  value: string | undefined,
): void {
  const hadKey = Object.hasOwn(process.env, key)
  const previous = process.env[key]
  if (value === undefined) {
    delete process.env[key]
  } else {
    process.env[key] = value
  }
  t.after(() => {
    if (hadKey && previous !== undefined) {
      process.env[key] = previous
    } else {
      delete process.env[key]
    }
  })
}

test('windowsKeychainFilePath resolves appData and APPDATA and validates components', t => {
  assert.equal(
    windowsKeychainFilePath('vowen-svc', 'acct-1', {
      appData: 'C:\\Users\\alice\\AppData\\Roaming',
    }),
    'C:\\Users\\alice\\AppData\\Roaming\\vowen-svc\\acct-1.enc',
  )

  withEnvVar(t, 'APPDATA', 'D:\\EnvAppData')
  assert.equal(
    windowsKeychainFilePath('vowen-svc', 'acct-2'),
    'D:\\EnvAppData\\vowen-svc\\acct-2.enc',
  )

  for (const invalid of ['', '.', 'foo..bar', 'a/b', 'a\\b', 'a\0b']) {
    assert.throws(
      () =>
        windowsKeychainFilePath(invalid, 'acct', {
          appData: 'C:\\AppData',
        }),
      /Credential service is not a valid keychain identifier/,
    )
    assert.throws(
      () =>
        windowsKeychainFilePath('svc', invalid, {
          appData: 'C:\\AppData',
        }),
      /Credential account is not a valid keychain identifier/,
    )
  }

  delete process.env['APPDATA']
  assert.throws(
    () => windowsKeychainFilePath('svc', 'acct', { home: 'C:\\Users\\bob' }),
    ReferenceError,
  )
  t.mock.method(os, 'homedir', () => 'C:\\Users\\fallback')
  assert.throws(() => windowsKeychainFilePath('svc', 'acct'), ReferenceError)
})

test('readWindowsSecret reads from PowerShell credential store or DPAPI fallback file', async t => {
  withEnvVar(t, 'APPDATA', 'C:\\AppData')

  const calls: Array<{ script: string; input: string | undefined }> = []
  const direct = await readWindowsSecret("svc'1", "acct'1", {
    runPowerShell: async (script, input) => {
      calls.push({ script, input })
      return { status: 0, stdout: '  tok-direct \n' }
    },
  })
  assert.equal(direct, 'tok-direct')
  assert.equal(calls.length, 1)
  assert.match(calls[0]!.script, /'svc''1:acct''1'/)

  const enoent = await readWindowsSecret('svc', 'acct', {
    appData: 'C:\\AppData',
    runPowerShell: async () => ({ status: 1, stdout: '' }),
    readFile: async () => {
      const err = new Error('missing') as NodeJS.ErrnoException
      err.code = 'ENOENT'
      throw err
    },
  })
  assert.equal(enoent, undefined)

  const otherErr = await readWindowsSecret('svc', 'acct', {
    appData: 'C:\\AppData',
    runPowerShell: async () => ({ status: 0, stdout: '   ' }),
    readFile: async () => {
      const err = new Error('denied') as NodeJS.ErrnoException
      err.code = 'EACCES'
      throw err
    },
  })
  assert.equal(otherErr, undefined)

  let psInvocation = 0
  const fromFile = await readWindowsSecret('svc', 'acct', {
    appData: 'C:\\AppData',
    readFile: async () => 'BASE64DATA' as never,
    runPowerShell: async (_script, input) => {
      psInvocation += 1
      if (psInvocation === 1) {
        return { status: 1, stdout: '' }
      }
      assert.equal(input, 'BASE64DATA')
      return { status: 0, stdout: '  decrypted-secret\r\n' }
    },
  })
  assert.equal(fromFile, 'decrypted-secret')

  psInvocation = 0
  const blankDecrypted = await readWindowsSecret('svc', 'acct', {
    appData: 'C:\\AppData',
    readFile: async () => 'BASE64DATA' as never,
    runPowerShell: async () => {
      psInvocation += 1
      return psInvocation === 1
        ? { status: 1, stdout: '' }
        : { status: 0, stdout: '  \n' }
    },
  })
  assert.equal(blankDecrypted, undefined)

  psInvocation = 0
  const failedDecrypt = await readWindowsSecret('svc', 'acct', {
    appData: 'C:\\AppData',
    readFile: async () => 'BASE64DATA' as never,
    runPowerShell: async () => ({ status: 1, stdout: '' }),
  })
  assert.equal(failedDecrypt, undefined)
})

test('writeWindowsSecret stores via PowerShell credential store or DPAPI encrypted file', async () => {
  const writes: Array<{ file: string; data: unknown; encoding: unknown }> = []
  const dirs: string[] = []
  let psCalls = 0

  await writeWindowsSecret('svc', 'acct', 'secret-1', {
    appData: 'C:\\AppData',
    mkdir: async (dir, opts) => {
      dirs.push(`${String(dir)}:${JSON.stringify(opts)}`)
      return undefined
    },
    writeFile: async (file, data, encoding) => {
      writes.push({ file: String(file), data, encoding })
    },
    runPowerShell: async (_script, input) => {
      psCalls += 1
      assert.equal(input, 'secret-1')
      return { status: 0, stdout: '' }
    },
  })
  assert.equal(psCalls, 1)
  assert.equal(dirs.length, 0)
  assert.equal(writes.length, 0)

  let callCount = 0
  await writeWindowsSecret('svc', 'acct', 'secret-2', {
    appData: 'C:\\AppData',
    mkdir: async dir => {
      dirs.push(String(dir))
      return undefined
    },
    writeFile: async (file, data, encoding) => {
      writes.push({ file: String(file), data, encoding })
    },
    runPowerShell: async () => {
      callCount += 1
      return callCount === 1
        ? { status: 1, stdout: '' }
        : { status: 0, stdout: '  ENC_DATA \n' }
    },
  })
  assert.deepEqual(dirs, ['C:\\AppData\\svc'])
  assert.deepEqual(writes, [
    {
      file: 'C:\\AppData\\svc\\acct.enc',
      data: 'ENC_DATA',
      encoding: 'utf8',
    },
  ])

  await assert.rejects(
    () =>
      writeWindowsSecret('svc', 'acct', 'secret-3', {
        appData: 'C:\\AppData',
        mkdir: async () => undefined,
        writeFile: async () => undefined,
        runPowerShell: async () => ({ status: 1, stdout: '' }),
      }),
    /Windows credential storage failed/,
  )

  callCount = 0
  await assert.rejects(
    () =>
      writeWindowsSecret('svc', 'acct', 'secret-4', {
        appData: 'C:\\AppData',
        mkdir: async () => undefined,
        writeFile: async () => undefined,
        runPowerShell: async () => {
          callCount += 1
          return callCount === 1
            ? { status: 1, stdout: '' }
            : { status: 0, stdout: '   ' }
        },
      }),
    /Windows credential storage failed/,
  )
})

test('deleteWindowsSecret handles PowerShell store removal, fallback file removal, and absence', async () => {
  const byPs = await deleteWindowsSecret('svc', 'acct', {
    appData: 'C:\\AppData',
    runPowerShell: async () => ({ status: 0, stdout: '' }),
    remove: async () => {
      throw new Error('ENOENT')
    },
  })
  assert.equal(byPs, 'removed')

  const byFile = await deleteWindowsSecret('svc', 'acct', {
    appData: 'C:\\AppData',
    runPowerShell: async () => ({ status: 1, stdout: '' }),
    remove: async file => {
      assert.equal(String(file), 'C:\\AppData\\svc\\acct.enc')
    },
  })
  assert.equal(byFile, 'removed')

  const absent = await deleteWindowsSecret('svc', 'acct', {
    appData: 'C:\\AppData',
    runPowerShell: async () => ({ status: 1, stdout: '' }),
    remove: async () => {
      throw new Error('ENOENT')
    },
  })
  assert.equal(absent, 'absent')
})

test('default runPowerShell spawns powershell and handles input and spawn errors', async () => {
  resetSpawnState()
  mockState.spawnHandler = async call => {
    if (call.stdinData.length > 0) {
      return { code: 0, signal: null, stdout: 'pwsh-out', stderr: '' }
    }
    return { code: 0, signal: null, stdout: 'direct-ps', stderr: '' }
  }

  const readVal = await readWindowsSecret('svc', 'acct', {
    appData: 'C:\\AppData',
  })
  assert.equal(readVal, 'direct-ps')
  assert.equal(mockState.spawnCalls[0]!.command, 'powershell')
  assert.deepEqual(mockState.spawnCalls[0]!.args.slice(0, 2), [
    '-NoProfile',
    '-Command',
  ])

  resetSpawnState()
  mockState.spawnHandler = async () => ({
    code: 0,
    signal: null,
    stdout: '',
    stderr: '',
  })
  await writeWindowsSecret('svc', 'acct', 'pw-input', {
    appData: 'C:\\AppData',
  })
  assert.deepEqual(mockState.spawnCalls[0]!.stdinData, ['pw-input'])

  resetSpawnState()
  mockState.spawnHandler = async () => {
    throw new Error('powershell missing')
  }
  const delAbsent = await deleteWindowsSecret('svc', 'acct', {
    appData: 'C:\\AppData',
    remove: async () => {
      throw new Error('missing')
    },
  })
  assert.equal(delAbsent, 'absent')
})
