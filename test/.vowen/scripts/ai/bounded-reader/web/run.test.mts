import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import { writeReaderDigest } from '../../../../../../.vowen/scripts/ai/bounded-reader/cache.mts'
import { READER_MAX_DIGEST_BYTES } from '../../../../../../.vowen/scripts/ai/bounded-reader/types.mts'
import { runReaderWeb } from '../../../../../../.vowen/scripts/ai/bounded-reader/web/run.mts'
import {
  clearPath,
  setPath,
} from '../../../../../../.vowen/scripts/paths/runtime.mts'
import type { WebResponse } from '../../../../../../.vowen/scripts/ai/bounded-reader/web/http.mts'
import type {
  ReaderWorkerInput,
  ReaderWorkerResult,
} from '../../../../../../.vowen/scripts/ai/bounded-reader/worker.mts'
import type { UsageEntry } from '../../../../../../.vowen/scripts/ai/balancer/usage-ledger.mts'

const MODEL_INPUT = {
  provider: 'fireworks-ai' as const,
  model: 'fireworks-ai/accounts/fireworks/models/deepseek-v3p1',
}
const WIRE_MODEL = 'accounts/fireworks/models/deepseek-v3p1'

function makeFetch(headers: Record<string, string> = {}) {
  return async (url: string): Promise<WebResponse> => {
    if (url.endsWith('/robots.txt')) {
      return {
        url,
        status: 404,
        headers: {},
        body: '',
        retrievedAt: '2026-11-28T00:00:00.000Z',
      }
    }
    return {
      url,
      status: 200,
      headers: {
        'content-type': 'text/markdown; charset=utf-8',
        ...headers,
      },
      body: '# Heading\nLine two.',
      retrievedAt: '2026-11-28T00:00:00.000Z',
    }
  }
}

function setupTempCache(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-web-run-'))
  setPath('socket-tool-cache-dir', dir)
  t.after(() => {
    clearPath('socket-tool-cache-dir')
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

test('runReaderWeb handles inspect cache-miss, worker execution, usage recording, and subsequent cache hit', async t => {
  setupTempCache(t)
  const ledgerDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-web-ledger-'))
  const prevLedgerDir = process.env['AI_BALANCER_LEDGER_DIR']
  process.env['AI_BALANCER_LEDGER_DIR'] = ledgerDir
  t.after(() => {
    if (prevLedgerDir === undefined) {
      delete process.env['AI_BALANCER_LEDGER_DIR']
    } else {
      process.env['AI_BALANCER_LEDGER_DIR'] = prevLedgerDir
    }
    rmSync(ledgerDir, { recursive: true, force: true })
  })

  const fetch = makeFetch()

  // Inspect on cache miss does not invoke worker
  const miss = await runReaderWeb(
    {
      ...MODEL_INPUT,
      urls: ['https://example.com/doc'],
      question: 'What is in heading?',
      inspect: true,
    },
    {
      fetch,
      worker: async () => {
        throw new Error('worker should not be called in inspect cache-miss')
      },
    },
  )
  assert.equal(miss.status, 'cache-miss')
  assert.equal(miss.sourceKind, 'web')
  assert.equal(miss.cached, false)
  assert.equal(miss.digest, undefined)
  assert.equal(miss.cacheable, true)

  // Full run executes worker, records usage via default recordUsage into temp ledger, and caches digest
  let workerCalls = 0
  const ready = await runReaderWeb(
    {
      ...MODEL_INPUT,
      urls: ['https://example.com/doc'],
      question: 'What is in heading?',
    },
    {
      fetch,
      worker: async (workerInput, workerOpts): Promise<ReaderWorkerResult> => {
        workerCalls += 1
        await workerOpts?.beforeSend?.()
        return {
          model: workerInput.model,
          digest: {
            summary: 'Heading summary.',
            citations: [
              { path: 'https://example.com/doc', startLine: 1, endLine: 2 },
            ],
            limitations: [],
          },
          usage: {
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            inputTokens: 10,
            outputTokens: 5,
          },
        }
      },
    },
  )
  assert.equal(workerCalls, 1)
  assert.equal(ready.status, 'ready')
  assert.equal(ready.cached, false)
  assert.equal(ready.digest?.summary, 'Heading summary.')
  assert.equal(ready.usage?.inputTokens, 10)
  assert.ok(readdirSync(ledgerDir).length > 0)

  // Subsequent inspect hits cache
  const hit = await runReaderWeb(
    {
      ...MODEL_INPUT,
      urls: ['https://example.com/doc'],
      question: 'What is in heading?',
      inspect: true,
    },
    { fetch },
  )
  assert.equal(hit.status, 'ready')
  assert.equal(hit.cached, true)
  assert.equal(hit.digest?.summary, 'Heading summary.')
})

test('runReaderWeb skips cache read/write when uncacheable and skips record when usage is absent', async t => {
  setupTempCache(t)
  const recorded: UsageEntry[] = []
  let workerCalls = 0

  const result = await runReaderWeb(
    {
      ...MODEL_INPUT,
      urls: ['https://example.com/private-doc'],
      question: 'What is private?',
    },
    {
      fetch: makeFetch({ 'cache-control': 'private' }),
      record: entry => recorded.push(entry),
      worker: async (workerInput): Promise<ReaderWorkerResult> => {
        workerCalls += 1
        return {
          model: workerInput.model,
          digest: {
            summary: 'Private summary.',
            citations: [],
            limitations: [],
          },
          usage: undefined,
        }
      },
    },
  )
  assert.equal(workerCalls, 1)
  assert.equal(result.cacheable, false)
  assert.equal(result.cached, false)
  assert.equal(result.status, 'ready')
  assert.equal(recorded.length, 0)
})

test('runReaderWeb ignores cached digest that fails source line validation and invokes custom record callback', async t => {
  setupTempCache(t)
  const docUrl = 'https://example.com/doc'
  const body = '# Heading\nLine two.'
  const sha256 = crypto.createHash('sha256').update(body).digest('hex')

  // Seed cache with a structurally valid digest whose citation exceeds the 2-line document
  const seeded = await writeReaderDigest(
    {
      repository: 'web:anonymous:markdown-v1',
      question: 'Check lines?',
      provider: MODEL_INPUT.provider,
      model: WIRE_MODEL,
      sources: [{ path: docUrl, sha256 }],
      maxDigestBytes: READER_MAX_DIGEST_BYTES,
    },
    {
      summary: 'Stale invalid citation',
      citations: [{ path: docUrl, startLine: 1, endLine: 99 }],
      limitations: [],
    },
  )
  assert.equal(seeded, true)

  const recorded: UsageEntry[] = []
  const result = await runReaderWeb(
    {
      ...MODEL_INPUT,
      urls: [docUrl],
      question: 'Check lines?',
    },
    {
      fetch: makeFetch(),
      record: entry => recorded.push(entry),
      worker: async (workerInput: ReaderWorkerInput) => ({
        model: workerInput.model,
        digest: {
          summary: 'Fresh summary.',
          citations: [{ path: docUrl, startLine: 1, endLine: 2 }],
          limitations: [],
        },
        usage: {
          cacheReadTokens: 1,
          cacheWriteTokens: 2,
          inputTokens: 20,
          outputTokens: 8,
        },
      }),
    },
  )
  assert.equal(result.cached, false)
  assert.equal(result.digest?.summary, 'Fresh summary.')
  assert.equal(recorded.length, 1)
  assert.equal(recorded[0]?.wireModel, WIRE_MODEL)
})

test('runReaderWeb rejects stale snapshots in beforeSend and mismatched worker models', async t => {
  setupTempCache(t)
  const fetch = makeFetch()

  // Model mismatch
  await assert.rejects(
    () =>
      runReaderWeb(
        {
          ...MODEL_INPUT,
          urls: ['https://example.com/doc'],
          question: 'Mismatch?',
        },
        {
          fetch,
          worker: async () => ({
            model: 'wrong-model',
            digest: { summary: 'x', citations: [], limitations: [] },
            usage: undefined,
          }),
        },
      ),
    err =>
      err instanceof Error &&
      'code' in err &&
      (err as Error & { code: string }).code === 'READER_MODEL_MISMATCH',
  )

  // Stale snapshot in beforeSend (> 60_000ms elapsed)
  let tick = 0
  t.mock.method(performance, 'now', () => {
    tick += 1
    return tick === 1 ? 1000 : 70_000
  })

  await assert.rejects(
    () =>
      runReaderWeb(
        {
          ...MODEL_INPUT,
          urls: ['https://example.com/doc'],
          question: 'Stale?',
        },
        {
          fetch,
          worker: async (_workerInput, workerOpts) => {
            await workerOpts?.beforeSend?.()
            return {
              model: WIRE_MODEL,
              digest: { summary: 'x', citations: [], limitations: [] },
              usage: undefined,
            }
          },
        },
      ),
    err =>
      err instanceof Error &&
      'code' in err &&
      (err as Error & { code: string }).code === 'READER_WEB_STALE',
  )
})
