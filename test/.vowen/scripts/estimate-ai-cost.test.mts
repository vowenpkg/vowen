import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import process from 'node:process'
import test, { mock } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  EFFORT_OUTPUT_MULTIPLIER,
  WORKLOAD_PROFILES,
  anthropicDefaultModelId,
  daysOld,
  estimateCost,
  findModelPricing,
  findServiceModelPricing,
  flag,
  loadPricing,
  main,
  modelDisplayName,
} from '../../../.vowen/scripts/estimate-ai-cost.mts'
import type { PricingData } from '../../../.vowen/scripts/estimate-ai-cost.mts'
import { getDefaultLogger } from '../../../.vowen/scripts/logger/default.mts'

const scriptPath = fileURLToPath(
  new URL('../../../.vowen/scripts/estimate-ai-cost.mts', import.meta.url),
)

test('loadPricing and anthropicDefaultModelId read baked pricing data', () => {
  const pricing = loadPricing()
  assert.equal(pricing.currency, 'USD')
  assert.equal(anthropicDefaultModelId(), 'claude-opus-5')
  assert.equal(anthropicDefaultModelId(pricing), 'claude-opus-5')
  assert.equal(
    anthropicDefaultModelId({
      schemaVersion: 2,
      currency: 'USD',
      unit: 'per-Mtok',
      services: {},
    }),
    undefined,
  )
})

test('modelDisplayName and daysOld format names and snapshot age', () => {
  assert.equal(modelDisplayName('claude-opus-5'), 'Opus 5')
  assert.equal(modelDisplayName('claude-haiku-4-5'), 'Haiku 4.5')
  assert.equal(modelDisplayName('gpt-6-luna'), 'gpt-6-luna')
  assert.equal(daysOld('2026-08-10', new Date('2026-08-15T18:00:00Z')), 5)
})

test('findServiceModelPricing and findModelPricing resolve direct, prefixed, and aliased models', () => {
  const pricing = loadPricing()

  const direct = findServiceModelPricing(
    pricing,
    'anthropic',
    'claude-haiku-4-5',
  )
  assert.equal(direct?.service, 'anthropic')
  assert.equal(direct?.model.inputPerMtok, 1)

  const prefixed = findServiceModelPricing(
    pricing,
    'anthropic',
    'anthropic/claude-haiku-4-5',
  )
  assert.equal(prefixed?.service, 'anthropic')
  assert.equal(prefixed?.model.outputPerMtok, 5)

  const aliased = findServiceModelPricing(pricing, 'anthropic', 'haiku')
  assert.equal(aliased?.model.inputPerMtok, 1)

  assert.equal(
    findServiceModelPricing(pricing, 'unknown-svc', 'claude-haiku-4-5'),
    undefined,
  )
  assert.equal(
    findServiceModelPricing(pricing, 'anthropic', 'nonexistent-model'),
    undefined,
  )

  const crossService = findModelPricing(pricing, 'gpt-6-luna')
  assert.equal(crossService?.service, 'openai')

  const prefixedGlobal = findModelPricing(pricing, 'openai/gpt-6-luna')
  assert.equal(prefixedGlobal?.service, 'openai')

  assert.equal(findModelPricing(pricing, 'unknown/model'), undefined)
  assert.equal(findModelPricing(pricing, 'no-such-model'), undefined)

  const customPricing: PricingData = {
    schemaVersion: 2,
    currency: 'USD',
    unit: 'per-Mtok',
    services: {
      svc: {
        displayName: 'Svc',
        kind: 'custom',
        pricingSource: 'https://example.invalid',
        snapshot: '2026-01-01',
        models: {},
        aliases: { broken: 'missing-target' },
      },
    },
  }
  assert.equal(
    findServiceModelPricing(customPricing, 'svc', 'broken'),
    undefined,
  )
  assert.equal(
    findModelPricing(
      {
        schemaVersion: 2,
        currency: 'USD',
        unit: 'per-Mtok',
        services: undefined as unknown as PricingData['services'],
      },
      'x/y',
    ),
    undefined,
  )
})

test('estimateCost computes standard, cached, batch, fast, and fallback pricing', () => {
  const pricing = loadPricing()

  const std = estimateCost(pricing, {
    model: 'claude-haiku-4-5',
    inputTokens: 1_000_000,
    outputTokens: 500_000,
  })
  assert.equal(std.service, 'anthropic')
  assert.equal(std.serviceTier, 'standard')
  assert.equal(std.inputUsd, 1)
  assert.equal(std.outputUsd, 2.5)
  assert.equal(std.usd, 3.5)

  const cachedBatch = estimateCost(pricing, {
    model: 'claude-haiku-4-5',
    service: 'anthropic',
    inputTokens: 1_000_000,
    outputTokens: 1_000_000,
    cacheReadTokens: 600_000,
    batch: true,
  })
  // full: 400k * $1/1M = 0.4; cache: 600k * $0.1/1M = 0.06; batch 0.5x => 0.23
  assert.ok(Math.abs(cachedBatch.inputUsd - 0.23) < 1e-12)
  assert.ok(Math.abs(cachedBatch.outputUsd - 2.5) < 1e-12)

  const clampedCache = estimateCost(pricing, {
    model: 'gpt-6-luna',
    inputTokens: 100_000,
    outputTokens: 0,
    cacheReadTokens: 200_000,
    fastMode: true,
    batch: true,
  })
  assert.equal(clampedCache.serviceTier, 'fast')
  // fullInput=0, cache=200k * 0.01/1M * batch(1) * fast(2) = 0.004
  assert.ok(Math.abs(clampedCache.inputUsd - 0.004) < 1e-12)

  const minimalPricing: PricingData = {
    schemaVersion: 2,
    currency: 'USD',
    unit: 'per-Mtok',
    services: {
      bare: {
        displayName: 'Bare',
        kind: 'custom',
        pricingSource: 'https://example.invalid',
        snapshot: '2026-01-01',
        models: {
          'input-only': { inputPerMtok: 2 },
          'output-only': { outputPerMtok: 4 },
          'plan-explicit': { billing: 'pro' },
          'plan-implicit': {},
        },
      },
    },
  }

  const inputOnly = estimateCost(minimalPricing, {
    model: 'input-only',
    inputTokens: 500_000,
    outputTokens: 100_000,
    cacheReadTokens: 100_000,
  })
  assert.equal(inputOnly.inputUsd, 1)
  assert.equal(inputOnly.outputUsd, 0)

  const outputOnly = estimateCost(minimalPricing, {
    model: 'output-only',
    inputTokens: 100_000,
    outputTokens: 500_000,
  })
  assert.equal(outputOnly.inputUsd, 0)
  assert.equal(outputOnly.outputUsd, 2)

  assert.throws(
    () =>
      estimateCost(pricing, {
        model: 'no-such-model',
        inputTokens: 10,
        outputTokens: 10,
      }),
    Error,
  )
  assert.throws(
    () =>
      estimateCost(minimalPricing, {
        model: 'plan-explicit',
        inputTokens: 10,
        outputTokens: 10,
      }),
    Error,
  )
  assert.throws(
    () =>
      estimateCost(minimalPricing, {
        model: 'plan-implicit',
        inputTokens: 10,
        outputTokens: 10,
      }),
    Error,
  )
  assert.throws(
    () =>
      estimateCost(pricing, {
        model: 'claude-haiku-4-5',
        inputTokens: 10,
        outputTokens: 10,
        fastMode: true,
      }),
    Error,
  )
})

test('flag reads CLI flag values', () => {
  assert.equal(flag(['--model', 'opus', '--json'], '--model'), 'opus')
  assert.equal(flag(['--json'], '--model'), undefined)
})

test('main handles default args, workloads, effort, json output, and unknown workload', async t => {
  const savedArgv = process.argv
  const savedExitCode = process.exitCode
  t.after(() => {
    process.argv = savedArgv
    process.exitCode = savedExitCode
  })

  const logger = getDefaultLogger()
  const infoCalls: string[] = []
  const failCalls: string[] = []
  const stdoutChunks: string[] = []

  const infoMock = mock.method(logger, 'info', (msg: string) => {
    infoCalls.push(msg)
    return logger
  })
  const failMock = mock.method(logger, 'fail', (msg: string) => {
    failCalls.push(msg)
    return logger
  })
  const stdoutMock = mock.method(
    process.stdout,
    'write',
    (chunk: string | Uint8Array) => {
      stdoutChunks.push(String(chunk))
      return true
    },
  )
  t.after(() => {
    infoMock.mock.restore()
    failMock.mock.restore()
    stdoutMock.mock.restore()
  })

  // 1. Default args (no flags)
  process.argv = ['node', 'estimate-ai-cost.mts']
  process.exitCode = undefined
  await main()
  assert.equal(infoCalls.length, 4)
  assert.match(infoCalls[0]!, /claude-haiku-4-5/u)

  // 2. Workload + effort + human output
  infoCalls.length = 0
  process.argv = [
    'node',
    'estimate-ai-cost.mts',
    '--workload',
    'weekly-update',
    '--effort',
    'high',
  ]
  await main()
  assert.equal(infoCalls.length, 5)
  assert.match(infoCalls[4]!, /WORKLOAD_PROFILES/u)
  const expectedOut = Math.round(
    WORKLOAD_PROFILES['weekly-update']!.output * EFFORT_OUTPUT_MULTIPLIER.high!,
  )
  assert.match(infoCalls[1]!, new RegExp(expectedOut.toLocaleString(), 'u'))

  // 3. Workload with unknown effort falls back to 1x and JSON output
  stdoutChunks.length = 0
  process.argv = [
    'node',
    'estimate-ai-cost.mts',
    '--model',
    'gpt-6-luna',
    '--workload',
    'fix-test-failures',
    '--effort',
    'custom-unknown',
    '--fast',
    '--batch',
    '--json',
  ]
  await main()
  const parsed = JSON.parse(stdoutChunks.join('')) as {
    model: string
    serviceTier: string
    outputTokens: number
    pricingAgeDays: number
  }
  assert.equal(parsed.model, 'gpt-6-luna')
  assert.equal(parsed.serviceTier, 'fast')
  assert.equal(
    parsed.outputTokens,
    WORKLOAD_PROFILES['fix-test-failures']!.output,
  )
  assert.equal(typeof parsed.pricingAgeDays, 'number')

  // 4. Workload with omitted effort + cache-read + explicit input/output JSON
  stdoutChunks.length = 0
  process.argv = [
    'node',
    'estimate-ai-cost.mts',
    '--workload',
    'weekly-update',
    '--json',
  ]
  await main()
  const workloadJson = JSON.parse(stdoutChunks.join('')) as {
    outputTokens: number
  }
  assert.equal(
    workloadJson.outputTokens,
    WORKLOAD_PROFILES['weekly-update']!.output,
  )

  stdoutChunks.length = 0
  process.argv = [
    'node',
    'estimate-ai-cost.mts',
    '--model',
    'claude-haiku-4-5',
    '--input',
    '10000',
    '--output',
    '2000',
    '--cache-read',
    '4000',
    '--json',
  ]
  await main()
  const directJson = JSON.parse(stdoutChunks.join('')) as {
    inputTokens: number
    outputTokens: number
  }
  assert.equal(directJson.inputTokens, 10_000)
  assert.equal(directJson.outputTokens, 2000)

  // 5. Unknown workload sets exitCode = 1
  failCalls.length = 0
  process.exitCode = undefined
  process.argv = [
    'node',
    'estimate-ai-cost.mts',
    '--workload',
    'does-not-exist',
  ]
  await main()
  assert.equal(process.exitCode, 1)
  assert.equal(failCalls.length, 1)
})

test('CLI entrypoint executes main via runMain', () => {
  const res = spawnSync(
    process.execPath,
    [
      scriptPath,
      '--model',
      'claude-haiku-4-5',
      '--input',
      '1000',
      '--output',
      '500',
      '--json',
    ],
    { encoding: 'utf8' },
  )
  assert.equal(res.status, 0, res.stderr)
  const parsed = JSON.parse(res.stdout) as {
    model: string
    inputTokens: number
  }
  assert.equal(parsed.model, 'claude-haiku-4-5')
  assert.equal(parsed.inputTokens, 1000)
})
