import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  baselineFrom,
  latencyPath,
  MIN_SAMPLES,
  readLatencyStore,
  recordServeSample,
  resetLatencyStore,
  SAMPLE_WINDOW,
  writeLatencyStore,
} from '../../../../.vowen/scripts/balancer/latency.mts'

test('latencyPath resolves under provided home or os.homedir', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-latency-path-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  t.mock.method(os, 'homedir', () => dir)

  const expected = path.join(dir, '.cache', 'vowen', 'balancer-latency.json')
  assert.equal(latencyPath({ home: dir }), expected)
  assert.equal(latencyPath(), expected)
})

test('readLatencyStore returns empty store for absent, corrupt, or non-object files', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-latency-read-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.deepEqual(readLatencyStore({ home: dir }), {
    breachStreak: 0,
    samples: [],
  })

  const file = latencyPath({ home: dir })
  mkdirSync(path.dirname(file), { recursive: true })

  writeFileSync(file, '{broken-json', 'utf8')
  assert.deepEqual(readLatencyStore({ home: dir }), {
    breachStreak: 0,
    samples: [],
  })

  writeFileSync(file, 'null', 'utf8')
  assert.deepEqual(readLatencyStore({ home: dir }), {
    breachStreak: 0,
    samples: [],
  })

  writeFileSync(
    file,
    JSON.stringify({ breachStreak: -2, samples: 'invalid' }),
    'utf8',
  )
  assert.deepEqual(readLatencyStore({ home: dir }), {
    breachStreak: 0,
    samples: [],
  })
})

test('readLatencyStore filters invalid samples and clamps to SAMPLE_WINDOW', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-latency-filter-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const file = latencyPath({ home: dir })
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(
    file,
    JSON.stringify({
      breachStreak: 2,
      samples: [-5, 'bad', 10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
    }),
    'utf8',
  )

  assert.deepEqual(readLatencyStore({ home: dir }), {
    breachStreak: 2,
    samples: [20, 30, 40, 50, 60, 70, 80, 90, 100],
  })
  assert.equal(SAMPLE_WINDOW, 9)
  assert.equal(MIN_SAMPLES, 5)
})

test('writeLatencyStore and resetLatencyStore persist and tolerate write errors', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-latency-write-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const store = { breachStreak: 1, samples: [40, 50, 60, 70, 80] }
  writeLatencyStore(store, { home: dir })
  assert.deepEqual(readLatencyStore({ home: dir }), store)

  resetLatencyStore({ home: dir })
  assert.deepEqual(readLatencyStore({ home: dir }), {
    breachStreak: 0,
    samples: [],
  })

  // Force mkdirSync failure by passing a regular file as home
  const blockingFile = path.join(dir, 'not-a-directory')
  writeFileSync(blockingFile, 'x', 'utf8')
  assert.doesNotThrow(() => {
    writeLatencyStore(store, { home: blockingFile })
  })
})

test('baselineFrom computes median for odd and even counts >= MIN_SAMPLES', () => {
  assert.equal(baselineFrom([10, 20, 30, 40]), undefined)
  assert.equal(baselineFrom([90, 10, 50, 30, 70]), 50)
  assert.equal(baselineFrom([100, 20, 40, 60, 80, 10]), 50)
})

test('recordServeSample keeps healthy samples and tracks breach streaks without poisoning window', () => {
  let store = { breachStreak: 0, samples: [40, 50, 50, 55] }
  // Below MIN_SAMPLES -> no baseline yet, sample folded in
  const warming = recordServeSample(store, 60)
  assert.equal(warming.baselineMs, undefined)
  assert.equal(warming.streak, 0)
  assert.deepEqual(warming.store.samples, [40, 50, 50, 55, 60])

  store = warming.store
  // Breaching sample (6000 > 50 * 20 and > 1000) increments streak, does NOT enter window
  const firstBreach = recordServeSample(store, 6000)
  assert.equal(firstBreach.baselineMs, 50)
  assert.equal(firstBreach.streak, 1)
  assert.deepEqual(firstBreach.store.samples, [40, 50, 50, 55, 60])

  // Healthy sample resets streak and trims window to SAMPLE_WINDOW
  const fullStore = {
    breachStreak: 2,
    samples: [40, 45, 50, 50, 52, 55, 58, 60, 62],
  }
  const recovered = recordServeSample(fullStore, 48)
  assert.equal(recovered.baselineMs, 52)
  assert.equal(recovered.streak, 0)
  assert.deepEqual(
    recovered.store.samples,
    [45, 50, 50, 52, 55, 58, 60, 62, 48],
  )
})
