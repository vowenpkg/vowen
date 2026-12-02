import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it, mock } from 'node:test'

import {
  AVAILABILITY_STALE_MS,
  availabilityPath,
  pulsePhaseFor,
  readAvailability,
  readAvailabilityTable,
  servingStateFor,
} from '../../../../../.vowen/scripts/ai/provider/availability.mts'
import {
  PROVIDER_FIREWORKS,
  PROVIDER_OPENAI,
  PROVIDER_SYNTHETIC,
} from '../../../../../.vowen/scripts/spend/offload.mts'

function createTempHome(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-availability-test-'))
  t.after(() => {
    rmSync(dir, { force: true, recursive: true })
  })
  return dir
}

function writeAvailabilityFile(home: string, content: string): string {
  const target = availabilityPath({ home })
  mkdirSync(path.dirname(target), { recursive: true })
  writeFileSync(target, content, 'utf8')
  return target
}

describe('provider-availability', () => {
  it('resolves availabilityPath from an explicit home or os.homedir()', t => {
    assert.equal(
      availabilityPath({ home: '/tmp/custom-home' }),
      path.join(
        '/tmp/custom-home',
        '.cache',
        'vowen',
        'provider-availability.json',
      ),
    )

    const homedirMock = mock.method(os, 'homedir', () => '/tmp/mocked-home')
    t.after(() => {
      homedirMock.mock.restore()
    })

    assert.equal(
      availabilityPath(),
      path.join(
        '/tmp/mocked-home',
        '.cache',
        'vowen',
        'provider-availability.json',
      ),
    )
  })

  it('computes servingStateFor across openai, fireworks, and generic providers', () => {
    assert.equal(AVAILABILITY_STALE_MS, 120_000)

    const nowMs = 500_000
    assert.equal(servingStateFor(PROVIDER_OPENAI, undefined, nowMs), 'up')
    assert.equal(
      servingStateFor(
        PROVIDER_OPENAI,
        { 'openai:gpt': { probedAtMs: nowMs, up: false } },
        nowMs,
      ),
      'up',
    )

    assert.equal(
      servingStateFor(PROVIDER_FIREWORKS, undefined, nowMs),
      'unknown',
    )
    assert.equal(
      servingStateFor(
        PROVIDER_FIREWORKS,
        {
          'fireworks-ai:ignored': { probedAtMs: nowMs, up: true },
          'fireworks:stale': {
            probedAtMs: nowMs - AVAILABILITY_STALE_MS - 1,
            up: true,
          },
        },
        nowMs,
      ),
      'unknown',
    )

    assert.equal(
      servingStateFor(
        PROVIDER_FIREWORKS,
        {
          'fireworks:boundary': {
            probedAtMs: nowMs - AVAILABILITY_STALE_MS,
            up: true,
          },
          'fireworks:down': { probedAtMs: nowMs - 1000, up: false },
        },
        nowMs,
      ),
      'up',
    )

    assert.equal(
      servingStateFor(
        PROVIDER_SYNTHETIC,
        {
          'synthetic:a': { probedAtMs: nowMs - 1000, up: false },
          'synthetic:b': {
            probedAtMs: nowMs - AVAILABILITY_STALE_MS - 1,
            up: true,
          },
        },
        nowMs,
      ),
      'down',
    )
  })

  it('alternates pulsePhaseFor every 1500ms', () => {
    assert.equal(pulsePhaseFor(0), true)
    assert.equal(pulsePhaseFor(1499), true)
    assert.equal(pulsePhaseFor(1500), false)
    assert.equal(pulsePhaseFor(2999), false)
    assert.equal(pulsePhaseFor(3000), true)
  })

  it('reads availability tables defensively with readAvailabilityTable', t => {
    const home = createTempHome(t)
    const homedirMock = mock.method(os, 'homedir', () => home)
    t.after(() => {
      homedirMock.mock.restore()
    })

    assert.equal(readAvailabilityTable(), undefined)

    writeAvailabilityFile(home, '{invalid json')
    assert.equal(readAvailabilityTable({ home }), undefined)

    writeAvailabilityFile(home, 'null')
    assert.equal(readAvailabilityTable({ home }), undefined)

    writeAvailabilityFile(home, '"string-value"')
    assert.equal(readAvailabilityTable({ home }), undefined)

    const table = {
      'fireworks:deepseek': { probedAtMs: 1234, up: true },
    }
    writeAvailabilityFile(home, JSON.stringify(table))
    assert.deepEqual(readAvailabilityTable({ home }), table)
    assert.deepEqual(readAvailabilityTable(), table)
  })

  it('reads and validates individual records with readAvailability', t => {
    const home = createTempHome(t)
    const homedirMock = mock.method(os, 'homedir', () => home)
    const nowMock = mock.method(Date, 'now', () => 200_000)
    t.after(() => {
      homedirMock.mock.restore()
      nowMock.mock.restore()
    })

    assert.equal(readAvailability('fireworks:a'), undefined)

    writeAvailabilityFile(home, '{bad-json')
    assert.equal(readAvailability('fireworks:a', { home }), undefined)

    writeAvailabilityFile(home, 'null')
    assert.equal(readAvailability('fireworks:a', { home }), undefined)

    writeAvailabilityFile(
      home,
      JSON.stringify({
        badType: 'not-an-object',
        missingUp: { probedAtMs: 190_000 },
        nonBoolUp: { probedAtMs: 190_000, up: 'yes' },
        noProbedAt: { up: false },
        nullEntry: null,
        valid: { probedAtMs: 150_000, up: true },
      }),
    )

    assert.equal(readAvailability('missing', { home }), undefined)
    assert.equal(readAvailability('nullEntry', { home }), undefined)
    assert.equal(readAvailability('badType', { home }), undefined)
    assert.equal(readAvailability('missingUp', { home }), undefined)
    assert.equal(readAvailability('nonBoolUp', { home }), undefined)

    assert.deepEqual(readAvailability('noProbedAt', { home, nowMs: 100_000 }), {
      entry: { probedAtMs: 0, up: false },
      stale: false,
    })

    assert.deepEqual(
      readAvailability('valid', {
        home,
        nowMs: 150_000 + AVAILABILITY_STALE_MS,
      }),
      {
        entry: { probedAtMs: 150_000, up: true },
        stale: false,
      },
    )

    assert.deepEqual(
      readAvailability('valid', {
        home,
        nowMs: 150_000 + AVAILABILITY_STALE_MS + 1,
      }),
      {
        entry: { probedAtMs: 150_000, up: true },
        stale: true,
      },
    )

    // Falls back to os.homedir() and Date.now() when options are omitted.
    assert.deepEqual(readAvailability('valid'), {
      entry: { probedAtMs: 150_000, up: true },
      stale: false,
    })
  })
})
