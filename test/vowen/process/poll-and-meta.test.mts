import assert from 'node:assert/strict'
import test from 'node:test'

import {
  decayIntervalMs,
  errorMessage,
  pollWithDecay,
} from '../../../.vowen/scripts/process/poll-with-decay.mts'
import {
  bareDoubleDashMessage,
  describeManifestText,
  hasBareDoubleDash,
  helpRequest,
  helpText,
  isJsonRequested,
} from '../../../.vowen/scripts/process/script-meta.mts'
import type { ScriptMeta } from '../../../.vowen/scripts/process/script-meta.mts'

const meta: ScriptMeta = {
  describe: 'checks one thing',
  help: 'Usage: node check.mts [--json]',
  json: 'result',
}

test('decay interval grows, caps, and handles nonpositive attempt indexes', () => {
  assert.equal(decayIntervalMs(0, { initialMs: 10, maxMs: 100 }), 10)
  assert.equal(decayIntervalMs(2, { initialMs: 10, factor: 2, maxMs: 100 }), 40)
  assert.equal(decayIntervalMs(20, { initialMs: 10, factor: 2, maxMs: 50 }), 50)
  assert.equal(decayIntervalMs(-1, { initialMs: 10, maxMs: 50 }), 10)
})

test('poll error formatter preserves Error messages and stringifies other values', () => {
  assert.equal(errorMessage(new Error('navigation')), 'navigation')
  assert.equal(errorMessage({ code: 'offline' }), '[object Object]')
})

test('poll succeeds after not-ready and thrown probes with deterministic jitter', async () => {
  let now = 0
  let calls = 0
  let firstWaits = 0
  const waits: number[] = []
  const result = await pollWithDecay(
    async () => {
      calls += 1
      if (calls === 1) {
        throw new Error('navigation pending')
      }
      if (calls === 2) {
        return undefined
      }
      return 'ready'
    },
    {
      budgetMs: 100,
      initialMs: 10,
      maxMs: 40,
      jitterRatio: 0.5,
      random: () => 1,
      now: () => now,
      sleep: async ms => {
        waits.push(ms)
        now += ms
      },
      onFirstWait: () => {
        firstWaits += 1
      },
    },
  )
  assert.deepEqual(result, {
    attempts: 3,
    elapsedMs: 38,
    timedOut: false,
    value: 'ready',
  })
  assert.deepEqual(waits, [15, 23])
  assert.equal(firstWaits, 1)
})

test('poll reports last thrown probe on timeout and respects attempt bounds', async () => {
  let now = 0
  const result = await pollWithDecay(
    async () => {
      throw 'offline'
    },
    {
      budgetMs: 100,
      initialMs: 1,
      maxAttempts: 2,
      jitterRatio: 0,
      now: () => now,
      sleep: async ms => {
        now += ms
      },
    },
  )
  assert.deepEqual(result, {
    attempts: 2,
    elapsedMs: 1,
    lastError: 'offline',
    timedOut: true,
  })
})

test('poll returns timeout without sleeping when the wall budget is already spent', async () => {
  let slept = false
  const result = await pollWithDecay(async () => undefined, {
    budgetMs: 0,
    now: () => 10,
    sleep: async () => {
      slept = true
    },
  })
  assert.equal(result.timedOut, true)
  assert.equal(result.attempts, 1)
  assert.equal(slept, false)
})

test('script metadata parses help, describe, and JSON flags independently', () => {
  assert.equal(helpRequest([]), undefined)
  assert.equal(helpRequest(['--help', '--describe']), 'describe')
  assert.equal(helpRequest(['-h']), 'help')
  assert.equal(isJsonRequested(['--describe', '--json']), true)
  assert.equal(isJsonRequested(['--JSON']), false)
  assert.equal(helpText('describe', meta), 'checks one thing')
  assert.equal(
    helpText('help', meta),
    'checks one thing\n\nUsage: node check.mts [--json]',
  )
})

test('script metadata renders stable CLI identity and bare separator guidance', () => {
  assert.equal(hasBareDoubleDash(['node', 'check.mts', '--']), true)
  assert.equal(hasBareDoubleDash(['node', '--json']), false)
  assert.match(bareDoubleDashMessage('check'), /pnpm run check --json/u)
  assert.deepEqual(
    JSON.parse(describeManifestText(meta, { name: 'check', version: '1' })),
    {
      $schema:
        'https://raw.githubusercontent.com/vowenpkg/vowen/main/schemas/cli-describe.schema.json',
      name: 'check',
      version: '1',
      description: 'checks one thing',
    },
  )
})
