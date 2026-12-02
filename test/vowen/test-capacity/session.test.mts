import assert from 'node:assert/strict'
import test from 'node:test'

import {
  capacityConfigPath,
  CapacitySession,
  assertCapacityAllowed,
  configuredWorkerExport,
  configuredCapacityWorkers,
} from '../../../.vowen/scripts/test/runtime/session.mts'
import type { CapacityBudget } from '../../../.vowen/scripts/test/runtime/budget.mts'
import type { CapacityMeasurement } from '../../../.vowen/scripts/test/runtime/capacity.mts'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const identity = {
  hardware: 'host',
  runtime: 'node',
  workload: 'workload',
  workers: 2,
}

const measurement: CapacityMeasurement = {
  identity,
  measuredAt: 1,
  sampleMs: 50,
  serial: [10, 10, 10],
  parallel: [20, 20, 20],
}

test('capacity session refreshes on battery without refusing test work', async () => {
  const session = new CapacitySession({
    ci: false,
    workers: async () => 2,
    power: async () => ({ state: 'battery', batteryPercent: 2 }),
    identity: () => identity,
    available: () => 2,
    now: () => 10,
    load: async () => undefined,
    measure: async () => measurement,
    store: async () => false,
  })
  const result = await session.refresh()
  assert.equal(result.refused, false)
  assert.equal(result.reason, 'uncalibrated')
  assert.equal(session.budget(100).refused, false)
})

test('capacity session skips probes on CI', async () => {
  let probed = false
  const session = new CapacitySession({
    ci: true,
    workers: async () => {
      probed = true
      return 2
    },
    power: async () => {
      probed = true
      return { state: 'ac' }
    },
  })
  const result = await session.refresh()
  assert.equal(result.reason, 'ci')
  assert.equal(probed, false)
})

test('capacity session power reader falls back to unknown after probe failure', async () => {
  const session = new CapacitySession({
    workers: async () => undefined,
    power: async () => {
      throw new Error('probe failed')
    },
    ci: false,
  })
  assert.deepEqual(await session.readPower(), {
    state: 'unknown',
    batteryPercent: undefined,
  })
})

test('capacity config path resolves CLI configuration overrides', () => {
  assert.equal(
    capacityConfigPath({ root: '/repo', args: ['--config', 'custom.mts'] }),
    path.resolve('/repo/custom.mts'),
  )
  assert.equal(
    capacityConfigPath({ root: '/repo', args: ['--config=other.mts'] }),
    path.resolve('/repo/other.mts'),
  )
  assert.equal(
    capacityConfigPath({ root: '/repo', args: [] }),
    path.resolve('/repo/.config/repo/vitest.config.mts'),
  )
})

test('configured worker export accepts only a positive integer result', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-capacity-config-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const valid = path.join(root, 'valid.mjs')
  const invalid = path.join(root, 'invalid.mjs')
  writeFileSync(valid, 'export function resolveMaxWorkers() { return 4 }\n')
  writeFileSync(invalid, 'export function resolveMaxWorkers() { return 0 }\n')
  assert.equal(await configuredWorkerExport(valid), 4)
  assert.equal(await configuredWorkerExport(invalid), undefined)
  assert.equal(
    await configuredWorkerExport(path.join(root, 'missing.mjs')),
    undefined,
  )
})

test('configured workers honors CLI limits and serial mode', async () => {
  const config = { root: '/missing', args: ['--maxWorkers=3'] }
  assert.equal(await configuredCapacityWorkers(config), 3)
  assert.equal(
    await configuredCapacityWorkers({
      root: '/missing',
      args: ['--no-file-parallelism'],
    }),
    1,
  )
})

test('configured workers rejects invalid CLI values and missing config', async () => {
  for (const value of ['0', '-1', 'not-a-number', '1.5']) {
    assert.equal(
      await configuredCapacityWorkers({
        root: '/missing',
        args: [`--maxWorkers=${value}`],
      }),
      undefined,
    )
  }
  assert.equal(
    await configuredCapacityWorkers({ root: '/missing', args: [] }),
    undefined,
  )
})

test('assertCapacityAllowed accepts ordinary capacity decisions', () => {
  const decision: CapacityBudget = {
    refused: false,
    baseMs: 100,
    effectiveMs: 200,
    multiplier: 2,
    reason: 'measured-battery',
  }
  assert.doesNotThrow(() => assertCapacityAllowed(decision))
})

test('assertCapacityAllowed reports an explicit unsafe decision', () => {
  const decision: CapacityBudget = {
    refused: true,
    baseMs: 100,
    effectiveMs: 100,
    multiplier: 1,
    reason: 'unknown-power',
  }
  assert.throws(
    () => assertCapacityAllowed(decision),
    /Test execution refused: unknown-power/u,
  )
})
