import assert from 'node:assert/strict'
import test, { describe } from 'node:test'

import {
  createCiFixSnapshotError,
  getCiFixSnapshotArrayEntry,
  parseCiFixSnapshotArray,
  parseCiFixSnapshotGitSha,
  parseCiFixSnapshotNonnegativeInteger,
  parseCiFixSnapshotPositiveInteger,
  parseCiFixSnapshotSha256Digest,
  parseCiFixSnapshotString,
  readCiFixSnapshotArray,
  readCiFixSnapshotRecord,
  requireCiFixSnapshotKeys,
  requireCiFixSnapshotTaskReference,
} from '../../../../../../../.vowen/scripts/ci/fix/task/snapshot/value.mts'

const VALID_SHA1 = 'a'.repeat(40)
const VALID_SHA256 = '0123456789abcdef'.repeat(4)
const VALID_DIGEST = `sha256:${VALID_SHA256}`

describe('createCiFixSnapshotError', () => {
  test('formats a descriptive TypeError message', () => {
    const error = createCiFixSnapshotError('field', 'bad', 'good')
    assert.ok(error instanceof TypeError)
    assert.equal(
      error.message,
      'CI fix snapshot invalid. Where: field. Saw: bad; wanted: good. Fix: provide a valid aggregate snapshot.',
    )
  })
})

describe('readCiFixSnapshotRecord', () => {
  test('reads plain objects and null-prototype objects', () => {
    const plain = readCiFixSnapshotRecord({ a: 1, b: 'ok' }, 'rec')
    assert.deepEqual(plain, { a: 1, b: 'ok' })

    const nullProto = Object.assign(Object.create(null), { x: true })
    assert.deepEqual(readCiFixSnapshotRecord(nullProto, 'rec'), { x: true })
  })

  test('rejects primitives, null, arrays, and non-plain prototypes', () => {
    for (const invalid of [
      null,
      undefined,
      42,
      'str',
      [],
      new Date(),
      Object.create({}),
    ]) {
      assert.throws(
        () => readCiFixSnapshotRecord(invalid, 'rec'),
        (error: unknown) =>
          error instanceof TypeError && error.message.includes('Where: rec.'),
      )
    }
  })

  test('rejects symbol keys, non-enumerable properties, and accessors', () => {
    const withSymbol = { [Symbol('sym')]: 1 }
    assert.throws(
      () => readCiFixSnapshotRecord(withSymbol, 'rec'),
      /symbol property found/,
    )

    const nonEnum = {}
    Object.defineProperty(nonEnum, 'hidden', { value: 1, enumerable: false })
    assert.throws(
      () => readCiFixSnapshotRecord(nonEnum, 'rec'),
      /accessor or hidden property found/,
    )

    const accessor = {}
    Object.defineProperty(accessor, 'prop', {
      enumerable: true,
      get() {
        return 1
      },
    })
    assert.throws(
      () => readCiFixSnapshotRecord(accessor, 'rec'),
      /accessor or hidden property found/,
    )
  })
})

describe('readCiFixSnapshotArray and parseCiFixSnapshotArray', () => {
  test('reads dense plain arrays and maps items within limit', () => {
    assert.deepEqual(readCiFixSnapshotArray([1, 2, 3], 'items'), [1, 2, 3])
    assert.deepEqual(
      parseCiFixSnapshotArray(['a', 'b'], 2, 'items', item =>
        parseCiFixSnapshotString(item, 'item'),
      ),
      ['a', 'b'],
    )
  })

  test('rejects non-arrays and Array subclasses', () => {
    class CustomArray extends Array {}
    for (const invalid of [{}, 'abc', null, new CustomArray(1, 2)]) {
      assert.throws(
        () => readCiFixSnapshotArray(invalid, 'items'),
        /not a plain array/,
      )
    }
  })

  test('rejects arrays exceeding 256 elements', () => {
    const oversized = Array.from({ length: 257 }, (_, index) => index)
    assert.throws(
      () => readCiFixSnapshotArray(oversized, 'items'),
      /invalid array length/,
    )
  })

  test('rejects sparse arrays, extended arrays, and accessor/hidden entries', () => {
    // eslint-disable-next-line no-sparse-arrays
    const sparse = [1, , 3]
    assert.throws(
      () => readCiFixSnapshotArray(sparse, 'items'),
      /sparse or extended array/,
    )

    const extended: unknown[] & { extra?: number } = [1]
    extended.extra = 99
    assert.throws(
      () => readCiFixSnapshotArray(extended, 'items'),
      /sparse or extended array/,
    )

    const withAccessor = [1]
    Object.defineProperty(withAccessor, '0', {
      enumerable: true,
      get() {
        return 1
      },
    })
    assert.throws(
      () => readCiFixSnapshotArray(withAccessor, 'items'),
      /sparse or accessor array entry/,
    )

    const withHidden = [1]
    Object.defineProperty(withHidden, '0', {
      enumerable: false,
      value: 1,
    })
    assert.throws(
      () => readCiFixSnapshotArray(withHidden, 'items'),
      /sparse or accessor array entry/,
    )
  })

  test('rejects arrays exceeding custom limit in parseCiFixSnapshotArray', () => {
    assert.throws(
      () => parseCiFixSnapshotArray([1, 2, 3], 2, 'items', item => item),
      /contains more than 2 entries/,
    )
  })
})

describe('getCiFixSnapshotArrayEntry', () => {
  test('returns defined element and throws on undefined entry', () => {
    assert.equal(getCiFixSnapshotArrayEntry(['a', 'b'], 1, 'items'), 'b')
    assert.throws(
      () => getCiFixSnapshotArrayEntry([undefined], 0, 'items'),
      /missing array entry/,
    )
    assert.throws(
      () => getCiFixSnapshotArrayEntry([], 0, 'items'),
      /missing array entry/,
    )
  })
})

describe('requireCiFixSnapshotTaskReference', () => {
  test('succeeds when matching taskId and generation exist and throws otherwise', () => {
    const tasks = [{ identity: { taskId: 't-1', generation: 2 } }]
    assert.doesNotThrow(() =>
      requireCiFixSnapshotTaskReference(tasks, 't-1', 2, 'ref'),
    )
    assert.throws(
      () => requireCiFixSnapshotTaskReference(tasks, 't-1', 1, 'ref'),
      /task generation is missing/,
    )
    assert.throws(
      () => requireCiFixSnapshotTaskReference(tasks, 't-2', 2, 'ref'),
      /task generation is missing/,
    )
  })
})

describe('requireCiFixSnapshotKeys', () => {
  test('accepts exact key sets and rejects missing or extra keys', () => {
    assert.doesNotThrow(() =>
      requireCiFixSnapshotKeys({ a: 1, b: 2 }, ['b', 'a'], 'obj'),
    )
    assert.throws(
      () => requireCiFixSnapshotKeys({ a: 1 }, ['a', 'b'], 'obj'),
      /unexpected or missing fields/,
    )
    assert.throws(
      () => requireCiFixSnapshotKeys({ a: 1, b: 2, c: 3 }, ['a', 'b'], 'obj'),
      /unexpected or missing fields/,
    )
    assert.throws(
      () => requireCiFixSnapshotKeys({ a: 1, c: 2 }, ['a', 'b'], 'obj'),
      /unexpected or missing fields/,
    )
  })
})

describe('primitive parsers', () => {
  test('parseCiFixSnapshotString validates trimmed nonempty UTF-8 strings up to 256 bytes', () => {
    assert.equal(parseCiFixSnapshotString('hello', 's'), 'hello')
    assert.equal(
      parseCiFixSnapshotString('a'.repeat(256), 's'),
      'a'.repeat(256),
    )
    for (const invalid of [
      123,
      '',
      '   ',
      ' leading',
      'trailing ',
      'a'.repeat(257),
      'é'.repeat(129),
    ]) {
      assert.throws(
        () => parseCiFixSnapshotString(invalid, 's'),
        /empty, oversized, or non-string value/,
      )
    }
  })

  test('parseCiFixSnapshotPositiveInteger validates positive safe integers', () => {
    assert.equal(parseCiFixSnapshotPositiveInteger(1, 'n'), 1)
    assert.equal(
      parseCiFixSnapshotPositiveInteger(Number.MAX_SAFE_INTEGER, 'n'),
      Number.MAX_SAFE_INTEGER,
    )
    for (const invalid of [
      0,
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
      '1',
    ]) {
      assert.throws(
        () => parseCiFixSnapshotPositiveInteger(invalid, 'n'),
        /not a positive safe integer/,
      )
    }
  })

  test('parseCiFixSnapshotNonnegativeInteger validates nonnegative safe integers', () => {
    assert.equal(parseCiFixSnapshotNonnegativeInteger(0, 'n'), 0)
    assert.equal(
      parseCiFixSnapshotNonnegativeInteger(Number.MAX_SAFE_INTEGER, 'n'),
      Number.MAX_SAFE_INTEGER,
    )
    for (const invalid of [
      -1,
      0.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
      '0',
    ]) {
      assert.throws(
        () => parseCiFixSnapshotNonnegativeInteger(invalid, 'n'),
        /not a nonnegative safe integer/,
      )
    }
  })

  test('parseCiFixSnapshotGitSha accepts 40- and 64-char lowercase hex SHAs', () => {
    assert.equal(parseCiFixSnapshotGitSha(VALID_SHA1, 'sha'), VALID_SHA1)
    assert.equal(parseCiFixSnapshotGitSha(VALID_SHA256, 'sha'), VALID_SHA256)
    for (const invalid of [
      'a'.repeat(39),
      'a'.repeat(41),
      'A'.repeat(40),
      `${'a'.repeat(39)}g`,
    ]) {
      assert.throws(
        () => parseCiFixSnapshotGitSha(invalid, 'sha'),
        /invalid Git SHA/,
      )
    }
  })

  test('parseCiFixSnapshotSha256Digest validates sha256:<64 hex>', () => {
    assert.equal(
      parseCiFixSnapshotSha256Digest(VALID_DIGEST, 'digest'),
      VALID_DIGEST,
    )
    for (const invalid of [
      VALID_SHA256,
      `sha512:${VALID_SHA256}`,
      `sha256:${'a'.repeat(63)}`,
      `sha256:${'A'.repeat(64)}`,
    ]) {
      assert.throws(
        () => parseCiFixSnapshotSha256Digest(invalid, 'digest'),
        /invalid SHA-256 digest/,
      )
    }
  })
})
