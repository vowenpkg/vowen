import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule, {
  isSliceBorrowSource,
} from '../../../../../../.config/oxlint-plugin/vowen/prefer-array-from/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-array-from', () => {
  it('flags borrowed Array.prototype.slice.call(x) and [].slice.call(x) and rewrites to Array.from(x)', () => {
    new RuleTester().run('prefer-array-from', rule, {
      valid: [
        { code: 'export const list = Array.from(items)\n' },
        { code: 'export const sub = Array.prototype.slice.call(items, 1)\n' },
        {
          code: '// oxlint-disable-next-line vowen/prefer-array-from -- benchmark\nexport const list = Array.prototype.slice.call(items)\n',
        },
        { code: 'export const direct = foo(items)\n' },
        {
          code: "export const comp = Array.prototype['slice'].call(items)\n",
        },
        { code: 'export const mapped = Array.prototype.map.call(items)\n' },
        { code: 'export const otherProto = Foo.prototype.slice.call(items)\n' },
        { code: 'export const nonProto = Array.other.slice.call(items)\n' },
        { code: 'export const nonEmpty = [1].slice.call(items)\n' },
        {
          code: 'export const list = Array.prototype.slice.call(items)\n',
          filename: '.config/oxlint-plugin/vowen/prefer-array-from/index.mts',
        },
      ],
      invalid: [
        {
          code: 'export const list = Array.prototype.slice.call(items)\n',
          errors: [{ messageId: 'borrowedSlice' }],
          output: 'export const list = Array.from(items)\n',
        },
        {
          code: 'export const list = [].slice.call(items)\n',
          errors: [{ messageId: 'borrowedSlice' }],
          output: 'export const list = Array.from(items)\n',
        },
      ],
    })
  })

  it('returns false from isSliceBorrowSource when node is undefined', () => {
    assert.equal(isSliceBorrowSource(undefined), false)
  })
})
