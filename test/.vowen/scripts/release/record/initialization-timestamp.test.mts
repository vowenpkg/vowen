import assert from 'node:assert/strict'
import test from 'node:test'

import {
  parseUtcTimestampInterval,
  timestampCouldBeAtOrAfter,
} from '../../../../../.vowen/scripts/release/record/initialization-timestamp.mts'

test('parseUtcTimestampInterval returns undefined for malformed strings', () => {
  const invalidInputs = [
    '',
    'not-a-timestamp',
    '2026-06-15 10:20:30Z',
    '2026-06-15T10:20:30',
    '2026-06-15T10:20:30.1Z',
    '2026-06-15T10:20:30.12Z',
    '2026-06-15T10:20:30.1234Z',
    '2026-06-15T10:20:30+0200',
  ]
  for (let i = 0, { length } = invalidInputs; i < length; i += 1) {
    assert.equal(parseUtcTimestampInterval(invalidInputs[i]!), undefined)
  }
})

test('parseUtcTimestampInterval rejects out-of-range calendar dates and times', () => {
  const overflowInputs = [
    '2026-02-29T00:00:00Z',
    '2026-02-30T12:00:00Z',
    '2026-13-01T00:00:00Z',
    '2026-01-15T24:00:00Z',
    '2026-01-15T12:60:00Z',
    '2026-01-15T12:00:60Z',
    '2026-02-29T00:00:00.123Z',
    '2026-01-15T25:00:00.000Z',
  ]
  for (let i = 0, { length } = overflowInputs; i < length; i += 1) {
    assert.equal(parseUtcTimestampInterval(overflowInputs[i]!), undefined)
  }
})

test('parseUtcTimestampInterval rejects invalid timezone offsets', () => {
  const badOffsets = [
    '2026-06-15T10:20:30+24:00',
    '2026-06-15T10:20:30-24:00',
    '2026-06-15T10:20:30+00:60',
    '2026-06-15T10:20:30-12:99',
  ]
  for (let i = 0, { length } = badOffsets; i < length; i += 1) {
    assert.equal(parseUtcTimestampInterval(badOffsets[i]!), undefined)
  }
})

test('parseUtcTimestampInterval computes second-wide intervals when milliseconds are omitted', () => {
  const parsed = parseUtcTimestampInterval('2026-06-15T10:20:30Z')
  const expected = Date.UTC(2026, 5, 15, 10, 20, 30, 0)
  assert.deepEqual(parsed, {
    earliest: expected,
    latest: expected + 999,
  })
})

test('parseUtcTimestampInterval computes exact intervals when milliseconds are provided', () => {
  const parsed = parseUtcTimestampInterval('2024-02-29T23:59:59.456Z')
  const expected = Date.UTC(2024, 1, 29, 23, 59, 59, 456)
  assert.deepEqual(parsed, {
    earliest: expected,
    latest: expected,
  })
})

test('parseUtcTimestampInterval normalizes positive and negative timezone offsets to UTC', () => {
  const positive = parseUtcTimestampInterval('2026-06-15T15:50:30+05:30')
  const negative = parseUtcTimestampInterval('2026-06-15T06:20:30.250-04:00')
  const expectedUtc = Date.UTC(2026, 5, 15, 10, 20, 30, 0)
  assert.deepEqual(positive, {
    earliest: expectedUtc,
    latest: expectedUtc + 999,
  })
  assert.deepEqual(negative, {
    earliest: expectedUtc + 250,
    latest: expectedUtc + 250,
  })
})

test('timestampCouldBeAtOrAfter compares intervals and rejects invalid inputs', () => {
  assert.equal(
    timestampCouldBeAtOrAfter('invalid', '2026-06-15T10:20:30Z'),
    false,
  )
  assert.equal(
    timestampCouldBeAtOrAfter('2026-06-15T10:20:30Z', 'invalid'),
    false,
  )
  assert.equal(
    timestampCouldBeAtOrAfter(
      '2026-06-15T10:20:30.500Z',
      '2026-06-15T10:20:30.500Z',
    ),
    true,
  )
  assert.equal(
    timestampCouldBeAtOrAfter(
      '2026-06-15T10:20:30.499Z',
      '2026-06-15T10:20:30.500Z',
    ),
    false,
  )
  assert.equal(
    timestampCouldBeAtOrAfter(
      '2026-06-15T10:20:30Z',
      '2026-06-15T10:20:30.999Z',
    ),
    true,
  )
  assert.equal(
    timestampCouldBeAtOrAfter(
      '2026-06-15T10:20:30Z',
      '2026-06-15T10:20:31.000Z',
    ),
    false,
  )
  assert.equal(
    timestampCouldBeAtOrAfter(
      '2026-06-15T12:20:30+02:00',
      '2026-06-15T10:20:30.500Z',
    ),
    true,
  )
  assert.equal(
    timestampCouldBeAtOrAfter(
      '2026-06-15T05:20:30-05:00',
      '2026-06-15T10:20:31.000Z',
    ),
    false,
  )
})
