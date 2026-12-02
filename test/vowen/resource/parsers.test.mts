import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { parseResourceDescriptorEvidence } from '../../../.vowen/scripts/process/resource-descriptors.mts'
import {
  isValidProcessNumbers,
  parseElapsedMs,
  parseResourceProcessRow,
} from '../../../.vowen/scripts/process/resource-inspection.mts'

describe('resource parsers', () => {
  it('parses elapsed time in minute, hour, and day forms', () => {
    assert.equal(parseElapsedMs('01:02'), 62_000)
    assert.equal(parseElapsedMs('02:03:04'), 7_384_000)
    assert.equal(parseElapsedMs('1-02:03:04'), 93_784_000)
  })

  it('rejects malformed or out-of-range elapsed time', () => {
    for (const value of [
      '1:2:3:4',
      '1-24:03:04',
      '00:60:00',
      '24:00:00',
      '-1:00',
      '',
    ]) {
      assert.equal(parseElapsedMs(value), undefined, value)
    }
  })

  it('validates safe process table numbers and supported UID range', () => {
    assert.equal(isValidProcessNumbers(1, 0, -2, 0), true)
    assert.equal(isValidProcessNumbers(1, 0, 4_294_967_295, 2), true)
    assert.equal(isValidProcessNumbers(-1, 0, 1, 2), false)
    assert.equal(isValidProcessNumbers(1, 0, 4_294_967_296, 2), false)
    assert.equal(isValidProcessNumbers(1.5, 0, 1, 2), false)
  })

  it('parses process rows while preserving the command tail', () => {
    const parsed = parseResourceProcessRow(
      ' 42 1 501 S 00:12 123 ? Mon Nov 16 10:00:00 2026 /usr/bin/node --title test app.mjs',
    )
    assert.deepEqual(parsed, {
      ageMs: 12_000,
      command: '/usr/bin/node --title test app.mjs',
      pid: 42,
      ppid: 1,
      rssKb: 123,
      startId: 'Mon Nov 16 10:00:00 2026',
      state: 'S',
      tty: '?',
      uid: 501,
    })
  })

  it('rejects malformed process rows', () => {
    assert.equal(parseResourceProcessRow('header row'), undefined)
    assert.equal(
      parseResourceProcessRow(
        '42 1 501 S 99:99 123 ? Mon Nov 16 10:00:00 2026 node',
      ),
      undefined,
    )
  })

  it('parses descriptor evidence into cwd and disconnected transport facts', () => {
    const parsed = parseResourceDescriptorEvidence(
      [
        'p42',
        'fcwd',
        'tDIR',
        'n/repo',
        'f0',
        'tCHR',
        'n/dev/null',
        'f1',
        'tCHR',
        'n/dev/null',
        'f2',
        'tCHR',
        'n/dev/null',
        'f3',
        'tREG',
        'n/tmp/file',
      ].join('\n'),
    )
    assert.equal(parsed.cwds.get(42), '/repo')
    assert.deepEqual(parsed.descriptors.get(42), {
      alternateTransportDisconnected: true,
      input: 'disconnected',
      openFileCount: 4,
      ok: true,
      outputDisconnected: true,
    })
  })

  it('marks incomplete descriptor streams as unknown and handles multiple pids', () => {
    const parsed = parseResourceDescriptorEvidence(
      [
        'p1',
        'f0',
        'tCHR',
        'n/dev/null',
        'p2',
        'f0',
        'tUNIX',
        'n/socket->(none)',
        'f1',
        'tCHR',
        'n/dev/null',
        'f2',
        'tCHR',
        'n/dev/null',
      ].join('\n'),
    )
    assert.equal(parsed.descriptors.get(1)?.ok, false)
    assert.equal(parsed.descriptors.get(2)?.input, 'disconnected')
    assert.equal(parsed.descriptors.get(2)?.ok, true)
  })
})
