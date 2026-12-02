import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'

import {
  credentialOwnerFor,
  LEDGER_DIR_ENV,
  ledgerDir,
  ledgerFile,
  promptTokensOf,
  readLedgerEntries,
  recordUsage,
  totalsByRung,
  usageFromResponse,
  type LedgerTotals,
  type UsageEntry,
} from '../../../../../.vowen/scripts/ai/balancer/usage-ledger.mts'
import { PROVIDER_ANTHROPIC } from '../../../../../.vowen/scripts/spend/offload.mts'

describe('usage-ledger', () => {
  it('resolves ledgerDir from env override or default home path', () => {
    const fakeHome = '/tmp/fake-home'
    assert.equal(
      ledgerDir(fakeHome, {}),
      path.join(fakeHome, '.cache', 'socket-vowen', 'ai-balancer'),
    )
    assert.equal(
      ledgerDir(fakeHome, { [LEDGER_DIR_ENV]: '   ' }),
      path.join(fakeHome, '.cache', 'socket-vowen', 'ai-balancer'),
    )
    assert.equal(
      ledgerDir(fakeHome, { [LEDGER_DIR_ENV]: '  /tmp/custom-ledger  ' }),
      '/tmp/custom-ledger',
    )

    // Default parameters use os.homedir() and process.env
    const defaultDir = ledgerDir()
    assert.equal(typeof defaultDir, 'string')
    assert.ok(defaultDir.length > 0)
  })

  it('computes monthly UTC ledgerFile paths', () => {
    const jan = new Date('2026-01-01T00:00:00.000Z')
    const dec = new Date('2026-12-31T23:59:59.999Z')
    assert.equal(
      ledgerFile(jan, '/tmp/home', {}),
      path.join(
        '/tmp/home',
        '.cache',
        'socket-vowen',
        'ai-balancer',
        'usage-2026-01.jsonl',
      ),
    )
    assert.equal(
      ledgerFile(dec, '/tmp/home', { [LEDGER_DIR_ENV]: '/tmp/ledger' }),
      path.join('/tmp/ledger', 'usage-2026-12.jsonl'),
    )
    assert.ok(ledgerFile(jan).endsWith('usage-2026-01.jsonl'))
  })

  it('determines credentialOwnerFor based on provider', () => {
    assert.equal(credentialOwnerFor(PROVIDER_ANTHROPIC), 'client')
    assert.equal(credentialOwnerFor('fireworks-ai'), 'vowen')
    assert.equal(credentialOwnerFor('odai'), 'vowen')
  })

  it('extracts usageFromResponse for Anthropic, OpenAI, missing, and malformed inputs', () => {
    assert.equal(usageFromResponse(undefined), undefined)
    assert.equal(usageFromResponse({}), undefined)

    assert.deepEqual(
      usageFromResponse({
        usage: {
          cache_read_input_tokens: 10,
          cache_creation_input_tokens: 20,
          input_tokens: 100,
          output_tokens: 50,
        },
      }),
      {
        cacheReadTokens: 10,
        cacheWriteTokens: 20,
        inputTokens: 100,
        outputTokens: 50,
      },
    )

    assert.deepEqual(
      usageFromResponse({
        usage: {
          prompt_tokens: 42,
          completion_tokens: 17,
        },
      }),
      {
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        inputTokens: 42,
        outputTokens: 17,
      },
    )

    assert.deepEqual(
      usageFromResponse({
        usage: {
          cache_read_input_tokens: Number.NaN,
          cache_creation_input_tokens: Number.POSITIVE_INFINITY,
          input_tokens: '100',
          prompt_tokens: 0,
          output_tokens: null,
          completion_tokens: undefined,
        },
      }),
      {
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        inputTokens: 0,
        outputTokens: 0,
      },
    )
  })

  it('records and reads ledger entries across temp directories, filtering malformed lines and old dates', t => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-usage-ledger-'))
    t.after(() => rmSync(tmp, { recursive: true, force: true }))

    const envDir = path.join(tmp, 'env-ledger')
    const entry1: UsageEntry = {
      at: '2026-02-01T10:00:00.000Z',
      attribution: 'dispatched-v1',
      cacheReadTokens: 5,
      cacheWriteTokens: 2,
      credential: 'vowen',
      inputTokens: 100,
      outputTokens: 25,
      provider: 'fireworks-ai',
      wireModel: 'deepseek-v3',
    }
    const entry2: UsageEntry = {
      at: '2026-02-15T12:00:00.000Z',
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      credential: 'client',
      inputTokens: 50,
      outputTokens: 10,
      provider: PROVIDER_ANTHROPIC,
      wireModel: 'claude-sonnet-4',
    }

    assert.equal(
      recordUsage(entry1, { env: { [LEDGER_DIR_ENV]: envDir } }),
      true,
    )
    assert.equal(
      recordUsage(entry2, { env: { [LEDGER_DIR_ENV]: envDir } }),
      true,
    )

    const written = readFileSync(
      path.join(envDir, 'usage-2026-02.jsonl'),
      'utf8',
    )
    assert.equal(written.trim().split('\n').length, 2)

    // Add unrelated files, unreadable directory matching usage-*.jsonl, and noisy lines
    writeFileSync(path.join(envDir, 'notes.txt'), 'ignored', 'utf8')
    writeFileSync(
      path.join(envDir, 'other-2026-02.jsonl'),
      '{"ignored":true}\n',
      'utf8',
    )
    mkdirSync(path.join(envDir, 'usage-2026-03.jsonl'))
    writeFileSync(
      path.join(envDir, 'usage-2026-04.jsonl'),
      [
        '',
        'not-json',
        'null',
        '123',
        '[1,2]',
        JSON.stringify({
          at: 'not-a-date',
          cacheReadTokens: 1,
          cacheWriteTokens: 1,
          credential: 'vowen',
          inputTokens: 2,
          outputTokens: 3,
          provider: 'odai',
          wireModel: 'local',
        }),
        JSON.stringify({
          at: 999,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          credential: 'vowen',
          inputTokens: 1,
          outputTokens: 1,
          provider: 'odai',
          wireModel: 'local',
        }),
      ].join('\r\n'),
      'utf8',
    )

    const allEntries = readLedgerEntries({ env: { [LEDGER_DIR_ENV]: envDir } })
    assert.equal(allEntries.length, 4)

    const sinceEntries = readLedgerEntries({
      env: { [LEDGER_DIR_ENV]: envDir },
      since: new Date('2026-02-10T00:00:00.000Z'),
    })
    assert.equal(sinceEntries.length, 3)
    assert.equal(sinceEntries[0]?.at, '2026-02-15T12:00:00.000Z')
  })

  it('uses homeDir fallback when env is omitted and handles read/write failures safely', t => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-usage-home-'))
    t.after(() => rmSync(tmp, { recursive: true, force: true }))

    const prevEnv = process.env[LEDGER_DIR_ENV]
    delete process.env[LEDGER_DIR_ENV]
    t.after(() => {
      if (prevEnv === undefined) {
        delete process.env[LEDGER_DIR_ENV]
      } else {
        process.env[LEDGER_DIR_ENV] = prevEnv
      }
    })

    // Missing directory returns empty array
    assert.deepEqual(readLedgerEntries({ homeDir: tmp }), [])

    const entry: UsageEntry = {
      at: '2026-05-10T08:00:00.000Z',
      cacheReadTokens: 3,
      cacheWriteTokens: 4,
      credential: 'vowen',
      inputTokens: 20,
      outputTokens: 10,
      provider: 'synthetic',
      wireModel: 'model-x',
    }
    assert.equal(recordUsage(entry, { homeDir: tmp }), true)
    assert.equal(readLedgerEntries({ homeDir: tmp }).length, 1)

    // Point LEDGER_DIR_ENV at an existing regular file so mkdirSync/appendFileSync throws
    const blockerFile = path.join(tmp, 'not-a-dir')
    writeFileSync(blockerFile, 'block', 'utf8')
    assert.equal(
      recordUsage(entry, { env: { [LEDGER_DIR_ENV]: blockerFile } }),
      false,
    )
  })

  it('aggregates totalsByRung and computes promptTokensOf', () => {
    assert.equal(totalsByRung([]).size, 0)

    const entries: UsageEntry[] = [
      {
        at: '2026-02-01T00:00:00Z',
        cacheReadTokens: 10,
        cacheWriteTokens: 5,
        credential: 'vowen',
        inputTokens: 100,
        outputTokens: 20,
        provider: 'fireworks-ai',
        wireModel: 'glm-5',
      },
      {
        at: '2026-02-01T00:01:00Z',
        cacheReadTokens: 20,
        cacheWriteTokens: 15,
        credential: 'vowen',
        inputTokens: 200,
        outputTokens: 30,
        provider: 'fireworks-ai',
        wireModel: 'glm-5',
      },
      {
        at: '2026-02-01T00:02:00Z',
        cacheReadTokens: 1,
        cacheWriteTokens: 2,
        credential: 'client',
        inputTokens: 3,
        outputTokens: 4,
        provider: 'fireworks-ai',
        wireModel: 'glm-5',
      },
    ]

    const totals = totalsByRung(entries)
    assert.equal(totals.size, 2)

    const vowenTotals = totals.get('fireworks-ai glm-5 vowen')
    assert.deepEqual(vowenTotals, {
      cacheReadTokens: 30,
      cacheWriteTokens: 20,
      credential: 'vowen',
      inputTokens: 300,
      outputTokens: 50,
      provider: 'fireworks-ai',
      requests: 2,
      wireModel: 'glm-5',
    } satisfies LedgerTotals)
    assert.equal(promptTokensOf(vowenTotals!), 350)

    const clientTotals = totals.get('fireworks-ai glm-5 client')
    assert.equal(clientTotals?.requests, 1)
    assert.equal(promptTokensOf(clientTotals!), 6)
  })
})
