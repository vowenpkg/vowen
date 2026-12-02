import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, test } from 'node:test'
import type {
  CapacityIdentity,
  CapacityMeasurement,
} from '../../../../../.vowen/scripts/test/runtime/capacity.mts'
import {
  assertCapacityAllowed,
  capacityConfigPath,
  CapacitySession,
  configuredCapacityWorkers,
  configuredWorkerExport,
} from '../../../../../.vowen/scripts/test/runtime/session.mts'
import type { PowerSnapshot } from '../../../../../.vowen/scripts/power-state.mts'

function makeIdentity(workers = 2): CapacityIdentity {
  return {
    hardware: '["host","darwin","arm64",["Apple"]]',
    runtime: '["v24","v8",[]]',
    workload: 'a'.repeat(64),
    workers,
  }
}

function makeMeasurement(
  identity: CapacityIdentity,
  serial: number[],
  parallel: number[],
): CapacityMeasurement {
  return {
    identity,
    measuredAt: 1000,
    sampleMs: 50,
    serial,
    parallel,
  }
}

describe('CapacitySession', () => {
  test('returns CI decision without probing power or workers', async () => {
    let powerCalls = 0
    let workerCalls = 0
    const session = new CapacitySession({
      ci: true,
      workers: async () => {
        workerCalls += 1
        return 4
      },
      power: async () => {
        powerCalls += 1
        return { state: 'ac', batteryPercent: undefined }
      },
    })

    const decision = await session.refresh()
    assert.equal(decision.reason, 'ci')
    assert.equal(decision.effectiveMs, 1)
    assert.equal(session.budget(250).effectiveMs, 250)
    assert.equal(powerCalls, 0)
    assert.equal(workerCalls, 0)
  })

  test('handles unknown power state and readPower failure', async () => {
    const unknownSession = new CapacitySession({
      ci: false,
      workers: async () => 2,
      power: async () => {
        throw new Error('power probe failed')
      },
    })
    const unknownDecision = await unknownSession.refresh()
    assert.equal(unknownDecision.reason, 'unknown-power')

    const missingWorkersSession = new CapacitySession({
      ci: false,
      workers: async () => undefined,
      power: async () => ({ state: 'ac', batteryPercent: undefined }),
    })
    const acUnmeasured = await missingWorkersSession.refresh()
    assert.equal(acUnmeasured.reason, 'ac')
  })

  test('calibrates on AC, caches within TTL, and scales battery budget against reference', async () => {
    const identity = makeIdentity(2)
    const acMeasurement = makeMeasurement(identity, [100], [180])
    const batteryMeasurement = makeMeasurement(identity, [50], [90])
    let currentPower: PowerSnapshot = { state: 'ac', batteryPercent: undefined }
    let nowValue = 1000
    let measureCalls = 0
    const stored: unknown[] = []
    let loadedRef: CapacityMeasurement | undefined

    const session = new CapacitySession({
      ci: false,
      workers: async () => 4,
      available: () => 2,
      identity: ({ workers }) => makeIdentity(workers),
      now: () => nowValue,
      ttlMs: 10_000,
      power: async () => currentPower,
      load: async () => loadedRef,
      store: async input => {
        stored.push(input)
        loadedRef = input.measurement
        return true
      },
      measure: async () => {
        measureCalls += 1
        return currentPower.state === 'ac' ? acMeasurement : batteryMeasurement
      },
    })

    // First AC refresh calibrates and stores reference
    const acDecision = await session.refresh()
    assert.equal(acDecision.reason, 'ac')
    assert.equal(measureCalls, 1)
    assert.equal(stored.length, 1)

    // Within TTL and same key -> skips recalibration
    nowValue = 5000
    await session.refresh()
    assert.equal(measureCalls, 1)

    // TTL expired -> recalibrates even with same key
    nowValue = 20_000
    await session.refresh()
    assert.equal(measureCalls, 2)

    // Switch to battery -> loads reference and scales budget by 2x
    currentPower = { state: 'battery', batteryPercent: 42 }
    const batteryDecision = await session.refresh()
    assert.equal(batteryDecision.reason, 'measured-battery')
    assert.equal(batteryDecision.multiplier, 2)
    assert.equal(session.budget(100).effectiveMs, 200)
    assert.equal(measureCalls, 3)

    // Battery stays within same 5% bucket (42 -> 44) and TTL -> cached
    currentPower = { state: 'battery', batteryPercent: 44 }
    nowValue = 21_000
    await session.refresh()
    assert.equal(measureCalls, 3)
  })

  test('resets calibration when power state changes mid-measurement or measure throws', async () => {
    const identity = makeIdentity(1)
    const powerResponses: PowerSnapshot[] = [
      { state: 'battery', batteryPercent: 50 },
      { state: 'ac', batteryPercent: undefined },
    ]
    const session = new CapacitySession({
      ci: false,
      workers: async () => 1,
      available: () => 2,
      identity: () => identity,
      power: async () =>
        powerResponses.shift() ?? { state: 'ac', batteryPercent: undefined },
      load: async () => makeMeasurement(identity, [100], [100]),
      measure: async () => makeMeasurement(identity, [50], [50]),
      store: async () => true,
    })

    // Power changed from battery to ac during measure -> current discarded, decision uses observed ac
    const flipped = await session.refresh()
    assert.equal(flipped.reason, 'ac')

    // Measure throws -> current discarded, battery without measurement is uncalibrated
    const failingSession = new CapacitySession({
      ci: false,
      workers: async () => 1,
      available: () => 2,
      identity: () => identity,
      power: async () => ({ state: 'battery', batteryPercent: undefined }),
      load: async () => undefined,
      measure: async () => {
        throw new Error('measure failed')
      },
    })
    const uncalibrated = await failingSession.refresh()
    assert.equal(uncalibrated.reason, 'uncalibrated')
  })

  test('coalesces concurrent refresh() calls and exercises default options path', async () => {
    let powerCalls = 0
    const session = new CapacitySession({
      ci: false,
      workers: async () => undefined,
      power: async () => {
        powerCalls += 1
        await new Promise(resolve => setTimeout(resolve, 10))
        return { state: 'unknown', batteryPercent: undefined }
      },
    })

    const [first, second] = await Promise.all([
      session.refresh(),
      session.refresh(),
    ])
    assert.deepEqual(first, second)
    assert.equal(powerCalls, 1)

    // Default ci / power path (exercise without overriding power or ci)
    const defaultSession = new CapacitySession({
      workers: async () => undefined,
    })
    const defaultDecision = await defaultSession.refresh()
    assert.ok(
      ['ci', 'ac', 'battery', 'unknown-power', 'uncalibrated'].includes(
        defaultDecision.reason,
      ),
    )
  })
})

describe('assertCapacityAllowed and worker configuration helpers', () => {
  test('assertCapacityAllowed throws only when refused is true', () => {
    assert.doesNotThrow(() =>
      assertCapacityAllowed({
        refused: false,
        baseMs: 100,
        effectiveMs: 100,
        multiplier: 1,
        reason: 'ac',
      }),
    )
    assert.throws(
      () =>
        assertCapacityAllowed({
          refused: true,
          baseMs: 100,
          effectiveMs: 100,
          multiplier: 1,
          reason: 'uncalibrated',
        }),
      /Test execution refused: uncalibrated/,
    )
  })

  test('capacityConfigPath resolves default, --config, -c, and --config= paths', () => {
    const root = '/tmp/vowen-root'
    assert.equal(
      capacityConfigPath({ root, args: [] }),
      path.resolve(root, '.config/repo/vitest.config.mts'),
    )
    assert.equal(
      capacityConfigPath({ root, args: ['--config', 'custom.mts'] }),
      path.resolve(root, 'custom.mts'),
    )
    assert.equal(
      capacityConfigPath({ root, args: ['-c', 'short.mts'] }),
      path.resolve(root, 'short.mts'),
    )
    assert.equal(
      capacityConfigPath({ root, args: ['--config=eq.mts'] }),
      path.resolve(root, 'eq.mts'),
    )
    assert.equal(
      capacityConfigPath({ root, args: ['--config'] }),
      path.resolve(root, '.config/repo/vitest.config.mts'),
    )
  })

  test('configuredCapacityWorkers and configuredWorkerExport resolve CLI args and module exports', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-session-test-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    assert.equal(
      await configuredCapacityWorkers({
        root: dir,
        args: ['--no-file-parallelism'],
      }),
      1,
    )
    assert.equal(
      await configuredCapacityWorkers({
        root: dir,
        args: ['--maxWorkers', '3'],
      }),
      3,
    )
    assert.equal(
      await configuredCapacityWorkers({
        root: dir,
        args: ['--maxWorkers=4'],
      }),
      4,
    )

    const validConfig = path.join(dir, 'valid.mjs')
    writeFileSync(
      validConfig,
      'export function resolveMaxWorkers() { return 6 }\n',
      'utf8',
    )
    assert.equal(
      await configuredCapacityWorkers({
        root: dir,
        args: ['--maxWorkers', '0', '--config', 'valid.mjs'],
      }),
      6,
    )

    const nonPositiveConfig = path.join(dir, 'nonpos.mjs')
    writeFileSync(
      nonPositiveConfig,
      'export function resolveMaxWorkers() { return 0 }\n',
      'utf8',
    )
    assert.equal(await configuredWorkerExport(nonPositiveConfig), undefined)

    const noExportConfig = path.join(dir, 'noexport.mjs')
    writeFileSync(noExportConfig, 'export const other = 1\n', 'utf8')
    assert.equal(await configuredWorkerExport(noExportConfig), undefined)

    mkdirSync(path.join(dir, 'subdir'))
    assert.equal(
      await configuredWorkerExport(path.join(dir, 'missing.mjs')),
      undefined,
    )
  })
})
