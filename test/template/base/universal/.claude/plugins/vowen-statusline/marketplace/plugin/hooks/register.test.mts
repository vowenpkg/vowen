import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  percent,
  readSpendSnapshot,
  register,
  updateStatus,
} from '../../../../../../../../../../template/base/universal/.claude/plugins/vowen-statusline/marketplace/plugin/hooks/register.mts'

interface MockContextOptions {
  home?: string | undefined
  model?: string | undefined
  readFile?: (filePath: string) => Uint8Array | Promise<Uint8Array>
  throwInModel?: boolean
  throwInStatusFirst?: boolean
  throwInUsage?: boolean
  usage?: { context?: { percent?: number | undefined } | undefined } | undefined
}

function createMockContext(options: MockContextOptions = {}) {
  const statuses: string[] = []
  let statusCalls = 0
  return {
    $: {
      env: {
        get: async (name: string) =>
          name === 'HOME' ? options.home : undefined,
      },
      fs: {
        read: async (filePath: string) => {
          if (options.readFile) {
            return options.readFile(filePath)
          }
          throw new Error(`missing file: ${filePath}`)
        },
      },
      session: {
        model: async () => {
          if (options.throwInModel) {
            throw new Error('model failed')
          }
          return options.model
        },
        usage: async () => {
          if (options.throwInUsage) {
            throw new Error('usage failed')
          }
          return options.usage
        },
      },
      ui: {
        status: async (text: string) => {
          statusCalls += 1
          if (options.throwInStatusFirst && statusCalls === 1) {
            throw new Error('status failed')
          }
          statuses.push(text)
        },
      },
    },
    statuses,
  }
}

test('percent rounds and clamps finite numbers and rejects non-finite or non-numeric values', () => {
  assert.equal(percent(-5), 0)
  assert.equal(percent(0), 0)
  assert.equal(percent(42.6), 43)
  assert.equal(percent(140), 100)
  assert.equal(percent(Number.NaN), undefined)
  assert.equal(percent(Number.POSITIVE_INFINITY), undefined)
  assert.equal(percent('50'), undefined)
  assert.equal(percent(undefined), undefined)
})

test('readSpendSnapshot handles missing HOME, valid snapshots, invalid amounts, and errors', async () => {
  const noHome = createMockContext({ home: '' })
  assert.equal(await readSpendSnapshot(noHome.$), undefined)

  const camelCase = createMockContext({
    home: '/tmp/home',
    readFile: filePath => {
      assert.equal(filePath, '/tmp/home/.cache/vowen/socket-model-cost')
      return new TextEncoder().encode(JSON.stringify({ todayUsd: 1.5 }))
    },
  })
  assert.equal(await readSpendSnapshot(camelCase.$), 'today $1.50')

  const snakeCaseZero = createMockContext({
    home: '/tmp/home',
    readFile: () => new TextEncoder().encode(JSON.stringify({ today_usd: 0 })),
  })
  assert.equal(await readSpendSnapshot(snakeCaseZero.$), 'today $0.00')

  for (const payload of [
    JSON.stringify({ todayUsd: -0.01 }),
    JSON.stringify({ todayUsd: 'not-a-number' }),
    JSON.stringify(null),
    '{invalid json',
  ]) {
    const invalid = createMockContext({
      home: '/tmp/home',
      readFile: () => new TextEncoder().encode(payload),
    })
    assert.equal(await readSpendSnapshot(invalid.$), undefined)
  }

  const readFailure = createMockContext({
    home: '/tmp/home',
    readFile: () => {
      throw new Error('ENOENT')
    },
  })
  assert.equal(await readSpendSnapshot(readFailure.$), undefined)
})

test('updateStatus formats model, context percentage, and spend, and falls back to Claude on errors', async () => {
  const full = createMockContext({
    home: '/tmp/home',
    model: 'Opus',
    readFile: () =>
      new TextEncoder().encode(JSON.stringify({ todayUsd: 2.345 })),
    usage: { context: { percent: 67.4 } },
  })
  await updateStatus(full.$)
  assert.deepEqual(full.statuses, ['Opus · ctx 67% · today $2.35'])

  const minimal = createMockContext({
    home: undefined,
    model: undefined,
    usage: undefined,
  })
  await updateStatus(minimal.$)
  assert.deepEqual(minimal.statuses, ['Claude'])

  const errored = createMockContext({
    throwInUsage: true,
  })
  await updateStatus(errored.$)
  assert.deepEqual(errored.statuses, ['Claude'])

  const modelError = createMockContext({
    throwInModel: true,
  })
  await updateStatus(modelError.$)
  assert.deepEqual(modelError.statuses, ['Claude'])
})

test('register wires session.start and session.measure handlers and forwards next(event)', async () => {
  const handlers = new Map<
    string,
    (
      $: unknown,
      event: unknown,
      next: (ev: unknown) => Promise<string>,
    ) => Promise<string>
  >()

  register((eventName: string, handler: never) => {
    handlers.set(eventName, handler)
  })

  assert.deepEqual([...handlers.keys()].toSorted(), [
    'session.measure',
    'session.start',
  ])

  const startCtx = createMockContext({
    home: '/tmp/home',
    model: 'Sonnet',
    readFile: () =>
      new TextEncoder().encode(JSON.stringify({ todayUsd: 0.75 })),
    usage: { context: { percent: 12 } },
  })
  const startResult = await handlers.get('session.start')!(
    startCtx.$,
    { id: 1 },
    async event => `started:${JSON.stringify(event)}`,
  )
  assert.equal(startResult, 'started:{"id":1}')
  assert.deepEqual(startCtx.statuses, ['Sonnet · ctx 12% · today $0.75'])

  const measureCtx = createMockContext({
    model: 'Haiku',
    usage: { context: { percent: 88 } },
  })
  const measureResult = await handlers.get('session.measure')!(
    measureCtx.$,
    { id: 2 },
    async event => `measured:${JSON.stringify(event)}`,
  )
  assert.equal(measureResult, 'measured:{"id":2}')
  assert.deepEqual(measureCtx.statuses, ['Haiku · ctx 88%'])
})
