import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  filterOpenCodeV1Catalog,
  MAX_OPENCODE_CATALOG_BYTES,
  readOpenCodeV1Catalog,
} from '../../../../../../../.vowen/scripts/ai/balancer/opencode/catalog/v1.mts'

test('filterOpenCodeV1Catalog rejects oversized, malformed, and non-record inputs', () => {
  const oversized = 'a'.repeat(MAX_OPENCODE_CATALOG_BYTES + 1)
  assert.throws(
    () => filterOpenCodeV1Catalog(oversized),
    /OpenCode catalog rejected\. Where: catalog input\./,
  )

  assert.throws(
    () => filterOpenCodeV1Catalog('{invalid-json'),
    /OpenCode catalog rejected\. Where: catalog input\./,
  )

  for (const nonRecord of ['null', '[]', '"text"', '42']) {
    assert.throws(
      () => filterOpenCodeV1Catalog(nonRecord),
      /OpenCode catalog rejected\. Where: catalog input\./,
    )
  }

  for (const badProvider of [
    JSON.stringify({ anthropic: null }),
    JSON.stringify({ anthropic: [] }),
    JSON.stringify({ anthropic: {} }),
    JSON.stringify({ anthropic: { models: [] } }),
    JSON.stringify({ anthropic: { models: null } }),
  ]) {
    assert.throws(
      () => filterOpenCodeV1Catalog(badProvider),
      /OpenCode catalog rejected\. Where: provider metadata\./,
    )
  }

  for (const badModel of [
    JSON.stringify({ anthropic: { models: { sonnet: null } } }),
    JSON.stringify({ anthropic: { models: { sonnet: [] } } }),
  ]) {
    assert.throws(
      () => filterOpenCodeV1Catalog(badModel),
      /OpenCode catalog rejected\. Where: model metadata\./,
    )
  }
})

test('filterOpenCodeV1Catalog removes models for blocked providers and model fields', () => {
  const catalog = {
    'blocked-by-key-kimi': {
      models: {
        clean: { name: 'Clean Model' },
      },
    },
    'blocked-by-id': {
      id: 'moonshot',
      models: {
        clean: { name: 'Clean Model' },
      },
    },
    'blocked-by-name': {
      name: 'Kimi Coding',
      models: {
        clean: { name: 'Clean Model' },
      },
    },
    'blocked-by-api': {
      api: 'https://api.moonshot.cn/v1',
      models: {
        clean: { name: 'Clean Model' },
      },
    },
    clean: {
      api: 'https://api.anthropic.com/v1',
      id: 'clean',
      name: 'Clean Provider',
      models: {
        allowed: {
          api: 'https://api.anthropic.com/v1',
          family: 'claude',
          id: 'claude-sonnet-5',
          modelID: 'sonnet',
          name: 'Claude Sonnet',
          provider: { api: 'https://api.anthropic.com/v1' },
        },
        'allowed-non-record-upstream': {
          name: 'Allowed No Upstream',
          provider: 'ignored-string',
        },
        'kimi-by-key': { name: 'Clean' },
        'm-id': { id: 'moonshot-v1' },
        'm-model-id': { modelID: 'moonshotai/k1' },
        'm-name': { name: 'Kimi for Coding' },
        'm-family': { family: 'kimicode' },
        'm-api': { api: 'https://api.kimi.com/v1' },
        'm-upstream-api': {
          name: 'Clean',
          provider: { api: 'https://api.moonshot.ai/v1' },
        },
      },
    },
  }

  const filtered = JSON.parse(
    filterOpenCodeV1Catalog(JSON.stringify(catalog)),
  ) as Record<string, { models: Record<string, unknown> }>

  assert.deepEqual(filtered['blocked-by-key-kimi']?.models, {})
  assert.deepEqual(filtered['blocked-by-id']?.models, {})
  assert.deepEqual(filtered['blocked-by-name']?.models, {})
  assert.deepEqual(filtered['blocked-by-api']?.models, {})
  assert.deepEqual(Object.keys(filtered['clean']?.models ?? {}).toSorted(), [
    'allowed',
    'allowed-non-record-upstream',
  ])
})

test('readOpenCodeV1Catalog reads and filters a real file and rejects non-files', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-v1-catalog-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const filePath = path.join(dir, 'models.json')
  writeFileSync(
    filePath,
    JSON.stringify({
      fw: {
        models: {
          allowed: { name: 'DeepSeek' },
          'kimi-k2': { name: 'Kimi' },
        },
      },
    }),
  )

  const result = JSON.parse(await readOpenCodeV1Catalog(filePath)) as Record<
    string,
    { models: Record<string, unknown> }
  >
  assert.deepEqual(Object.keys(result['fw']?.models ?? {}), ['allowed'])

  await assert.rejects(
    () => readOpenCodeV1Catalog(dir),
    /OpenCode catalog rejected\./,
  )
})

test('readOpenCodeV1Catalog handles chunked reads, size limits, and concurrent modifications', async t => {
  const createHandle = (options: {
    chunks?: Buffer[]
    stats: Array<{
      ctimeMs: number
      isFile: () => boolean
      mtimeMs: number
      size: number
    }>
  }) => {
    let statCalls = 0
    let chunkIndex = 0
    let closed = false
    const chunks = options.chunks ?? []
    return {
      get closed() {
        return closed
      },
      handle: {
        async close() {
          closed = true
        },
        async read(buffer: Buffer, offset: number, length: number) {
          const next = chunks[chunkIndex]
          chunkIndex += 1
          if (!next) {
            return { bytesRead: 0 }
          }
          const count = Math.min(next.length, length)
          next.copy(buffer, offset, 0, count)
          return { bytesRead: count }
        },
        async stat() {
          const current =
            options.stats[Math.min(statCalls, options.stats.length - 1)]!
          statCalls += 1
          return current
        },
      },
    }
  }

  // 1. Multi-chunk read succeeds and closes descriptor.
  const payload = Buffer.from(
    JSON.stringify({
      openai: {
        models: { 'gpt-6': { name: 'GPT-6' }, kimi: { name: 'Kimi' } },
      },
    }),
    'utf8',
  )
  const splitAt = Math.floor(payload.length / 2)
  const chunked = createHandle({
    chunks: [payload.subarray(0, splitAt), payload.subarray(splitAt)],
    stats: [
      { ctimeMs: 10, isFile: () => true, mtimeMs: 20, size: payload.length },
      { ctimeMs: 10, isFile: () => true, mtimeMs: 20, size: payload.length },
    ],
  })
  const openMock = t.mock.method(
    fs,
    'open',
    async () => chunked.handle as never,
  )
  const filtered = JSON.parse(
    await readOpenCodeV1Catalog('/fake/models.json'),
  ) as Record<string, { models: Record<string, unknown> }>
  assert.deepEqual(Object.keys(filtered['openai']?.models ?? {}), ['gpt-6'])
  assert.equal(chunked.closed, true)
  openMock.mock.restore()

  // 2. Oversized file rejected before reading.
  const oversized = createHandle({
    stats: [
      {
        ctimeMs: 1,
        isFile: () => true,
        mtimeMs: 1,
        size: MAX_OPENCODE_CATALOG_BYTES + 1,
      },
    ],
  })
  const oversizedMock = t.mock.method(
    fs,
    'open',
    async () => oversized.handle as never,
  )
  await assert.rejects(
    () => readOpenCodeV1Catalog('/fake/big.json'),
    /OpenCode catalog rejected\. Where: \/fake\/big\.json\./,
  )
  assert.equal(oversized.closed, true)
  oversizedMock.mock.restore()

  // 3. Short read (offset !== before.size) and stat drift cases.
  const driftCases = [
    {
      chunks: [Buffer.from('abc')],
      stats: [
        { ctimeMs: 1, isFile: () => true, mtimeMs: 1, size: 10 },
        { ctimeMs: 1, isFile: () => true, mtimeMs: 1, size: 10 },
      ],
    },
    {
      chunks: [Buffer.from('abc')],
      stats: [
        { ctimeMs: 1, isFile: () => true, mtimeMs: 1, size: 3 },
        { ctimeMs: 1, isFile: () => true, mtimeMs: 1, size: 4 },
      ],
    },
    {
      chunks: [Buffer.from('abc')],
      stats: [
        { ctimeMs: 1, isFile: () => true, mtimeMs: 1, size: 3 },
        { ctimeMs: 1, isFile: () => true, mtimeMs: 2, size: 3 },
      ],
    },
    {
      chunks: [Buffer.from('abc')],
      stats: [
        { ctimeMs: 1, isFile: () => true, mtimeMs: 1, size: 3 },
        { ctimeMs: 2, isFile: () => true, mtimeMs: 1, size: 3 },
      ],
    },
  ]

  for (const spec of driftCases) {
    const mockState = createHandle(spec)
    const driftMock = t.mock.method(
      fs,
      'open',
      async () => mockState.handle as never,
    )
    await assert.rejects(
      () => readOpenCodeV1Catalog('/fake/drift.json'),
      /OpenCode catalog rejected\. Where: \/fake\/drift\.json\./,
    )
    assert.equal(mockState.closed, true)
    driftMock.mock.restore()
  }
})
