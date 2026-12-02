import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type { CodexAccountUsage } from '../../../../.vowen/scripts/spend/codex-account.mts'

interface MockChildProcess extends EventEmitter {
  stdin: PassThrough
  stdout: PassThrough
  kill: () => boolean
}

interface SpawnMockState {
  spawn?:
    | ((
        command: string,
        args?: readonly string[],
        options?: Record<string, unknown>,
      ) => unknown)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.spend.codex-account.test.mocks')
const mockState: SpawnMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'spend/codex-account.mts'),
).href
const CHILD_PROCESS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/child-process.mts'),
).href
const MOCK_QUERY = '?codex-account-mock=1'

const WRAPPER_SOURCE = `
import * as real from '${CHILD_PROCESS_URL}'
const state = globalThis[Symbol.for('vowen.spend.codex-account.test.mocks')]
export function spawn(command, args, options) {
  if (state.spawn) {
    return state.spawn(command, args, options)
  }
  return real.spawn(command, args, options)
}
`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === CHILD_PROCESS_URL) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${CHILD_PROCESS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: WRAPPER_SOURCE,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  formatCodexAccountUsage,
  parseCodexAccountUsage,
  readCodexAccountUsage,
} = await import('../../../../.vowen/scripts/spend/codex-account.mts')

function createFakeTask(): {
  child: MockChildProcess
  rejectTask: (err: Error) => void
  task: Promise<never> & { process: MockChildProcess }
  writtenLines: string[]
} {
  const child = new EventEmitter() as MockChildProcess
  child.stdin = new PassThrough()
  child.stdout = new PassThrough()
  child.kill = () => true
  const writtenLines: string[] = []
  child.stdin.on('data', (chunk: Buffer) => {
    writtenLines.push(chunk.toString('utf8'))
  })
  let rejectTask!: (err: Error) => void
  const task = new Promise<never>((_resolve, reject) => {
    rejectTask = reject
  }) as Promise<never> & { process: MockChildProcess }
  Object.defineProperty(task, 'process', { value: child })
  return { child, rejectTask, task, writtenLines }
}

test('parseCodexAccountUsage validates top-level and bucket shapes', () => {
  assert.throws(() => parseCodexAccountUsage(null), /Invalid quota response/)
  assert.throws(() => parseCodexAccountUsage([]), /Invalid quota response/)
  assert.throws(() => parseCodexAccountUsage('bad'), /Invalid quota response/)

  assert.throws(
    () => parseCodexAccountUsage({ rateLimitsByLimitId: {} }),
    /Missing quota buckets/,
  )

  assert.throws(
    () => parseCodexAccountUsage({ rateLimits: null }),
    /Invalid quota bucket/,
  )
  assert.throws(
    () => parseCodexAccountUsage({ rateLimits: { limitId: 123 } }),
    /Invalid quota bucket/,
  )
  assert.throws(
    () => parseCodexAccountUsage({ rateLimitsByLimitId: { main: 'bad' } }),
    /Invalid quota bucket/,
  )
})

test('parseCodexAccountUsage validates windows, credits, labels, and spend control', () => {
  const baseBucket = {
    limitId: 'codex',
    limitName: 'Codex',
    planType: 'pro',
    primary: {
      usedPercent: 25,
      windowDurationMins: 300,
      resetsAt: 1_700_000_000,
    },
    secondary: {
      usedPercent: 10.5,
      windowDurationMins: 10_080,
      resetsAt: 1_700_500_000,
    },
    credits: {
      hasCredits: true,
      unlimited: false,
      balance: '42.50',
    },
    spendControlReached: false,
  }

  const parsedSingle = parseCodexAccountUsage({ rateLimits: baseBucket })
  assert.equal(parsedSingle.length, 1)
  assert.equal(parsedSingle[0]?.limitId, 'codex')
  assert.equal(parsedSingle[0]?.primary?.usedPercent, 25)
  assert.equal(parsedSingle[0]?.credits?.balance, '42.50')

  const parsedMap = parseCodexAccountUsage({
    rateLimitsByLimitId: {
      ignoredId: {
        ...baseBucket,
        limitId: 'old',
        primary: null,
        credits: null,
      },
    },
  })
  assert.equal(parsedMap[0]?.limitId, 'ignoredId')

  const badWindows: unknown[] = [
    'not-an-object',
    { usedPercent: -1, windowDurationMins: 60, resetsAt: 100 },
    { usedPercent: 101, windowDurationMins: 60, resetsAt: 100 },
    { usedPercent: Number.NaN, windowDurationMins: 60, resetsAt: 100 },
    { usedPercent: '50', windowDurationMins: 60, resetsAt: 100 },
    { usedPercent: 50, windowDurationMins: 0, resetsAt: 100 },
    {
      usedPercent: 50,
      windowDurationMins: Number.POSITIVE_INFINITY,
      resetsAt: 100,
    },
    { usedPercent: 50, windowDurationMins: '60', resetsAt: 100 },
    { usedPercent: 50, windowDurationMins: 60, resetsAt: -1 },
    { usedPercent: 50, windowDurationMins: 60, resetsAt: 1.5 },
    { usedPercent: 50, windowDurationMins: 60, resetsAt: 8_640_000_000_001 },
    { usedPercent: 50, windowDurationMins: 60, resetsAt: '100' },
  ]
  for (const badWindow of badWindows) {
    assert.throws(
      () =>
        parseCodexAccountUsage({
          rateLimits: { limitId: 'codex', primary: badWindow },
        }),
      /Invalid quota window/,
    )
  }

  const badCredits: unknown[] = [
    'nope',
    { hasCredits: 'yes', unlimited: false, balance: null },
    { hasCredits: true, unlimited: 'no', balance: null },
    { hasCredits: true, unlimited: false, balance: 12 },
    { hasCredits: true, unlimited: false, balance: '12.3.4' },
    { hasCredits: true, unlimited: false, balance: '-5' },
  ]
  for (const credits of badCredits) {
    assert.throws(
      () =>
        parseCodexAccountUsage({
          rateLimits: { limitId: 'codex', credits },
        }),
      /Invalid quota credits/,
    )
  }

  assert.throws(
    () =>
      parseCodexAccountUsage({
        rateLimits: { limitId: 'codex', limitName: 42 },
      }),
    /Invalid quota label/,
  )
  assert.throws(
    () =>
      parseCodexAccountUsage({
        rateLimits: { limitId: 'codex', planType: false },
      }),
    /Invalid quota label/,
  )
  assert.throws(
    () =>
      parseCodexAccountUsage({
        rateLimits: { limitId: 'codex', spendControlReached: 'yes' },
      }),
    /Invalid spend control/,
  )
})

test('readCodexAccountUsage completes handshake using default options via mocked spawn', async t => {
  t.after(() => {
    mockState.spawn = undefined
  })
  let seenCommand: string | undefined
  let seenArgs: readonly string[] | undefined
  let seenOptions: Record<string, unknown> | undefined
  const { child, task, writtenLines } = createFakeTask()

  mockState.spawn = (command, args, options) => {
    seenCommand = command
    seenArgs = args
    seenOptions = options
    queueMicrotask(() => {
      child.stdout.write('\n  \n')
      child.stdout.write(`${JSON.stringify({ method: 'telemetry' })}\n`)
      child.stdout.write(`${JSON.stringify({ id: 1, result: {} })}\n`)
      child.stdout.write(
        `${JSON.stringify({
          id: 2,
          result: {
            rateLimits: {
              limitId: 'codex',
              primary: {
                usedPercent: 20,
                windowDurationMins: 60,
                resetsAt: 1000,
              },
            },
          },
        })}\n`,
      )
      // Second chunk after finish exercises early return in stdout data handler.
      child.stdout.write(`${JSON.stringify({ id: 2, result: {} })}\n`)
    })
    return task
  }

  const usage = await readCodexAccountUsage()
  assert.equal(seenCommand, 'codex')
  assert.deepEqual(seenArgs, ['app-server', '--stdio'])
  assert.equal(seenOptions?.['env'], process.env)
  assert.equal(usage.source, 'codex-api')
  assert.equal(usage.error, undefined)
  assert.equal(usage.buckets.length, 1)
  assert.equal(usage.buckets[0]?.limitId, 'codex')
  assert.equal(writtenLines.length, 3)
  assert.match(writtenLines[0] ?? '', /"method":"initialize"/)
  assert.match(writtenLines[1] ?? '', /"method":"initialized"/)
  assert.match(writtenLines[2] ?? '', /"method":"account\/rateLimits\/read"/)
})

test('readCodexAccountUsage handles real child process handshake, errors, and timeout', async t => {
  t.after(() => {
    mockState.spawn = undefined
  })

  // Real child process completing the JSON-RPC handshake.
  const successScript = `
    let buf = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', chunk => {
      buf += chunk;
      for (const line of buf.split('\\n')) {
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        if (msg.id === 1) {
          process.stdout.write(JSON.stringify({ id: 1, result: { server: 'ok' } }) + '\\n');
        } else if (msg.id === 2) {
          process.stdout.write(JSON.stringify({
            id: 2,
            result: {
              rateLimitsByLimitId: {
                default: {
                  limitName: 'Default',
                  planType: 'plus',
                  primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: 1700000000 }
                }
              }
            }
          }) + '\\n');
          process.exit(0);
        }
      }
      buf = '';
    });
  `
  const okUsage = await readCodexAccountUsage({
    command: process.execPath,
    args: ['-e', successScript],
    env: { PATH: process.env['PATH'] ?? '' },
    timeoutMs: 5000,
  })
  assert.equal(okUsage.error, undefined)
  assert.equal(okUsage.buckets[0]?.limitId, 'default')
  assert.equal(okUsage.buckets[0]?.planType, 'plus')

  // Non-existent executable triggers child error event.
  const missingBinary = await readCodexAccountUsage({
    command: path.join(os.tmpdir(), `vowen-missing-codex-${process.pid}`),
    args: [],
    timeoutMs: 5000,
  })
  assert.equal(missingBinary.error, 'Codex quota API could not start')
  assert.deepEqual(missingBinary.buckets, [])

  // Child exiting immediately with non-zero code triggers close and task rejection.
  const exitFail = await readCodexAccountUsage({
    command: process.execPath,
    args: ['-e', 'process.exit(2)'],
    timeoutMs: 5000,
  })
  assert.ok(
    exitFail.error === 'Codex quota API closed without a result' ||
      exitFail.error === 'Codex quota API process failed',
  )

  // Timeout triggers timer callback.
  const timedOut = await readCodexAccountUsage({
    command: process.execPath,
    args: ['-e', 'setTimeout(() => {}, 5000)'],
    timeoutMs: 30,
  })
  assert.equal(timedOut.error, 'Codex quota request timed out')

  // Oversize output triggers byte limit guard.
  const oversize = await readCodexAccountUsage({
    command: process.execPath,
    args: ['-e', 'process.stdout.write("x".repeat(1_050_000))'],
    timeoutMs: 5000,
  })
  assert.equal(oversize.error, 'Codex quota response exceeded the output limit')
})

test('readCodexAccountUsage handles protocol, stdin, and process failures', async t => {
  t.after(() => {
    mockState.spawn = undefined
  })

  const runMocked = async (
    drive: (child: MockChildProcess, rejectTask: (err: Error) => void) => void,
  ): Promise<CodexAccountUsage> => {
    const { child, rejectTask, task } = createFakeTask()
    mockState.spawn = () => {
      queueMicrotask(() => drive(child, rejectTask))
      return task
    }
    return await readCodexAccountUsage({ timeoutMs: 500 })
  }

  const initErr = await runMocked(child => {
    child.stdout.write(`${JSON.stringify({ id: 1, error: { code: -1 } })}\n`)
  })
  assert.equal(initErr.error, 'Codex quota API initialization failed')

  const initBadResult = await runMocked(child => {
    child.stdout.write(`${JSON.stringify({ id: 1, result: 'not-record' })}\n`)
  })
  assert.equal(initBadResult.error, 'Codex quota API initialization failed')

  const accountErr = await runMocked(child => {
    child.stdout.write(`${JSON.stringify({ id: 1, result: {} })}\n`)
    child.stdout.write(`${JSON.stringify({ id: 2, error: { code: 401 } })}\n`)
  })
  assert.equal(accountErr.error, 'Codex quota API rejected the account request')

  const nonRecordMessage = await runMocked(child => {
    child.stdout.write('[1, 2, 3]\n')
  })
  assert.equal(
    nonRecordMessage.error,
    'Codex quota API returned an invalid response',
  )

  const malformedJson = await runMocked(child => {
    child.stdout.write('{not-json\n')
  })
  assert.equal(
    malformedJson.error,
    'Codex quota API returned an invalid response',
  )

  const stdinErr = await runMocked(child => {
    child.stdin.emit('error', new Error('EPIPE'))
  })
  assert.equal(stdinErr.error, 'Codex quota API input closed')

  const taskRejected = await runMocked((_child, rejectTask) => {
    rejectTask(new Error('non-zero exit'))
  })
  assert.equal(taskRejected.error, 'Codex quota API process failed')
})

test('formatCodexAccountUsage formats error and bucket details', () => {
  const errorLines = formatCodexAccountUsage({
    source: 'codex-api',
    checkedAt: '2026-01-01T00:00:00.000Z',
    buckets: [],
    error: 'boom',
  })
  assert.deepEqual(errorLines, [
    'Codex account: unavailable (boom). Checked 2026-01-01T00:00:00.000Z.',
    'No cached account record was substituted.',
  ])

  const formatted = formatCodexAccountUsage({
    source: 'codex-api',
    checkedAt: '2026-01-01T00:00:00.000Z',
    buckets: [
      {
        limitId: 'primary-id',
        limitName: 'Pro Seat',
        planType: 'pro',
        primary: {
          usedPercent: 30,
          windowDurationMins: 300,
          resetsAt: 1_700_000_000,
        },
        secondary: {
          usedPercent: 10,
          windowDurationMins: 10_080,
          resetsAt: 1_700_500_000,
        },
        credits: {
          hasCredits: true,
          unlimited: true,
          balance: null,
        },
        spendControlReached: true,
      },
      {
        limitId: 'fallback-id',
        credits: {
          hasCredits: true,
          unlimited: false,
          balance: '15.25',
        },
        spendControlReached: false,
      },
      {
        limitId: 'no-balance-id',
        credits: {
          hasCredits: false,
          unlimited: false,
          balance: null,
        },
      },
    ],
  })

  assert.equal(
    formatted[0],
    'Codex account: live signed-in API; checked 2026-01-01T00:00:00.000Z.',
  )
  assert.ok(formatted.includes('Pro Seat: plan pro'))
  assert.ok(
    formatted.includes(
      `  primary: 70% remaining in 300min window; resets ${new Date(1_700_000_000 * 1000).toISOString()}`,
    ),
  )
  assert.ok(
    formatted.includes(
      `  secondary: 90% remaining in 10080min window; resets ${new Date(1_700_500_000 * 1000).toISOString()}`,
    ),
  )
  assert.ok(formatted.includes('  Credits: unlimited'))
  assert.ok(formatted.includes('  Spend control reached: yes'))
  assert.ok(formatted.includes('fallback-id: plan unknown'))
  assert.ok(formatted.includes('  Credits: 15.25'))
  assert.ok(formatted.includes('  Spend control reached: no'))
  assert.ok(formatted.includes('  Credits: balance unavailable'))
  assert.equal(
    formatted.at(-1),
    'Quota percentages and credits are not a remaining token count. Task fit requires a measured consumption estimate.',
  )
})
