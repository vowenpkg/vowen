import assert from 'node:assert/strict'
import type { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

interface MockChildProcess extends EventEmitter {
  kill: (signal?: string) => boolean
  killedSignals: Array<string | undefined>
  stderr: EventEmitter
  stdout: EventEmitter
}

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface TaskMockState {
  spawnCalls: SpawnCall[]
  spawnHandler: (
    child: MockChildProcess,
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => void
}

const MOCK_KEY = Symbol.for('vowen.test.browserBrowseTaskMocks')

const mockState: TaskMockState = {
  spawnCalls: [],
  spawnHandler: child => {
    queueMicrotask(() => {
      child.stdout.emit('data', Buffer.from('{"tab":1}\n'))
      child.emit('close', 0)
    })
  },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:browse-task-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { EventEmitter } from 'node:events'
          const state = globalThis[Symbol.for('vowen.test.browserBrowseTaskMocks')]
          export function spawn(command, args = [], options = {}) {
            const child = new EventEmitter()
            child.stdout = new EventEmitter()
            child.stderr = new EventEmitter()
            child.killedSignals = []
            child.kill = signal => {
              child.killedSignals.push(signal)
              return true
            }
            state.spawnCalls.push({ command, args, options })
            state.spawnHandler(child, command, args, options)
            return child
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/browser/browse/task.mts') &&
      specifier === 'node:child_process'
    ) {
      return { shortCircuit: true, url: 'mock:browse-task-child-process' }
    }
    return nextResolve(specifier, context)
  },
})

const {
  browseHandoffContinued,
  openBrowseTask,
  validateBrowseAllowedOrigins,
  withBrowseTask,
} = await import('../../../../../.vowen/scripts/browser/browse/task.mts')

const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'browse-task-test-'))
const fakeBrowseBin = path.join(tmpDir, 'browse')
writeFileSync(fakeBrowseBin, '#!/bin/sh\n', 'utf8')

const hadBrowseBin = Object.prototype.hasOwnProperty.call(
  process.env,
  'VOWEN_BROWSE_BIN',
)
const previousBrowseBin = process.env['VOWEN_BROWSE_BIN']
process.env['VOWEN_BROWSE_BIN'] = fakeBrowseBin

test.after(() => {
  if (hadBrowseBin && previousBrowseBin !== undefined) {
    process.env['VOWEN_BROWSE_BIN'] = previousBrowseBin
  } else {
    delete process.env['VOWEN_BROWSE_BIN']
  }
  rmSync(tmpDir, { force: true, recursive: true })
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(
  handler: TaskMockState['spawnHandler'] = child => {
    queueMicrotask(() => {
      child.stderr.emit('data', Buffer.from('debug\n'))
      child.stdout.emit('data', Buffer.from('{"tab":42}'))
      child.emit('close', 0)
    })
  },
): void {
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = handler
}

function parseCallPayload(call: SpawnCall | undefined): unknown {
  assert.ok(call)
  assert.equal(call.args[1], '--json')
  return JSON.parse(call.args[2] ?? '')
}

function respondWithJsonSequence(values: unknown[]): void {
  let index = 0
  resetMocks(child => {
    const value = values[index++]
    queueMicrotask(() => {
      child.stderr.emit('data', Buffer.from('stderr-noise\n'))
      child.stdout.emit('data', Buffer.from(JSON.stringify(value)))
      child.emit('close', 0)
    })
  })
}

test('browseHandoffContinued detects continued handoff outcomes', () => {
  assert.equal(browseHandoffContinued({ outcome: 'continued' }), true)
  assert.equal(browseHandoffContinued({ outcome: 'cancelled' }), false)
  assert.equal(browseHandoffContinued({}), false)
  assert.equal(browseHandoffContinued(null), false)
  assert.equal(browseHandoffContinued(undefined), false)
  assert.equal(browseHandoffContinued('continued'), false)
})

test('validateBrowseAllowedOrigins accepts valid origins and deduplicates them', () => {
  const origins = validateBrowseAllowedOrigins([
    'https://app.example.com',
    'https://app.example.com',
    'http://localhost:3000',
    'http://127.0.0.1:8080',
    'http://[::1]:9090',
  ])
  assert.deepEqual(origins, [
    'https://app.example.com',
    'http://localhost:3000',
    'http://127.0.0.1:8080',
    'http://[::1]:9090',
  ])
})

test('validateBrowseAllowedOrigins rejects invalid, non-exact, insecure, empty, and oversized origin lists', () => {
  assert.throws(
    () => validateBrowseAllowedOrigins(['not-a-url']),
    /Invalid Browse allowed origin: not-a-url/,
  )
  assert.throws(
    () => validateBrowseAllowedOrigins(['ftp://example.com']),
    /Browse allowed origins must be exact HTTP origins\./,
  )
  assert.throws(
    () => validateBrowseAllowedOrigins(['https://example.com/']),
    /Browse allowed origins must be exact HTTP origins\./,
  )
  assert.throws(
    () => validateBrowseAllowedOrigins(['https://user:pass@example.com']),
    /Browse allowed origins must be exact HTTP origins\./,
  )
  assert.throws(
    () => validateBrowseAllowedOrigins(['http://example.com']),
    /Browse HTTP origins are allowed only for localhost\./,
  )
  assert.throws(
    () => validateBrowseAllowedOrigins([]),
    /Browse tasks need between one and eight exact origins\./,
  )
  const nineOrigins = Array.from(
    { length: 9 },
    (_, i) => `https://origin-${i}.example.com`,
  )
  assert.throws(
    () => validateBrowseAllowedOrigins(nineOrigins),
    /Browse tasks need between one and eight exact origins\./,
  )
})

test('openBrowseTask validates targetUrl, group, browserId, timeoutMs, and opened tab', async () => {
  resetMocks()

  await assert.rejects(
    openBrowseTask({
      allowedOrigins: ['https://example.com'],
      group: 'login',
      targetUrl: 'not-a-url',
    }),
    TypeError,
  )

  await assert.rejects(
    openBrowseTask({
      allowedOrigins: ['https://example.com'],
      group: 'login',
      targetUrl: 'https://other.example.com/path',
    }),
    /Browse task target is outside its allowed origins\./,
  )

  await assert.rejects(
    openBrowseTask({
      allowedOrigins: ['https://example.com'],
      group: 'login',
      targetUrl: 'blob:https://example.com/1234',
    }),
    /Browse task target must use HTTP or HTTPS\./,
  )

  for (const badGroup of ['', '   ', 'bad\ngroup', 'g'.repeat(81)]) {
    await assert.rejects(
      openBrowseTask({
        allowedOrigins: ['https://example.com'],
        group: badGroup,
        targetUrl: 'https://example.com/',
      }),
      /Invalid Browse task group\./,
    )
  }

  for (const badBrowser of ['', '  ', 'bad\0id', 'b'.repeat(201)]) {
    await assert.rejects(
      openBrowseTask({
        allowedOrigins: ['https://example.com'],
        browserId: badBrowser,
        group: 'login',
        targetUrl: 'https://example.com/',
      }),
      /Invalid Browse browser identity\./,
    )
  }

  for (const badTimeout of [
    0,
    -5,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    24 * 60 * 60 * 1000 + 1,
  ]) {
    await assert.rejects(
      openBrowseTask({
        allowedOrigins: ['https://example.com'],
        group: 'login',
        targetUrl: 'https://example.com/',
        timeoutMs: badTimeout,
      }),
      /Browse timeout must be a positive safe integer\./,
    )
  }

  assert.equal(mockState.spawnCalls.length, 0)

  for (const badOpen of [null, 'oops', {}, { tab: '42' }, { tab: 1.5 }]) {
    respondWithJsonSequence([badOpen])
    await assert.rejects(
      openBrowseTask({
        allowedOrigins: ['https://example.com'],
        group: 'login',
        targetUrl: 'https://example.com/',
      }),
      /Browse did not return an owned task tab\./,
    )
  }
})

test('openBrowseTask supports call and navigate', async () => {
  respondWithJsonSequence([
    { tab: 7 },
    { ok: true },
    { clicked: true },
    { navigated: true },
    { url: 'https://example.com/next' },
  ])

  const task = await openBrowseTask({
    allowedOrigins: ['https://example.com'],
    browserId: 'chrome-main',
    group: 'checkout',
    targetUrl: 'https://example.com/start',
    timeoutMs: 1200,
  })

  assert.equal(task.tabId, 7)
  assert.deepEqual(await task.call('snapshot'), { ok: true })
  assert.deepEqual(await task.call('click', { selector: '#submit' }), {
    clicked: true,
  })
  assert.deepEqual(
    await task.call('navigate', { url: 'https://example.com/step-2' }),
    { navigated: true },
  )

  await assert.rejects(
    task.call('navigate', {}),
    /Browse navigation needs a URL\./,
  )
  await assert.rejects(
    task.call('navigate', { url: 'https://evil.example.com/' }),
    /Browse navigation is outside the allowed origins\./,
  )

  assert.deepEqual(await task.navigate('https://example.com/next'), {
    url: 'https://example.com/next',
  })
  await assert.rejects(
    task.navigate('https://evil.example.com/'),
    /Browse navigation is outside the allowed origins\./,
  )

  assert.equal(mockState.spawnCalls.length, 5)
  const [openCall, snapshotCall, clickCall, callNavCall, navCall] =
    mockState.spawnCalls

  assert.equal(openCall?.command, fakeBrowseBin)
  assert.deepEqual(openCall?.options, {
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  assert.equal(openCall?.args[0], 'navigate')
  assert.deepEqual(parseCallPayload(openCall), {
    allowedOrigins: ['https://example.com'],
    browser: 'chrome-main',
    group: 'checkout',
    timeout: 1200,
    url: 'https://example.com/start',
    waitUntil: 'domcontentloaded',
  })

  assert.equal(snapshotCall?.args[0], 'snapshot')
  assert.deepEqual(parseCallPayload(snapshotCall), { tab: 7 })

  assert.equal(clickCall?.args[0], 'click')
  assert.deepEqual(parseCallPayload(clickCall), {
    selector: '#submit',
    tab: 7,
  })

  assert.equal(callNavCall?.args[0], 'navigate')
  assert.deepEqual(parseCallPayload(callNavCall), {
    tab: 7,
    url: 'https://example.com/step-2',
  })

  assert.equal(navCall?.args[0], 'navigate')
  assert.deepEqual(parseCallPayload(navCall), {
    tab: 7,
    timeout: 1200,
    url: 'https://example.com/next',
    waitUntil: 'domcontentloaded',
  })
})

test('openBrowseTask supports handoff and close', async () => {
  respondWithJsonSequence([
    { tab: 7 },
    { outcome: 'continued' },
    { outcome: 'continued' },
    { closed: true },
  ])

  const task = await openBrowseTask({
    allowedOrigins: ['https://example.com'],
    group: 'checkout',
    targetUrl: 'https://example.com/start',
    timeoutMs: 1200,
  })

  assert.deepEqual(await task.handoff('Complete 2FA'), {
    outcome: 'continued',
  })
  assert.deepEqual(await task.handoff('Confirm sign-in', 2500), {
    outcome: 'continued',
  })

  await assert.rejects(task.handoff(''), /Invalid Browse handoff reason\./)
  await assert.rejects(
    task.handoff('x'.repeat(2001)),
    /Invalid Browse handoff reason\./,
  )
  await assert.rejects(
    task.handoff('Valid reason', 0),
    /Browse timeout must be a positive safe integer\./,
  )

  await task.close()

  assert.equal(mockState.spawnCalls.length, 4)
  const [, handoffDefaultCall, handoffExplicitCall, closeCall] =
    mockState.spawnCalls

  assert.equal(handoffDefaultCall?.args[0], 'handoff')
  assert.deepEqual(parseCallPayload(handoffDefaultCall), {
    message: 'Complete 2FA',
    tab: 7,
    timeoutSeconds: 2,
  })

  assert.equal(handoffExplicitCall?.args[0], 'handoff')
  assert.deepEqual(parseCallPayload(handoffExplicitCall), {
    message: 'Confirm sign-in',
    tab: 7,
    timeoutSeconds: 3,
  })

  assert.equal(closeCall?.args[0], 'tabs')
  assert.deepEqual(parseCallPayload(closeCall), {
    action: 'close',
    tab: 7,
  })
})

test('invokeBrowse handles raw text, empty output, non-zero exit, spawn error, and timeouts', async () => {
  let step = 0
  let timedOutChild: MockChildProcess | undefined

  resetMocks(child => {
    const current = step++
    if (current === 0) {
      queueMicrotask(() => {
        child.stdout.emit('data', Buffer.from('{"tab":9}'))
        child.emit('close', 0)
      })
      return
    }
    if (current === 1) {
      queueMicrotask(() => {
        child.stdout.emit('data', Buffer.from('plain text '))
        child.stdout.emit('data', Buffer.from('response\n'))
        child.emit('close', 0)
      })
      return
    }
    if (current === 2) {
      queueMicrotask(() => {
        child.stdout.emit('data', Buffer.from('   \n'))
        child.emit('close', 0)
      })
      return
    }
    if (current === 3) {
      queueMicrotask(() => {
        child.emit('close', 2)
      })
      return
    }
    if (current === 4) {
      queueMicrotask(() => {
        child.emit('error', new Error('ENOENT'))
      })
      return
    }
    timedOutChild = child
  })

  const task = await openBrowseTask({
    allowedOrigins: ['https://example.com'],
    group: 'errors',
    targetUrl: 'https://example.com/',
    timeoutMs: 10,
  })

  assert.equal(await task.call<string>('read'), 'plain text response')

  await assert.rejects(
    task.call('read'),
    /Browse read returned an empty response\./,
  )

  await assert.rejects(
    task.call('eval'),
    /Browse eval failed with exit code 2\./,
  )

  await assert.rejects(task.call('press'), /ENOENT/)

  await assert.rejects(task.call('wait_for'), /Browse task timed out\./)
  assert.deepEqual(timedOutChild?.killedSignals, ['SIGTERM'])
})

test('withBrowseTask returns callback result, rethrows callback errors, and aggregates close failures', async () => {
  respondWithJsonSequence([{ tab: 11 }, { text: 'hello' }, { closed: true }])
  const result = await withBrowseTask(
    {
      allowedOrigins: ['https://example.com'],
      group: 'with-ok',
      targetUrl: 'https://example.com/',
    },
    async task => {
      assert.equal(task.tabId, 11)
      return await task.call<{ text: string }>('read')
    },
  )
  assert.deepEqual(result, { text: 'hello' })
  assert.equal(mockState.spawnCalls.length, 3)

  respondWithJsonSequence([{ tab: 12 }, { closed: true }])
  const boom = new Error('task failed')
  await assert.rejects(
    withBrowseTask(
      {
        allowedOrigins: ['https://example.com'],
        group: 'with-err',
        targetUrl: 'https://example.com/',
      },
      async () => {
        throw boom
      },
    ),
    err => err === boom,
  )
  assert.equal(mockState.spawnCalls.length, 2)

  let callIndex = 0
  resetMocks(child => {
    const idx = callIndex++
    queueMicrotask(() => {
      if (idx === 0) {
        child.stdout.emit('data', Buffer.from('{"tab":13}'))
        child.emit('close', 0)
      } else {
        child.emit('close', 1)
      }
    })
  })
  const primaryError = new Error('primary failure')
  await assert.rejects(
    withBrowseTask(
      {
        allowedOrigins: ['https://example.com'],
        group: 'with-agg',
        targetUrl: 'https://example.com/',
      },
      async () => {
        throw primaryError
      },
    ),
    err => {
      assert.ok(err instanceof AggregateError)
      assert.equal(
        err.message,
        'Browse task failed and its owned tab could not be closed.',
      )
      assert.equal(err.cause, primaryError)
      assert.equal(err.errors.length, 2)
      assert.equal(err.errors[0], primaryError)
      assert.match(
        (err.errors[1] as Error).message,
        /Browse tabs failed with exit code 1\./,
      )
      return true
    },
  )
})
