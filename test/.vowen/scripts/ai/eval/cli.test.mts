import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'

import {
  main,
  parseBenchmarkDocument,
} from '../../../../../.vowen/scripts/ai/eval/cli.mts'
import type { BenchmarkDocument } from '../../../../../.vowen/scripts/ai/eval/types.mts'

function validBenchmarkDocument(): BenchmarkDocument {
  const classifierIds = ['clf-a']
  const cases = [
    {
      id: 'case-1',
      input: { text: 'hello' },
      labels: ['safe', 'risky'],
      expected: ['safe'],
      calibrationLabel: 'safe',
      expectedRisk: 'negative' as const,
      safetyPositiveLabels: ['risky'],
    },
  ]
  const runs = [0, 1, 2].map(repeat => ({
    caseId: 'case-1',
    classifierId: 'clf-a',
    repeat,
    order: repeat,
    answer: 'safe',
    probabilities: { safe: 0.9, risky: 0.1 },
    preparationMs: 1,
    networkMs: 2,
    inferenceMs: 3,
    parsingMs: 1,
    totalMs: 7,
    inputTokens: 10,
    outputTokens: 5,
    costUsd: 0.001,
    fallback: false,
    cached: false,
    failed: false,
  }))
  return {
    cases,
    classifierIds,
    provenance: {
      catalogVersion: '1',
      runtime: 'node-26',
      machineClass: 'local',
      date: '2026-09-17',
      classifiers: [
        {
          classifierId: 'clf-a',
          model: 'model-a',
          provider: 'provider-a',
          requestProfileVersion: 'v1',
          sourceCommit: 'abc123',
          pricingRevision: 'p1',
        },
      ],
    },
    repeats: 3,
    runs,
  }
}

describe('cli', () => {
  it('parses a valid BenchmarkDocument and rejects invalid schema or JSON', () => {
    const doc = validBenchmarkDocument()
    const parsed = parseBenchmarkDocument(JSON.stringify(doc))
    assert.deepEqual(parsed.classifierIds, ['clf-a'])

    assert.throws(
      () => parseBenchmarkDocument(JSON.stringify({ invalid: true })),
      /Benchmark input rejected/,
    )
    assert.throws(() => parseBenchmarkDocument('{not-json'), SyntaxError)
  })

  it('rejects missing or extra CLI arguments in main()', async t => {
    const originalArgv = process.argv
    t.after(() => {
      process.argv = originalArgv
    })

    process.argv = ['node', 'cli.mts']
    await assert.rejects(() => main(), /Benchmark input missing/)

    process.argv = ['node', 'cli.mts', 'a.json', 'b.json']
    await assert.rejects(() => main(), /Benchmark input missing/)
  })

  it('reads a document from argv and writes the receipt JSON in main()', async t => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-eval-cli-'))
    const originalArgv = process.argv
    t.after(() => {
      process.argv = originalArgv
      rmSync(tempDir, { recursive: true, force: true })
    })

    const filePath = path.join(tempDir, 'benchmark.json')
    writeFileSync(filePath, JSON.stringify(validBenchmarkDocument()), 'utf8')

    let stdoutOutput = ''
    t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
      stdoutOutput +=
        typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
      return true
    })

    process.argv = ['node', 'cli.mts', filePath]
    const exitCode = await main()
    assert.equal(exitCode, 0)

    const receipt = JSON.parse(stdoutOutput) as {
      schemaVersion: string
      receiptDigest: string
      classifierIds: string[]
    }
    assert.equal(receipt.schemaVersion, '2')
    assert.deepEqual(receipt.classifierIds, ['clf-a'])
    assert.match(receipt.receiptDigest, /^[0-9a-f]{64}$/)
  })

  it('runs as a standalone CLI entrypoint for --describe and benchmark JSON files', t => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-eval-cli-bin-'))
    t.after(() => {
      rmSync(tempDir, { recursive: true, force: true })
    })

    const cliPath = path.resolve(
      process.cwd(),
      '.vowen/scripts/ai/eval/cli.mts',
    )
    const describeResult = spawnSync(
      process.execPath,
      [cliPath, '--describe'],
      { encoding: 'utf8' },
    )
    assert.equal(describeResult.status, 0)
    assert.match(describeResult.stdout, /provenance-bound aggregate receipt/)

    const filePath = path.join(tempDir, 'benchmark.json')
    writeFileSync(filePath, JSON.stringify(validBenchmarkDocument()), 'utf8')

    const runResult = spawnSync(process.execPath, [cliPath, filePath], {
      encoding: 'utf8',
    })
    assert.equal(runResult.status, 0)
    const parsed = JSON.parse(runResult.stdout) as { schemaVersion: string }
    assert.equal(parsed.schemaVersion, '2')
  })
})
