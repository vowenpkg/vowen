import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import process from 'node:process'
import test from 'node:test'

import {
  authorizeOnePasswordTerminal,
  getOnePasswordRuntime,
  onePasswordLaunchStatus,
  validateOnePasswordAuthorization,
} from '../../../../.vowen/scripts/secrets/one-password.mts'

import type { ChildProcess, SpawnOptions } from 'node:child_process'
import type { OnePasswordAuthorizationOptions } from '../../../../.vowen/scripts/secrets/one-password.mts'

type Runtime = NonNullable<OnePasswordAuthorizationOptions['runtime']>

class MockChildProcess extends EventEmitter {
  killCalls: Array<NodeJS.Signals | number | undefined> = []
  killError: Error | undefined

  kill(signal?: NodeJS.Signals | number): boolean {
    this.killCalls.push(signal)
    if (this.killError) {
      throw this.killError
    }
    return true
  }
}

function createRuntime(overrides: Partial<Runtime> = {}): Runtime {
  return {
    env: { PATH: '/usr/local/bin:/usr/bin' },
    isTTY: true,
    which: () => '/usr/local/bin/op',
    spawn: () => new MockChildProcess() as unknown as ChildProcess,
    ...overrides,
  }
}

test('validateOnePasswordAuthorization accepts valid accounts and timeouts', () => {
  assert.doesNotThrow(() => {
    validateOnePasswordAuthorization('my.1password.com', 1)
    validateOnePasswordAuthorization('TEAM-123', 2_147_483_647)
    validateOnePasswordAuthorization('a'.repeat(253), 120_000)
  })
})

test('validateOnePasswordAuthorization rejects invalid accounts', () => {
  const invalidAccounts = [
    '',
    '.leading-dot',
    '-leading-dash',
    'bad_underscore',
    'user@example.com',
    'a'.repeat(254),
    123 as unknown as string,
  ]
  for (const account of invalidAccounts) {
    assert.throws(
      () => validateOnePasswordAuthorization(account, 1000),
      TypeError,
    )
  }
})

test('validateOnePasswordAuthorization rejects out-of-range or non-integer timeouts', () => {
  const invalidTimeouts = [0, -1, 1.5, Number.NaN, Infinity, 2_147_483_648]
  for (const timeoutMs of invalidTimeouts) {
    assert.throws(
      () => validateOnePasswordAuthorization('my.1password.com', timeoutMs),
      RangeError,
    )
  }
})

test('onePasswordLaunchStatus classifies ENOENT vs other errors', () => {
  assert.equal(onePasswordLaunchStatus({ code: 'ENOENT' }), 'cli-unavailable')
  assert.equal(
    onePasswordLaunchStatus({ code: 'EACCES' }),
    'authorization-failed',
  )
  assert.equal(onePasswordLaunchStatus(null), 'authorization-failed')
  assert.equal(onePasswordLaunchStatus('ENOENT'), 'authorization-failed')
  assert.equal(onePasswordLaunchStatus({}), 'authorization-failed')
})

test('getOnePasswordRuntime reflects process TTY state and bindings', t => {
  const stdinDesc = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
  const stderrDesc = Object.getOwnPropertyDescriptor(process.stderr, 'isTTY')
  t.after(() => {
    if (stdinDesc) {
      Object.defineProperty(process.stdin, 'isTTY', stdinDesc)
    } else {
      delete (process.stdin as { isTTY?: boolean }).isTTY
    }
    if (stderrDesc) {
      Object.defineProperty(process.stderr, 'isTTY', stderrDesc)
    } else {
      delete (process.stderr as { isTTY?: boolean }).isTTY
    }
  })

  Object.defineProperty(process.stdin, 'isTTY', {
    configurable: true,
    value: true,
  })
  Object.defineProperty(process.stderr, 'isTTY', {
    configurable: true,
    value: true,
  })
  const ttyRuntime = getOnePasswordRuntime()
  assert.equal(ttyRuntime.env, process.env)
  assert.equal(ttyRuntime.isTTY, true)
  assert.equal(typeof ttyRuntime.spawn, 'function')
  assert.equal(typeof ttyRuntime.which, 'function')

  Object.defineProperty(process.stderr, 'isTTY', {
    configurable: true,
    value: false,
  })
  assert.equal(getOnePasswordRuntime().isTTY, false)
})

test('authorizeOnePasswordTerminal returns not-interactive when not a TTY or spawn is missing', async t => {
  const stdinDesc = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
  t.after(() => {
    if (stdinDesc) {
      Object.defineProperty(process.stdin, 'isTTY', stdinDesc)
    } else {
      delete (process.stdin as { isTTY?: boolean }).isTTY
    }
  })
  Object.defineProperty(process.stdin, 'isTTY', {
    configurable: true,
    value: false,
  })

  assert.deepEqual(
    await authorizeOnePasswordTerminal({ account: 'my.1password.com' }),
    { status: 'not-interactive' },
  )

  assert.deepEqual(
    await authorizeOnePasswordTerminal({
      account: 'my.1password.com',
      runtime: createRuntime({
        isTTY: true,
        spawn: undefined as unknown as Runtime['spawn'],
      }),
    }),
    { status: 'not-interactive' },
  )
})

test('authorizeOnePasswordTerminal handles which errors and missing op binary', async () => {
  let seenCommand: string | undefined
  let seenOptions: unknown
  const unavailable = await authorizeOnePasswordTerminal({
    account: 'my.1password.com',
    runtime: createRuntime({
      env: { PATH: '/custom/bin' },
      which: (command, options) => {
        seenCommand = command
        seenOptions = options
        return null
      },
    }),
  })
  assert.deepEqual(unavailable, { status: 'cli-unavailable' })
  assert.equal(seenCommand, 'op')
  assert.deepEqual(seenOptions, { path: '/custom/bin', nothrow: true })

  const emptyPath = await authorizeOnePasswordTerminal({
    account: 'my.1password.com',
    runtime: createRuntime({
      which: () => '',
    }),
  })
  assert.deepEqual(emptyPath, { status: 'cli-unavailable' })

  const whichThrows = await authorizeOnePasswordTerminal({
    account: 'my.1password.com',
    runtime: createRuntime({
      which: () => {
        throw new Error('which failed')
      },
    }),
  })
  assert.deepEqual(whichThrows, { status: 'authorization-failed' })
})

test('authorizeOnePasswordTerminal strips OP_* env vars, sets account env, and resolves authorized on exit 0', async () => {
  let spawnArgs:
    | { executable: string; args: string[]; options: SpawnOptions }
    | undefined
  const child = new MockChildProcess()

  const promise = authorizeOnePasswordTerminal({
    account: 'acme.1password.com',
    runtime: createRuntime({
      env: {
        HOME: '/tmp/home',
        OP_ACCOUNT: 'old.1password.com',
        OP_SESSION_TEAM: 'secret',
        op_lowercase: 'strip-me',
        PATH: '/bin',
      },
      spawn: (executable, args, options) => {
        spawnArgs = { executable, args, options }
        queueMicrotask(() => child.emit('close', 0))
        return child as unknown as ChildProcess
      },
    }),
  })

  const result = await promise
  assert.deepEqual(result, { status: 'authorized' })
  assert.equal(spawnArgs?.executable, '/usr/local/bin/op')
  assert.deepEqual(spawnArgs?.args, [
    'signin',
    '--account',
    'acme.1password.com',
  ])
  assert.equal(spawnArgs?.options.shell, false)
  assert.deepEqual(spawnArgs?.options.stdio, ['inherit', 'ignore', 'ignore'])
  assert.deepEqual(spawnArgs?.options.env, {
    HOME: '/tmp/home',
    OP_ACCOUNT: 'acme.1password.com',
    OP_BIOMETRIC_UNLOCK_ENABLED: 'true',
    PATH: '/bin',
  })
})

test('authorizeOnePasswordTerminal reports authorization-failed on non-zero or null exit code', async () => {
  const nonZero = await authorizeOnePasswordTerminal({
    account: 'my.1password.com',
    runtime: createRuntime({
      spawn: () => {
        const child = new MockChildProcess()
        queueMicrotask(() => child.emit('close', 2))
        return child as unknown as ChildProcess
      },
    }),
  })
  assert.deepEqual(nonZero, { status: 'authorization-failed', exitCode: 2 })

  const nullCode = await authorizeOnePasswordTerminal({
    account: 'my.1password.com',
    runtime: createRuntime({
      spawn: () => {
        const child = new MockChildProcess()
        queueMicrotask(() => child.emit('close', null))
        return child as unknown as ChildProcess
      },
    }),
  })
  assert.deepEqual(nullCode, { status: 'authorization-failed' })
  assert.equal('exitCode' in nullCode, false)
})

test('authorizeOnePasswordTerminal handles synchronous spawn throws and async child errors', async () => {
  const syncEnoent = await authorizeOnePasswordTerminal({
    account: 'my.1password.com',
    runtime: createRuntime({
      spawn: () => {
        throw Object.assign(new Error('not found'), { code: 'ENOENT' })
      },
    }),
  })
  assert.deepEqual(syncEnoent, { status: 'cli-unavailable' })

  const syncOther = await authorizeOnePasswordTerminal({
    account: 'my.1password.com',
    runtime: createRuntime({
      spawn: () => {
        throw new Error('spawn failed')
      },
    }),
  })
  assert.deepEqual(syncOther, { status: 'authorization-failed' })

  const asyncEnoent = await authorizeOnePasswordTerminal({
    account: 'my.1password.com',
    runtime: createRuntime({
      spawn: () => {
        const child = new MockChildProcess()
        queueMicrotask(() =>
          child.emit(
            'error',
            Object.assign(new Error('missing'), { code: 'ENOENT' }),
          ),
        )
        return child as unknown as ChildProcess
      },
    }),
  })
  assert.deepEqual(asyncEnoent, { status: 'cli-unavailable' })

  const asyncOther = await authorizeOnePasswordTerminal({
    account: 'my.1password.com',
    runtime: createRuntime({
      spawn: () => {
        const child = new MockChildProcess()
        queueMicrotask(() => child.emit('error', new Error('boom')))
        return child as unknown as ChildProcess
      },
    }),
  })
  assert.deepEqual(asyncOther, { status: 'authorization-failed' })
})

test('authorizeOnePasswordTerminal times out, kills child, and handles kill errors and late events', async () => {
  const child1 = new MockChildProcess()
  const timedOutResult = await authorizeOnePasswordTerminal({
    account: 'my.1password.com',
    timeoutMs: 10,
    runtime: createRuntime({
      spawn: () => child1 as unknown as ChildProcess,
    }),
  })
  assert.deepEqual(timedOutResult, { status: 'timed-out' })
  assert.deepEqual(child1.killCalls, ['SIGKILL'])
  // Exercise post-timeout listeners for close and error.
  child1.emit('close', 0)
  child1.emit('error', new Error('late error'))

  const child2 = new MockChildProcess()
  child2.killError = new Error('already exited')
  const killThrowsResult = await authorizeOnePasswordTerminal({
    account: 'my.1password.com',
    timeoutMs: 10,
    runtime: createRuntime({
      spawn: () => child2 as unknown as ChildProcess,
    }),
  })
  assert.deepEqual(killThrowsResult, { status: 'timed-out' })
  assert.deepEqual(child2.killCalls, ['SIGKILL'])
  child2.emit('error', new Error('late error'))
  child2.emit('close', 1)
})
