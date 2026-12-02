import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'

import { REPO_ROOT } from '../../../../.vowen/scripts/paths.mts'
import { GH_ENV_TOKEN_VARS } from '../../../../.vowen/scripts/registry/gh-auth.mts'

interface MockSpawnCall {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
}

interface MockChild extends EventEmitter {
  stdin: {
    data: string[]
    end: (chunk?: string) => void
  }
  stdout: PassThrough
  stderr: PassThrough
  kills: Array<string | undefined>
  kill: (signal?: string) => boolean
}

interface MockState {
  sleepCalls: number[]
  sleepHandler: (ms: number) => Promise<void>
  spawnCalls: MockSpawnCall[]
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => MockChild
  tlsEnv: NodeJS.ProcessEnv
}

const MOCK_KEY = Symbol.for('vowen.test.githubDispatchMocks')

function createMockChild(): MockChild {
  const emitter = new EventEmitter() as MockChild
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const data: string[] = []
  emitter.stdin = {
    data,
    end: (chunk?: string) => {
      if (chunk !== undefined) {
        data.push(chunk)
      }
    },
  }
  emitter.stdout = stdout
  emitter.stderr = stderr
  emitter.kills = []
  emitter.kill = (signal?: string) => {
    emitter.kills.push(signal)
    return true
  }
  return emitter
}

const mockState: MockState = {
  sleepCalls: [],
  sleepHandler: async () => {},
  spawnCalls: [],
  spawnHandler: () => createMockChild(),
  tlsEnv: {},
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:github-dispatch-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.githubDispatchMocks')]
          export function spawn(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:github-dispatch-timers') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.githubDispatchMocks')]
          export async function sleep(ms) {
            state.sleepCalls.push(ms)
            return await state.sleepHandler(ms)
          }
        `,
      }
    }
    if (url === 'mock:github-dispatch-tls') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.githubDispatchMocks')]
          export async function withFilteredTlsChildEnv(callback) {
            return await callback({ ...state.tlsEnv })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/registry/github-dispatch.mts',
      )
    ) {
      if (specifier === 'node:child_process') {
        return {
          shortCircuit: true,
          url: 'mock:github-dispatch-child-process',
        }
      }
      if (specifier === '../promises/timers.mts') {
        return {
          shortCircuit: true,
          url: 'mock:github-dispatch-timers',
        }
      }
      if (specifier === '../process/tls-child-env.mts') {
        return {
          shortCircuit: true,
          url: 'mock:github-dispatch-tls',
        }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { downloadGithubDispatchApi, requestGithubDispatchApi } =
  await import('../../../../.vowen/scripts/registry/github-dispatch.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

function resetMockState(): void {
  mockState.sleepCalls = []
  mockState.sleepHandler = async () => {}
  mockState.spawnCalls = []
  mockState.spawnHandler = () => createMockChild()
  mockState.tlsEnv = {}
}

function scheduleChildResult(
  child: MockChild,
  result: {
    code?: number | null | undefined
    error?: unknown | undefined
    stderr?: Buffer | string | undefined
    stdout?: Buffer | string | undefined
  },
): void {
  queueMicrotask(() => {
    if (result.error !== undefined) {
      child.emit('error', result.error)
      return
    }
    if (result.stdout !== undefined) {
      child.stdout.push(result.stdout)
    }
    if (result.stderr !== undefined) {
      child.stderr.push(result.stderr)
    }
    child.stdout.end()
    child.stderr.end()
    child.emit('close', result.code ?? 0)
  })
}

test('requestGithubDispatchApi validates deadlineMs, allowEscapeSequences, and token', async () => {
  resetMockState()

  await assert.rejects(
    () =>
      requestGithubDispatchApi('repos/acme/app', {
        deadlineMs: Number.POSITIVE_INFINITY,
      }),
    TypeError,
  )

  await assert.rejects(
    () =>
      requestGithubDispatchApi('repos/acme/app/actions/jobs/1/logs', {
        method: 'POST',
        allowEscapeSequences: true,
      }),
    /Escape sequence output is only allowed for GitHub Actions job logs/u,
  )

  await assert.rejects(
    () =>
      requestGithubDispatchApi('repos/acme/app/actions/runs/1', {
        allowEscapeSequences: true,
      }),
    /Escape sequence output is only allowed for GitHub Actions job logs/u,
  )

  await assert.rejects(
    () => requestGithubDispatchApi('repos/acme/app', { token: '' }),
    /GitHub API token must not be empty/u,
  )
})

test('requestGithubDispatchApi selects pnpm vs gh, writes input, and supports allowEscapeSequences', async () => {
  resetMockState()
  mockState.tlsEnv = { PATH: '/usr/bin', GH_TOKEN: 'ambient-token' }
  const firstChild = createMockChild()
  mockState.spawnHandler = () => {
    scheduleChildResult(firstChild, { stdout: '{"ok":true}' })
    return firstChild
  }

  const res1 = await requestGithubDispatchApi(
    'repos/acme/app/actions/jobs/42/logs',
    {
      allowEscapeSequences: true,
      timeoutMs: 5000,
    },
  )
  assert.equal(res1.toString('utf8'), '{"ok":true}')
  assert.equal(mockState.spawnCalls[0]!.command, 'gh')
  assert.deepEqual(mockState.spawnCalls[0]!.args, [
    'api',
    '--method',
    'GET',
    'repos/acme/app/actions/jobs/42/logs',
    '--allow-escape-sequences',
  ])
  assert.equal(mockState.spawnCalls[0]!.options['cwd'], REPO_ROOT)
  assert.equal(mockState.spawnCalls[0]!.options['shell'], false)
  assert.deepEqual(mockState.spawnCalls[0]!.options['stdio'], [
    'ignore',
    'pipe',
    'pipe',
  ])

  resetMockState()
  mockState.tlsEnv = {
    GITHUB_ENTERPRISE_TOKEN: 'ent',
    GITHUB_TOKEN: 'gh',
    GH_ENTERPRISE_TOKEN: 'ghe',
    GH_TOKEN: 'ambient',
  }
  const secondChild = createMockChild()
  mockState.spawnHandler = () => {
    scheduleChildResult(secondChild, { stdout: 'dispatched' })
    return secondChild
  }

  const res2 = await requestGithubDispatchApi('repos/acme/app/dispatches', {
    method: 'POST',
    deadlineMs: Number.NaN, // ignored for POST
    input: { ref: 'main' },
    token: 'override-token',
  })
  assert.equal(res2.toString('utf8'), 'dispatched')
  assert.equal(mockState.spawnCalls[0]!.command, 'gh')
  assert.deepEqual(mockState.spawnCalls[0]!.args, [
    'api',
    '--method',
    'POST',
    'repos/acme/app/dispatches',
    '--input',
    '-',
  ])
  assert.deepEqual(secondChild.stdin.data, ['{"ref":"main"}'])
  const childEnv = mockState.spawnCalls[0]!.options['env'] as NodeJS.ProcessEnv
  assert.equal(childEnv['GH_HOST'], 'github.com')
  assert.equal(childEnv['GH_TOKEN'], 'override-token')
  for (const name of GH_ENV_TOKEN_VARS) {
    if (name !== 'GH_TOKEN') {
      assert.equal(childEnv[name], undefined)
    }
  }

  resetMockState()
  mockState.tlsEnv = { PATH: '/usr/bin' }
  const thirdChild = createMockChild()
  mockState.spawnHandler = () => {
    scheduleChildResult(thirdChild, { stdout: 'via-pnpm' })
    return thirdChild
  }
  const res3 = await requestGithubDispatchApi('user')
  assert.equal(res3.toString('utf8'), 'via-pnpm')
  assert.equal(mockState.spawnCalls[0]!.command, 'pnpm')
  assert.deepEqual(mockState.spawnCalls[0]!.args, [
    '--silent',
    'gh',
    'api',
    '--method',
    'GET',
    'user',
  ])
})

test('requestGithubDispatchApi parses CRLF and LF HTTP responses and rejects invalid ones', async t => {
  resetMockState()
  t.mock.method(Date, 'now', () => 1_000_000)

  const cases = [
    {
      name: 'CRLF headers and body',
      stdout:
        'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nIgnoredLine\r\n\r\n{"a":1}',
      expected: '{"a":1}',
    },
    {
      name: 'LF headers with HTTP/2 and empty body',
      stdout: 'HTTP/2 204\nX-Empty: yes\n\n',
      expected: '',
    },
    {
      name: 'LF separator appears before CRLF inside body',
      stdout: 'HTTP/1.1 200 OK\nX-Test: 1\n\nbody\r\n\r\nmore',
      expected: 'body\r\n\r\nmore',
    },
    {
      name: 'CRLF separator appears before LF inside body',
      stdout: 'HTTP/1.1 200 OK\r\nX-Test: 1\r\n\r\nbody\n\nmore',
      expected: 'body\n\nmore',
    },
  ]

  for (const item of cases) {
    mockState.spawnCalls = []
    mockState.spawnHandler = () => {
      const child = createMockChild()
      scheduleChildResult(child, { stdout: item.stdout })
      return child
    }
    const body = await requestGithubDispatchApi('repos/acme/app', {
      deadlineMs: 1_010_000,
    })
    assert.equal(body.toString('utf8'), item.expected, item.name)
    assert.ok(mockState.spawnCalls[0]!.args.includes('--include'))
  }

  for (const badStdout of [
    'no separator at all',
    `${'x'.repeat(65_537)}\n\nbody`,
    'NOT-HTTP 200 OK\n\nbody',
    'HTTP/1.1 199 Info\n\nbody',
    'HTTP/1.1 302 Found\n\nbody',
  ]) {
    mockState.spawnHandler = () => {
      const child = createMockChild()
      scheduleChildResult(child, { stdout: badStdout })
      return child
    }
    await assert.rejects(
      () =>
        requestGithubDispatchApi('repos/acme/app', { deadlineMs: 1_010_000 }),
      /GitHub API response is invalid/u,
    )
  }
})

test('requestGithubDispatchApi handles non-zero exit codes, spawn errors, and rate-limit retries', async t => {
  resetMockState()
  let now = 1_000_000
  t.mock.method(Date, 'now', () => now)
  mockState.sleepHandler = async ms => {
    now += ms
  }

  // Non-zero exit without deadlineMs rejects immediately (null exit code -> code: 1).
  mockState.spawnHandler = () => {
    const child = createMockChild()
    queueMicrotask(() => {
      child.stderr.push('boom')
      child.stdout.end()
      child.stderr.end()
      child.emit('close', null)
    })
    return child
  }
  await assert.rejects(
    () => requestGithubDispatchApi('repos/acme/app'),
    (error: Error & { code?: number }) =>
      error.message === 'boom' && error.code === 1,
  )

  // Spawn error without stdout rejects without retrying even when deadlineMs is set.
  mockState.spawnHandler = () => {
    const child = createMockChild()
    scheduleChildResult(child, { error: new Error('spawn ENOENT') })
    return child
  }
  await assert.rejects(
    () => requestGithubDispatchApi('repos/acme/app', { deadlineMs: 1_010_000 }),
    /spawn ENOENT/u,
  )

  // Non-Buffer stdout on thrown error hits !Buffer.isBuffer(output).
  mockState.spawnHandler = () => {
    const child = createMockChild()
    scheduleChildResult(child, {
      error: Object.assign(new Error('weird'), { stdout: 'not-a-buffer' }),
    })
    return child
  }
  await assert.rejects(
    () => requestGithubDispatchApi('repos/acme/app', { deadlineMs: 1_010_000 }),
    /weird/u,
  )

  // 403 without retry headers does not retry.
  mockState.spawnHandler = () => {
    const child = createMockChild()
    scheduleChildResult(child, {
      code: 1,
      stderr: 'forbidden',
      stdout: 'HTTP/1.1 403 Forbidden\r\n\r\n',
    })
    return child
  }
  await assert.rejects(
    () => requestGithubDispatchApi('repos/acme/app', { deadlineMs: 1_010_000 }),
    /forbidden/u,
  )

  // Non-403/429 error status (500) does not retry.
  mockState.spawnHandler = () => {
    const child = createMockChild()
    scheduleChildResult(child, {
      code: 1,
      stderr: 'server error',
      stdout: 'HTTP/1.1 500 Server Error\r\n\r\n',
    })
    return child
  }
  await assert.rejects(
    () => requestGithubDispatchApi('repos/acme/app', { deadlineMs: 1_010_000 }),
    /server error/u,
  )

  // Retry on 403 numeric retry-after, 403 HTTP-date retry-after, 403 x-ratelimit-reset, then 200 OK.
  resetMockState()
  now = 1_000_000
  mockState.sleepHandler = async ms => {
    now += ms
  }
  const httpDate = new Date(now + 4000).toUTCString()
  const resetEpochSec = Math.floor((now + 10_000) / 1000)
  let attempt = 0
  const retryResponses = [
    {
      code: 1,
      stderr: 'rate limited 1',
      stdout: 'HTTP/1.1 403 Forbidden\r\nRetry-After: 2\r\n\r\n',
    },
    {
      code: 1,
      stderr: 'rate limited 2',
      stdout: `HTTP/1.1 403 Forbidden\r\nRetry-After: ${httpDate}\r\n\r\n`,
    },
    {
      code: 1,
      stderr: 'rate limited 3',
      stdout: `HTTP/1.1 403 Forbidden\r\nX-RateLimit-Remaining: 0\r\nX-RateLimit-Reset: ${resetEpochSec}\r\n\r\n`,
    },
    {
      code: 0,
      stdout: 'HTTP/1.1 200 OK\r\n\r\nrecovered',
    },
  ]
  mockState.spawnHandler = () => {
    const child = createMockChild()
    scheduleChildResult(child, retryResponses[attempt++]!)
    return child
  }
  const recovered = await requestGithubDispatchApi('repos/acme/app', {
    deadlineMs: now + 30_000,
  })
  assert.equal(recovered.toString('utf8'), 'recovered')
  assert.equal(mockState.sleepCalls.length, 3)

  // 429 without headers uses 60_000 backoff capped at deadline and throws ETIMEDOUT when budget expires.
  resetMockState()
  now = 2_000_000
  mockState.sleepHandler = async ms => {
    now += ms
  }
  mockState.spawnHandler = () => {
    const child = createMockChild()
    scheduleChildResult(child, {
      code: 1,
      stderr: 'too many requests',
      stdout: 'HTTP/1.1 429 Too Many Requests\r\n\r\n',
    })
    return child
  }
  await assert.rejects(
    () =>
      requestGithubDispatchApi('repos/acme/app', { deadlineMs: now + 5000 }),
    (error: Error & { code?: string; cause?: unknown }) =>
      error.code === 'ETIMEDOUT' &&
      error.cause instanceof Error &&
      error.cause.message === 'too many requests',
  )
  assert.deepEqual(mockState.sleepCalls, [5000])

  // Expired deadline right at entry throws ETIMEDOUT immediately.
  await assert.rejects(
    () => requestGithubDispatchApi('repos/acme/app', { deadlineMs: now - 1 }),
    (error: Error & { code?: string }) => error.code === 'ETIMEDOUT',
  )
})

test('downloadGithubDispatchApi validates maxBytes, writes files, handles backpressure, and deletes stale output', async t => {
  resetMockState()
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gh-dispatch-dl-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const dest = path.join(dir, 'artifact.bin')

  for (const invalid of [0, -5, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(
      () => downloadGithubDispatchApi('repos/acme/app/tarball', dest, invalid),
      /positive byte limit/u,
    )
  }

  // Existing destination is removed first; pnpm branch and backpressure (drain) are exercised.
  writeFileSync(dest, 'stale-content', 'utf8')
  const largeChunk = Buffer.alloc(128 * 1024, 0x61)
  let paused = false
  let resumed = false
  mockState.spawnHandler = () => {
    const child = createMockChild()
    const origPause = child.stdout.pause.bind(child.stdout)
    const origResume = child.stdout.resume.bind(child.stdout)
    child.stdout.pause = () => {
      paused = true
      return origPause()
    }
    child.stdout.resume = () => {
      resumed = true
      return origResume()
    }
    queueMicrotask(() => {
      child.stdout.emit('data', largeChunk)
      child.stdout.emit('data', Buffer.from('tail'))
      child.stdout.end()
      child.stderr.end()
      child.emit('close', 0)
    })
    return child
  }

  await downloadGithubDispatchApi('repos/acme/app/tarball', dest, 256 * 1024)
  assert.equal(mockState.spawnCalls[0]!.command, 'pnpm')
  assert.deepEqual(mockState.spawnCalls[0]!.args, [
    '--silent',
    'gh',
    'api',
    '--method',
    'GET',
    'repos/acme/app/tarball',
  ])
  assert.equal(paused, true)
  assert.equal(resumed, true)
  assert.equal(
    readFileSync(dest).length,
    largeChunk.length + Buffer.byteLength('tail'),
  )
})

test('downloadGithubDispatchApi cleans up on byte-limit overflow, timeout, non-zero exit, child error, and write error', async t => {
  resetMockState()
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gh-dispatch-dl-err-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  // 1. Exceeded byte limit with gh executable (via token).
  const overflowDest = path.join(dir, 'overflow.bin')
  mockState.spawnHandler = () => {
    const child = createMockChild()
    child.kill = signal => {
      child.kills.push(signal)
      queueMicrotask(() => child.emit('close', 1))
      return true
    }
    setTimeout(() => {
      child.stdout.emit('data', Buffer.alloc(64, 0x42))
    }, 10)
    return child
  }
  await assert.rejects(
    () =>
      downloadGithubDispatchApi('repos/acme/app/tarball', overflowDest, 16, {
        token: 'tok-1',
      }),
    /exceeded its byte limit/u,
  )
  assert.equal(mockState.spawnCalls[0]!.command, 'gh')
  assert.deepEqual(mockState.spawnCalls[0]!.args, [
    'api',
    '--method',
    'GET',
    'repos/acme/app/tarball',
  ])
  assert.equal(existsSync(overflowDest), false)

  // 2. Exceeded timeout.
  resetMockState()
  const timeoutDest = path.join(dir, 'timeout.bin')
  mockState.spawnHandler = () => {
    const child = createMockChild()
    child.kill = signal => {
      child.kills.push(signal)
      queueMicrotask(() => child.emit('close', 1))
      return true
    }
    return child
  }
  await assert.rejects(
    () =>
      downloadGithubDispatchApi('repos/acme/app/tarball', timeoutDest, 1024, {
        timeoutMs: 25,
      }),
    /exceeded its deadline/u,
  )
  assert.equal(existsSync(timeoutDest), false)

  // 3. Non-zero exit with > 65_536 bytes of stderr truncates stderr buffer.
  resetMockState()
  const exitDest = path.join(dir, 'exit-fail.bin')
  mockState.spawnHandler = () => {
    const child = createMockChild()
    setTimeout(() => {
      child.stderr.emit('data', Buffer.alloc(70_000, 0x65))
      child.stderr.emit('data', Buffer.from('overflow'))
      child.emit('close', 2)
    }, 10)
    return child
  }
  await assert.rejects(
    () => downloadGithubDispatchApi('repos/acme/app/tarball', exitDest, 1024),
    (error: Error) =>
      error.message.startsWith('GitHub API download failed with status 2: ') &&
      error.message.length < 66_000,
  )
  assert.equal(existsSync(exitDest), false)

  // 4. Child error event before close.
  resetMockState()
  const childErrDest = path.join(dir, 'child-err.bin')
  mockState.spawnHandler = () => {
    const child = createMockChild()
    setTimeout(() => {
      child.emit('error', new Error('child crashed'))
      child.emit('close', 1)
    }, 10)
    return child
  }
  await assert.rejects(
    () =>
      downloadGithubDispatchApi('repos/acme/app/tarball', childErrDest, 1024),
    /child crashed/u,
  )
  assert.equal(existsSync(childErrDest), false)

  // 5. Write stream error (missing parent directory -> ENOENT) kills child and rejects.
  resetMockState()
  const missingParentDest = path.join(dir, 'missing-subdir', 'artifact.bin')
  mockState.spawnHandler = () => {
    const child = createMockChild()
    child.kill = signal => {
      child.kills.push(signal)
      queueMicrotask(() => child.emit('close', 1))
      return true
    }
    return child
  }
  await assert.rejects(
    () =>
      downloadGithubDispatchApi(
        'repos/acme/app/tarball',
        missingParentDest,
        1024,
      ),
    /ENOENT/u,
  )
  mkdirSync(path.join(dir, 'missing-subdir'), { recursive: true })
  assert.equal(existsSync(missingParentDest), false)
})
