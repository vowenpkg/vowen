import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import type * as realFsPromises from 'node:fs/promises'
import { registerHooks } from 'node:module'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { mock } from 'node:test'

import { CREDENTIAL_PROMPT_FAILURE } from '../../../../../../.vowen/scripts/auth/keychain/prompt/protocol.mts'
import type { CredentialPromptCoordinatorOptions } from '../../../../../../.vowen/scripts/auth/keychain/prompt/protocol.mts'

interface StateMockHooks {
  defaultSocketPath: string
  lstat?:
    | ((
        filePath: string,
        real: typeof realFsPromises.lstat,
      ) => ReturnType<typeof realFsPromises.lstat>)
    | undefined
  chmod?:
    | ((
        filePath: string,
        mode: number,
        real: typeof realFsPromises.chmod,
      ) => ReturnType<typeof realFsPromises.chmod>)
    | undefined
  open?:
    | ((
        filePath: string,
        flags: string | number,
        mode: number | undefined,
        real: typeof realFsPromises.open,
      ) => ReturnType<typeof realFsPromises.open>)
    | undefined
  rename?:
    | ((
        oldPath: string,
        newPath: string,
        real: typeof realFsPromises.rename,
      ) => ReturnType<typeof realFsPromises.rename>)
    | undefined
  unlink?:
    | ((
        filePath: string,
        real: typeof realFsPromises.unlink,
      ) => ReturnType<typeof realFsPromises.unlink>)
    | undefined
  createConnection?:
    | ((socketPath: string, real: typeof net.createConnection) => net.Socket)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.promptStateMocks')
const mockState: StateMockHooks = {
  defaultSocketPath: '',
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:state-auth-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.promptStateMocks')]
          export function credentialKeychainPromptVowenPath() {
            return state.defaultSocketPath
          }
        `,
      }
    }
    if (url === 'mock:state-fs-promises') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realFs from 'node:fs/promises'
          const state = globalThis[Symbol.for('vowen.test.promptStateMocks')]
          export const constants = realFs.constants
          export const mkdir = realFs.mkdir
          export async function lstat(filePath) {
            const stats = state.lstat
              ? await state.lstat(filePath, realFs.lstat)
              : await realFs.lstat(filePath)
            if (stats && typeof stats.isVowen !== 'function') {
              Object.defineProperty(stats, 'isVowen', {
                configurable: true,
                value: () => stats.isSocket(),
              })
            }
            return stats
          }
          export async function chmod(filePath, mode) {
            return state.chmod
              ? await state.chmod(filePath, mode, realFs.chmod)
              : await realFs.chmod(filePath, mode)
          }
          export async function open(filePath, flags, mode) {
            return state.open
              ? await state.open(filePath, flags, mode, realFs.open)
              : await realFs.open(filePath, flags, mode)
          }
          export async function rename(oldPath, newPath) {
            return state.rename
              ? await state.rename(oldPath, newPath, realFs.rename)
              : await realFs.rename(oldPath, newPath)
          }
          export async function unlink(filePath) {
            return state.unlink
              ? await state.unlink(filePath, realFs.unlink)
              : await realFs.unlink(filePath)
          }
        `,
      }
    }
    if (url === 'mock:state-net') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import realNet from 'node:net'
          const state = globalThis[Symbol.for('vowen.test.promptStateMocks')]
          export default {
            ...realNet,
            createConnection(socketPath) {
              return state.createConnection
                ? state.createConnection(socketPath, realNet.createConnection)
                : realNet.createConnection(socketPath)
            },
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/auth/keychain/prompt/state.mts',
      )
    ) {
      if (specifier === '../../../paths/auth.mts') {
        return { shortCircuit: true, url: 'mock:state-auth-paths' }
      }
      if (specifier === 'node:fs/promises') {
        return { shortCircuit: true, url: 'mock:state-fs-promises' }
      }
      if (specifier === 'node:net') {
        return { shortCircuit: true, url: 'mock:state-net' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { prepareCredentialPromptCoordinator } =
  await import('../../../../../../.vowen/scripts/auth/keychain/prompt/state.mts')

function resetMocks(): void {
  mockState.defaultSocketPath = ''
  mockState.lstat = undefined
  mockState.chmod = undefined
  mockState.open = undefined
  mockState.rename = undefined
  mockState.unlink = undefined
  mockState.createConnection = undefined
}

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vp-'))
  t.after(() => {
    resetMocks()
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function asOptions(
  vowenPath?: string,
  metadataPath?: string,
): CredentialPromptCoordinatorOptions {
  return {
    ...(vowenPath === undefined ? {} : { vowenPath }),
    ...(metadataPath === undefined ? {} : { metadataPath }),
  } as unknown as CredentialPromptCoordinatorOptions
}

async function listenUnixSocket(
  t: test.TestContext,
  socketPath: string,
): Promise<net.Server> {
  const server = net.createServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(socketPath, () => {
      server.off('error', reject)
      resolve()
    })
  })
  t.after(async () => {
    await new Promise<void>(resolve => {
      server.close(() => resolve())
    })
  })
  return server
}

async function createStaleSocket(
  dir: string,
  socketPath: string,
): Promise<void> {
  const tempSock = path.join(
    dir,
    `stale-${crypto.randomUUID().slice(0, 8)}.sock`,
  )
  const server = net.createServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(tempSock, () => {
      server.off('error', reject)
      resolve()
    })
  })
  linkSync(tempSock, socketPath)
  await new Promise<void>(resolve => {
    server.close(() => resolve())
  })
}

function fakeConnectSocket(outcome: 'connect' | 'error'): net.Socket {
  const emitter = new EventEmitter() as EventEmitter & { destroy: () => void }
  emitter.destroy = () => undefined
  queueMicrotask(() => {
    if (outcome === 'connect') {
      emitter.emit('connect')
    } else {
      emitter.emit('error', new Error('ECONNREFUSED'))
    }
  })
  return emitter as unknown as net.Socket
}

test.after(() => {
  hooks.deregister()
})

test('prepareCredentialPromptCoordinator starts coordinator, fixes directory permissions, and updates lease', async t => {
  const dir = makeTempDir(t)
  const ipcDir = path.join(dir, 'ipc')
  mkdirSync(ipcDir, { mode: 0o755 })
  chmodSync(ipcDir, 0o755)
  const socketPath = path.join(ipcDir, 'c.sock')
  const ownerPath = path.join(ipcDir, 'coordinator.json')

  let server: net.Server | undefined
  const lease = await prepareCredentialPromptCoordinator(
    asOptions(socketPath),
    async target => {
      server = await listenUnixSocket(t, target)
      chmodSync(target, 0o644)
    },
  )

  assert.equal(lease.coordinator, true)
  assert.equal(lease.socketPath, socketPath)
  const initialOwner = JSON.parse(readFileSync(ownerPath, 'utf8')) as {
    pid: number
    flight: string
    activeId?: string
    uncertain?: boolean
  }
  assert.equal(initialOwner.pid, process.pid)
  assert.match(initialOwner.flight, /^[a-f0-9-]{36}$/iu)
  assert.equal(initialOwner.activeId, undefined)

  const id1 = crypto.randomUUID()
  await lease.setActive(id1)
  const activeOwner = JSON.parse(readFileSync(ownerPath, 'utf8')) as {
    activeId?: string
  }
  assert.equal(activeOwner.activeId, id1)

  await lease.setActive(undefined)
  const clearedOwner = JSON.parse(readFileSync(ownerPath, 'utf8')) as {
    activeId?: string
  }
  assert.equal(clearedOwner.activeId, undefined)

  const id2 = crypto.randomUUID()
  await lease.markUncertain(id2)
  const uncertainOwner = JSON.parse(readFileSync(ownerPath, 'utf8')) as {
    activeId?: string
    uncertain?: boolean
  }
  assert.equal(uncertainOwner.activeId, id2)
  assert.equal(uncertainOwner.uncertain, true)

  assert.ok(server)
})

test('prepareCredentialPromptCoordinator uses default vowenPath and attaches to live coordinator', async t => {
  const dir = makeTempDir(t)
  const socketPath = path.join(dir, 'c.sock')
  mockState.defaultSocketPath = socketPath

  await listenUnixSocket(t, socketPath)
  mockState.createConnection = () => fakeConnectSocket('connect')

  const lease = await prepareCredentialPromptCoordinator(
    asOptions(),
    async () => {
      assert.fail('listen should not be called when live coordinator exists')
    },
  )

  assert.equal(lease.coordinator, false)
  assert.equal(lease.socketPath, socketPath)
  await assert.rejects(lease.setActive(crypto.randomUUID()), {
    message: CREDENTIAL_PROMPT_FAILURE,
  })
  await assert.rejects(lease.markUncertain(crypto.randomUUID()), {
    message: CREDENTIAL_PROMPT_FAILURE,
  })
})

test('prepareCredentialPromptCoordinator rejects metadataPath outside socket directory', async t => {
  const dir = makeTempDir(t)
  const socketPath = path.join(dir, 'a', 'c.sock')
  const metadataPath = path.join(dir, 'b', 'coordinator.json')

  await assert.rejects(
    prepareCredentialPromptCoordinator(
      asOptions(socketPath, metadataPath),
      async () => undefined,
    ),
    { message: CREDENTIAL_PROMPT_FAILURE },
  )
})

test('prepareCredentialPromptCoordinator handles stale socket and dead owner cleanup', async t => {
  const dir = makeTempDir(t)
  const socketPath = path.join(dir, 'c.sock')
  const ownerPath = path.join(dir, 'coordinator.json')

  await createStaleSocket(dir, socketPath)
  mockState.createConnection = () => fakeConnectSocket('error')

  writeFileSync(
    ownerPath,
    `${JSON.stringify({ pid: 999_999, flight: crypto.randomUUID() })}\n`,
    { mode: 0o600 },
  )

  const killMock = mock.method(process, 'kill', () => {
    const error = new Error('no such process') as NodeJS.ErrnoException
    error.code = 'ESRCH'
    throw error
  })
  t.after(() => killMock.mock.restore())

  const lease = await prepareCredentialPromptCoordinator(
    asOptions(socketPath, ownerPath),
    async target => {
      await listenUnixSocket(t, target)
    },
  )

  assert.equal(lease.coordinator, true)
})

test('prepareCredentialPromptCoordinator rejects active, uncertain, or live-owner stale socket', async t => {
  const dir = makeTempDir(t)
  const socketPath = path.join(dir, 'c.sock')
  const ownerPath = path.join(dir, 'coordinator.json')

  writeFileSync(
    ownerPath,
    `${JSON.stringify({
      pid: process.pid,
      flight: crypto.randomUUID(),
      activeId: crypto.randomUUID(),
    })}\n`,
    { mode: 0o600 },
  )
  await assert.rejects(
    prepareCredentialPromptCoordinator(
      asOptions(socketPath, ownerPath),
      async () => undefined,
    ),
    { message: CREDENTIAL_PROMPT_FAILURE },
  )

  writeFileSync(
    ownerPath,
    `${JSON.stringify({
      pid: process.pid,
      flight: crypto.randomUUID(),
      uncertain: true,
    })}\n`,
    { mode: 0o600 },
  )
  await assert.rejects(
    prepareCredentialPromptCoordinator(
      asOptions(socketPath, ownerPath),
      async () => undefined,
    ),
    { message: CREDENTIAL_PROMPT_FAILURE },
  )

  await createStaleSocket(dir, socketPath)

  writeFileSync(
    ownerPath,
    `${JSON.stringify({ pid: process.pid, flight: crypto.randomUUID() })}\n`,
    { mode: 0o600 },
  )
  mockState.createConnection = () => fakeConnectSocket('error')
  const permMock = mock.method(process, 'kill', () => {
    const error = new Error('operation not permitted') as NodeJS.ErrnoException
    error.code = 'EPERM'
    throw error
  })
  t.after(() => permMock.mock.restore())

  await assert.rejects(
    prepareCredentialPromptCoordinator(
      asOptions(socketPath, ownerPath),
      async () => undefined,
    ),
    { message: CREDENTIAL_PROMPT_FAILURE },
  )
})

test('prepareCredentialPromptCoordinator rejects if stale socket becomes connectable during inspection', async t => {
  const dir = makeTempDir(t)
  const socketPath = path.join(dir, 'c.sock')
  await createStaleSocket(dir, socketPath)

  let attempts = 0
  mockState.createConnection = () => {
    attempts += 1
    return fakeConnectSocket(attempts === 1 ? 'error' : 'connect')
  }

  await assert.rejects(
    prepareCredentialPromptCoordinator(
      asOptions(socketPath),
      async () => undefined,
    ),
    { message: CREDENTIAL_PROMPT_FAILURE },
  )
  assert.equal(attempts, 2)
})

test('prepareCredentialPromptCoordinator handles listen EADDRINUSE and non-EADDRINUSE errors', async t => {
  const dir = makeTempDir(t)
  const socketPath = path.join(dir, 'c.sock')

  await assert.rejects(
    prepareCredentialPromptCoordinator(asOptions(socketPath), async () => {
      const error = new Error('in use') as NodeJS.ErrnoException
      error.code = 'EADDRINUSE'
      throw error
    }),
    { message: CREDENTIAL_PROMPT_FAILURE },
  )

  await assert.rejects(
    prepareCredentialPromptCoordinator(asOptions(socketPath), async () => {
      const error = new Error('listen failed') as NodeJS.ErrnoException
      error.code = 'EACCES'
      throw error
    }),
    { message: 'listen failed' },
  )
})

test('prepareCredentialPromptCoordinator validates directory security and socket path length', async t => {
  const dir = makeTempDir(t)

  const longDir = path.join(dir, 'a'.repeat(105))
  await assert.rejects(
    prepareCredentialPromptCoordinator(
      asOptions(path.join(longDir, 'c.sock')),
      async () => undefined,
    ),
    { message: CREDENTIAL_PROMPT_FAILURE },
  )

  const realTarget = path.join(dir, 'target-dir')
  mkdirSync(realTarget, { mode: 0o700 })
  const symDir = path.join(dir, 'sym-dir')
  symlinkSync(realTarget, symDir)
  await assert.rejects(
    prepareCredentialPromptCoordinator(
      asOptions(path.join(symDir, 'c.sock')),
      async () => undefined,
    ),
    { message: CREDENTIAL_PROMPT_FAILURE },
  )

  const ipcDir = path.join(dir, 'ipc')
  mkdirSync(ipcDir, { mode: 0o700 })
  const socketPath = path.join(ipcDir, 'c.sock')

  mockState.lstat = async (target, real) => {
    const stats = await real(target)
    if (target === ipcDir) {
      return {
        ...stats,
        uid: (process.getuid?.() ?? 0) + 1,
        mode: 0o700,
        isDirectory: () => true,
        isSymbolicLink: () => false,
        isSocket: () => false,
        isFile: () => false,
      } as unknown as Awaited<ReturnType<typeof real>>
    }
    return stats
  }
  await assert.rejects(
    prepareCredentialPromptCoordinator(
      asOptions(socketPath),
      async () => undefined,
    ),
    { message: CREDENTIAL_PROMPT_FAILURE },
  )

  let dirStatCount = 0
  mockState.lstat = async (target, real) => {
    const stats = await real(target)
    if (target === ipcDir) {
      dirStatCount += 1
      if (dirStatCount === 2) {
        return {
          ...stats,
          uid: process.getuid?.() ?? 0,
          mode: 0o777,
          isDirectory: () => true,
          isSymbolicLink: () => false,
          isSocket: () => false,
          isFile: () => false,
        } as unknown as Awaited<ReturnType<typeof real>>
      }
    }
    return stats
  }
  await assert.rejects(
    prepareCredentialPromptCoordinator(
      asOptions(socketPath),
      async () => undefined,
    ),
    { message: CREDENTIAL_PROMPT_FAILURE },
  )
})

test('prepareCredentialPromptCoordinator validates socket node security on both checks', async t => {
  const dir = makeTempDir(t)
  const socketPath = path.join(dir, 'c.sock')

  writeFileSync(socketPath, 'not a socket', { mode: 0o600 })
  await assert.rejects(
    prepareCredentialPromptCoordinator(
      asOptions(socketPath),
      async () => undefined,
    ),
    { message: CREDENTIAL_PROMPT_FAILURE },
  )
  rmSync(socketPath)

  await createStaleSocket(dir, socketPath)
  mockState.createConnection = () => fakeConnectSocket('error')
  let socketStatCount = 0
  mockState.lstat = async (target, real) => {
    const stats = await real(target)
    if (target === socketPath) {
      socketStatCount += 1
      if (socketStatCount === 3) {
        return {
          ...stats,
          uid: process.getuid?.() ?? 0,
          mode: 0o666,
          isVowen: () => true,
          isSocket: () => true,
          isSymbolicLink: () => false,
          isDirectory: () => false,
          isFile: () => false,
        } as unknown as Awaited<ReturnType<typeof real>>
      }
    }
    return stats
  }
  await assert.rejects(
    prepareCredentialPromptCoordinator(
      asOptions(socketPath),
      async () => undefined,
    ),
    { message: CREDENTIAL_PROMPT_FAILURE },
  )
})

test('prepareCredentialPromptCoordinator validates owner file metadata and parsing edge cases', async t => {
  const dir = makeTempDir(t)
  const socketPath = path.join(dir, 'c.sock')
  const ownerPath = path.join(dir, 'coordinator.json')

  const validFlight = crypto.randomUUID()
  const invalidPayloads = [
    'not json',
    '[]',
    JSON.stringify({ pid: 0, flight: validFlight }),
    JSON.stringify({ pid: 1.5, flight: validFlight }),
    JSON.stringify({ pid: '1', flight: validFlight }),
    JSON.stringify({ pid: 1, flight: 'invalid-flight' }),
    JSON.stringify({ pid: 1, flight: validFlight, activeId: 123 }),
    JSON.stringify({ pid: 1, flight: validFlight, activeId: 'bad-id' }),
    JSON.stringify({ pid: 1, flight: validFlight, uncertain: 'yes' }),
  ]

  for (const payload of invalidPayloads) {
    writeFileSync(ownerPath, payload, { mode: 0o600 })
    await assert.rejects(
      prepareCredentialPromptCoordinator(
        asOptions(socketPath, ownerPath),
        async () => undefined,
      ),
      { message: CREDENTIAL_PROMPT_FAILURE },
    )
  }

  // Oversized owner file
  writeFileSync(ownerPath, 'x'.repeat(600), { mode: 0o600 })
  await assert.rejects(
    prepareCredentialPromptCoordinator(
      asOptions(socketPath, ownerPath),
      async () => undefined,
    ),
    { message: CREDENTIAL_PROMPT_FAILURE },
  )

  // Bad mode on owner file
  writeFileSync(ownerPath, JSON.stringify({ pid: 1, flight: validFlight }), {
    mode: 0o644,
  })
  chmodSync(ownerPath, 0o644)
  await assert.rejects(
    prepareCredentialPromptCoordinator(
      asOptions(socketPath, ownerPath),
      async () => undefined,
    ),
    { message: CREDENTIAL_PROMPT_FAILURE },
  )
  rmSync(ownerPath)

  // Non-ENOENT lstat error on owner file
  writeFileSync(ownerPath, JSON.stringify({ pid: 1, flight: validFlight }), {
    mode: 0o600,
  })
  mockState.lstat = async (target, real) => {
    if (target === ownerPath) {
      const error = new Error('permission denied') as NodeJS.ErrnoException
      error.code = 'EACCES'
      throw error
    }
    return await real(target)
  }
  await assert.rejects(
    prepareCredentialPromptCoordinator(
      asOptions(socketPath, ownerPath),
      async () => undefined,
    ),
    { message: 'permission denied' },
  )

  // handle.stat() mismatch after open
  mockState.lstat = undefined
  mockState.open = async (target, flags, mode, real) => {
    const handle = await real(target, flags, mode)
    if (target === ownerPath) {
      const origStat = handle.stat.bind(handle)
      handle.stat = async () => {
        const st = await origStat()
        return {
          ...st,
          isFile: () => false,
          uid: process.getuid?.() ?? 0,
        } as unknown as Awaited<ReturnType<typeof origStat>>
      }
    }
    return handle
  }
  await assert.rejects(
    prepareCredentialPromptCoordinator(
      asOptions(socketPath, ownerPath),
      async () => undefined,
    ),
    { message: CREDENTIAL_PROMPT_FAILURE },
  )
})

test('prepareCredentialPromptCoordinator detects owner file changed before unlink and non-ENOENT node check', async t => {
  const dir = makeTempDir(t)
  const socketPath = path.join(dir, 'c.sock')
  const ownerPath = path.join(dir, 'coordinator.json')
  const deadPid = 999_999

  const killMock = mock.method(process, 'kill', () => {
    const error = new Error('no such process') as NodeJS.ErrnoException
    error.code = 'ESRCH'
    throw error
  })
  t.after(() => killMock.mock.restore())

  writeFileSync(
    ownerPath,
    `${JSON.stringify({ pid: deadPid, flight: crypto.randomUUID() })}\n`,
    { mode: 0o600 },
  )

  let reads = 0
  mockState.open = async (target, flags, mode, real) => {
    const handle = await real(target, flags, mode)
    if (target === ownerPath) {
      reads += 1
      if (reads === 2) {
        writeFileSync(
          ownerPath,
          `${JSON.stringify({ pid: deadPid, flight: crypto.randomUUID() })}\n`,
          { mode: 0o600 },
        )
      }
    }
    return handle
  }

  await assert.rejects(
    prepareCredentialPromptCoordinator(
      asOptions(socketPath, ownerPath),
      async () => undefined,
    ),
    { message: CREDENTIAL_PROMPT_FAILURE },
  )

  mockState.open = undefined
  mockState.lstat = async (target, real) => {
    if (target === socketPath) {
      const error = new Error('io error') as NodeJS.ErrnoException
      error.code = 'EIO'
      throw error
    }
    return await real(target)
  }
  await assert.rejects(
    prepareCredentialPromptCoordinator(
      asOptions(socketPath, ownerPath),
      async () => undefined,
    ),
    { message: 'io error' },
  )
})

test('prepareCredentialPromptCoordinator handles election lock retries, timeout, write failure, and writeOwner rollback', async t => {
  const dir = makeTempDir(t)
  const socketPath = path.join(dir, 'c.sock')
  const ownerPath = path.join(dir, 'coordinator.json')
  const lockPath = path.join(dir, 'coordinator.lock')

  // Retry succeeds after existing lock is removed
  writeFileSync(lockPath, 'held\n', { mode: 0o600 })
  setTimeout(() => {
    rmSync(lockPath, { force: true })
  }, 35)
  const lease = await prepareCredentialPromptCoordinator(
    asOptions(socketPath, ownerPath),
    async target => {
      await listenUnixSocket(t, target)
    },
  )
  assert.equal(lease.coordinator, true)

  // Lease write error followed by successful chained write
  let failRename = true
  mockState.rename = async (oldPath, newPath, real) => {
    if (failRename) {
      failRename = false
      throw new Error('rename failed')
    }
    return await real(oldPath, newPath)
  }
  mockState.unlink = async (target, real) => {
    if (target.endsWith('.tmp')) {
      throw new Error('unlink tmp failed')
    }
    return await real(target)
  }
  await assert.rejects(lease.setActive(crypto.randomUUID()), {
    message: 'rename failed',
  })
  const nextId = crypto.randomUUID()
  await lease.setActive(nextId)
  assert.equal(
    (JSON.parse(readFileSync(ownerPath, 'utf8')) as { activeId?: string })
      .activeId,
    nextId,
  )
  resetMocks()

  // Lock writeFile error cleans up lock and rejects
  mockState.open = async (target, flags, mode, real) => {
    const handle = await real(target, flags, mode)
    if (target === lockPath) {
      handle.writeFile = async () => {
        throw new Error('disk full')
      }
    }
    return handle
  }
  mockState.unlink = async () => {
    throw new Error('unlink failed')
  }
  await assert.rejects(
    prepareCredentialPromptCoordinator(
      asOptions(socketPath, ownerPath),
      async () => undefined,
    ),
    { message: CREDENTIAL_PROMPT_FAILURE },
  )
  resetMocks()
  rmSync(lockPath, { force: true })

  // Election lock timeout using mocked Date.now
  writeFileSync(lockPath, 'stuck\n', { mode: 0o600 })
  let now = 1000
  const nowMock = mock.method(Date, 'now', () => {
    now += 6000
    return now
  })
  t.after(() => nowMock.mock.restore())
  await assert.rejects(
    prepareCredentialPromptCoordinator(
      asOptions(socketPath, ownerPath),
      async () => undefined,
    ),
    { message: CREDENTIAL_PROMPT_FAILURE },
  )
  rmSync(lockPath, { force: true })
})

test('prepareCredentialPromptCoordinator tolerates missing process.getuid and ignores lock unlink error in finally', async t => {
  const dir = makeTempDir(t)
  const socketPath = path.join(dir, 'c.sock')
  const lockPath = path.join(dir, 'coordinator.lock')

  const originalDescriptor = Object.getOwnPropertyDescriptor(process, 'getuid')
  Object.defineProperty(process, 'getuid', {
    configurable: true,
    value: undefined,
  })
  t.after(() => {
    if (originalDescriptor) {
      Object.defineProperty(process, 'getuid', originalDescriptor)
    }
  })

  mockState.unlink = async (target, real) => {
    if (target === lockPath) {
      throw new Error('cannot unlink lock')
    }
    return await real(target)
  }

  const lease = await prepareCredentialPromptCoordinator(
    asOptions(socketPath),
    async target => {
      await listenUnixSocket(t, target)
    },
  )
  assert.equal(lease.coordinator, true)
})
