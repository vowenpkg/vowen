import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

type ExecFileCallback = (
  error: Error | null,
  result: { stdout?: string | undefined },
) => void

interface OwnerMockState {
  execFileCalls: Array<{
    file: string
    args: readonly string[]
    options: Record<string, unknown>
  }>
  execFileHandler: (
    file: string,
    args: readonly string[],
    options: Record<string, unknown>,
    callback: ExecFileCallback,
  ) => void
  killCalls: Array<{ pid: number; signal: string | number }>
  killHandler: (pid: number, signal: string | number) => void
  platform: NodeJS.Platform
}

const MOCK_KEY = Symbol.for('vowen.test.heavyJobOwnerMocks')

const mockState: OwnerMockState = {
  execFileCalls: [],
  execFileHandler: (_file, _args, _options, callback) => {
    callback(null, { stdout: '' })
  },
  killCalls: [],
  killHandler: () => {},
  platform: 'darwin',
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:owner-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.heavyJobOwnerMocks')]
          export function execFile(file, args, options, callback) {
            state.execFileCalls.push({ file, args, options })
            state.execFileHandler(file, args, options, callback)
          }
        `,
      }
    }
    if (url === 'mock:owner-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.heavyJobOwnerMocks')]
          export default {
            get platform() {
              return state.platform
            },
            kill(pid, signal) {
              state.killCalls.push({ pid, signal })
              state.killHandler(pid, signal)
            },
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/process/job/heavy/owner.mts')
    ) {
      if (specifier === 'node:child_process') {
        return { shortCircuit: true, url: 'mock:owner-child-process' }
      }
      if (specifier === 'node:process') {
        return { shortCircuit: true, url: 'mock:owner-process' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  isHeavyJobAncestor,
  isHeavyJobProcessAlive,
  parseHeavyJobOwner,
  readHeavyJobProcesses,
} = await import('../../../../../../.vowen/scripts/process/job/heavy/owner.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.execFileCalls.length = 0
  mockState.execFileHandler = (_file, _args, _options, callback) => {
    callback(null, { stdout: '' })
  }
  mockState.killCalls.length = 0
  mockState.killHandler = () => {}
  mockState.platform = 'darwin'
}

const VALID_TOKEN = '0123456789abcdef0123456789abcdef'

test('parseHeavyJobOwner validates shape, pid, token, job, and root', () => {
  assert.equal(parseHeavyJobOwner(null), undefined)
  assert.equal(parseHeavyJobOwner(undefined), undefined)
  assert.equal(parseHeavyJobOwner('owner'), undefined)
  assert.equal(
    parseHeavyJobOwner({ pid: 1, token: VALID_TOKEN, job: 'test', root: '/' }),
    undefined,
  )
  assert.equal(
    parseHeavyJobOwner({ pid: 0, token: VALID_TOKEN, job: 'test', root: '/' }),
    undefined,
  )
  assert.equal(
    parseHeavyJobOwner({
      pid: 1.5,
      token: VALID_TOKEN,
      job: 'test',
      root: '/',
    }),
    undefined,
  )
  assert.equal(
    parseHeavyJobOwner({ token: VALID_TOKEN, job: 'test', root: '/' }),
    undefined,
  )
  assert.equal(
    parseHeavyJobOwner({ pid: 42, token: 123, job: 'test', root: '/' }),
    undefined,
  )
  assert.equal(
    parseHeavyJobOwner({ pid: 42, token: 'BAD', job: 'test', root: '/' }),
    undefined,
  )
  assert.equal(
    parseHeavyJobOwner({
      pid: 42,
      token: VALID_TOKEN.toUpperCase(),
      job: 'test',
      root: '/',
    }),
    undefined,
  )
  assert.equal(
    parseHeavyJobOwner({ pid: 42, token: VALID_TOKEN, job: 1, root: '/' }),
    undefined,
  )
  assert.equal(
    parseHeavyJobOwner({ pid: 42, token: VALID_TOKEN, job: 'test', root: 1 }),
    undefined,
  )

  const valid = {
    pid: 42,
    token: VALID_TOKEN,
    job: 'coverage',
    root: '/repo',
  }
  assert.deepEqual(parseHeavyJobOwner(valid), valid)
})

test('isHeavyJobAncestor traverses parent chain and breaks on missing or cyclic rows', () => {
  const rows = [
    { pid: 10, ppid: 1 },
    { pid: 20, ppid: 10 },
    { pid: 30, ppid: 20 },
    { pid: 40, ppid: 41 },
    { pid: 41, ppid: 40 },
  ]
  assert.equal(isHeavyJobAncestor(10, 1, rows), false)
  assert.equal(isHeavyJobAncestor(10, 10, rows), true)
  assert.equal(isHeavyJobAncestor(10, 30, rows), true)
  assert.equal(isHeavyJobAncestor(10, 99, rows), false)
  assert.equal(isHeavyJobAncestor(10, 40, rows), false)
})

test('readHeavyJobProcesses parses POSIX ps output and handles undefined stdout', async () => {
  resetMocks()
  mockState.platform = 'linux'
  mockState.execFileHandler = (_file, _args, _options, callback) => {
    callback(null, { stdout: '  10 1 \r\n 25\t10\n' })
  }

  const rows = await readHeavyJobProcesses()
  assert.deepEqual(rows, [
    { __proto__: null, pid: 10, ppid: 1 },
    { __proto__: null, pid: 25, ppid: 10 },
  ])
  assert.equal(mockState.execFileCalls[0]?.file, 'ps')
  assert.deepEqual(mockState.execFileCalls[0]?.args, ['-Ao', 'pid=,ppid='])
  assert.deepEqual(mockState.execFileCalls[0]?.options, {
    encoding: 'utf8',
    timeout: 5000,
    maxBuffer: 4 * 1024 * 1024,
  })

  mockState.execFileHandler = (_file, _args, _options, callback) => {
    callback(null, { stdout: undefined })
  }
  const emptyRows = await readHeavyJobProcesses()
  assert.deepEqual(emptyRows, [{ __proto__: null, pid: 0, ppid: 0 }])
})

test('readHeavyJobProcesses parses Windows CIM JSON and rejects non-array output', async () => {
  resetMocks()
  mockState.platform = 'win32'
  mockState.execFileHandler = (_file, _args, _options, callback) => {
    callback(null, {
      stdout: JSON.stringify([
        { ProcessId: 100, ParentProcessId: 4 },
        { ProcessId: '200', ParentProcessId: '100' },
      ]),
    })
  }

  const rows = await readHeavyJobProcesses()
  assert.deepEqual(rows, [
    { __proto__: null, pid: 100, ppid: 4 },
    { __proto__: null, pid: 200, ppid: 100 },
  ])
  assert.equal(mockState.execFileCalls[0]?.file, 'powershell.exe')
  assert.equal(mockState.execFileCalls[0]?.args[0], '-NoProfile')

  mockState.execFileHandler = (_file, _args, _options, callback) => {
    callback(null, { stdout: JSON.stringify({ ProcessId: 100 }) })
  }
  await assert.rejects(
    readHeavyJobProcesses(),
    /Cannot verify heavy job process ancestry/,
  )
})

test('isHeavyJobProcessAlive distinguishes alive, EPERM, and ESRCH', () => {
  resetMocks()
  assert.equal(isHeavyJobProcessAlive(123), true)
  assert.deepEqual(mockState.killCalls, [{ pid: 123, signal: 0 }])

  mockState.killHandler = () => {
    const error = new Error('Operation not permitted') as NodeJS.ErrnoException
    error.code = 'EPERM'
    throw error
  }
  assert.equal(isHeavyJobProcessAlive(124), true)

  mockState.killHandler = () => {
    const error = new Error('No such process') as NodeJS.ErrnoException
    error.code = 'ESRCH'
    throw error
  }
  assert.equal(isHeavyJobProcessAlive(125), false)
})
