import assert from 'node:assert/strict'
import test from 'node:test'

import { addCalendarMonth } from '../../../../.vowen/scripts/temporal/calendar-month.mts'

test('addCalendarMonth advances standard dates and pads four-digit years', () => {
  assert.equal(addCalendarMonth('2024-03-15'), '2024-04-15')
  assert.equal(addCalendarMonth('2024-12-15'), '2025-01-15')
  assert.equal(addCalendarMonth('0005-01-09'), '0005-02-09')
  assert.equal(addCalendarMonth('9999-11-30'), '9999-12-30')
})

test('addCalendarMonth clamps end-of-month dates across shorter months and leap years', () => {
  assert.equal(addCalendarMonth('2024-01-31'), '2024-02-29')
  assert.equal(addCalendarMonth('2023-01-31'), '2023-02-28')
  assert.equal(addCalendarMonth('1900-01-31'), '1900-02-28')
  assert.equal(addCalendarMonth('2000-01-31'), '2000-02-29')
  assert.equal(addCalendarMonth('2024-03-31'), '2024-04-30')
  assert.equal(addCalendarMonth('2024-05-31'), '2024-06-30')
  assert.equal(addCalendarMonth('2024-08-31'), '2024-09-30')
  assert.equal(addCalendarMonth('2024-10-31'), '2024-11-30')
  assert.equal(addCalendarMonth('2024-07-31'), '2024-08-31')
})

test('addCalendarMonth rejects non-string inputs with TypeError', () => {
  assert.throws(
    () => addCalendarMonth(123 as unknown as string),
    (err: unknown) => {
      assert.ok(err instanceof TypeError)
      assert.match(err.message, /Saw number; wanted a date string\./)
      return true
    },
  )
})

test('addCalendarMonth rejects malformed ISO date strings with RangeError', () => {
  for (const invalid of [
    '2024-1-01',
    '2024/01/01',
    '2024-01-010',
    'abcd-01-01',
  ]) {
    assert.throws(
      () => addCalendarMonth(invalid),
      (err: unknown) => {
        assert.ok(err instanceof RangeError)
        assert.match(
          err.message,
          /wanted a valid YYYY-MM-DD ISO calendar date\./,
        )
        return true
      },
    )
  }
})

test('addCalendarMonth rejects out-of-range months and days with RangeError', () => {
  for (const invalid of [
    '2024-00-15',
    '2024-13-15',
    '2024-01-00',
    '2024-01-32',
    '2024-04-31',
    '2023-02-29',
    '1900-02-29',
  ]) {
    assert.throws(
      () => addCalendarMonth(invalid),
      (err: unknown) => {
        assert.ok(err instanceof RangeError)
        assert.match(err.message, /Where: addCalendarMonth input\./)
        return true
      },
    )
  }
  assert.equal(addCalendarMonth('2024-02-29'), '2024-03-29')
  assert.equal(addCalendarMonth('2000-02-29'), '2000-03-29')
})

test('addCalendarMonth rejects overflow past year 9999 with RangeError', () => {
  assert.throws(
    () => addCalendarMonth('9999-12-01'),
    (err: unknown) => {
      assert.ok(err instanceof RangeError)
      assert.match(
        err.message,
        /Saw a year beyond 9999; wanted a four-digit ISO year\./,
      )
      return true
    },
  )
})
