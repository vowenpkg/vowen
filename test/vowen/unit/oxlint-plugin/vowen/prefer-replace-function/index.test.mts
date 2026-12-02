import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule, {
  isDynamicReplacement,
  isFunctionReplacement,
  isLiteralReplacement,
  isStringRawTag,
} from '../../../../../../.config/oxlint-plugin/vowen/prefer-replace-function/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-replace-function', () => {
  it('flags runtime values passed as replacement strings in replace/replaceAll', () => {
    new RuleTester().run('prefer-replace-function', rule, {
      valid: [
        {
          code: "export const a = s.replace(/x/g, 'fixed')\nexport const b = s.replaceAll('a', () => runtimeVal)\nexport const c = s.replace(/x/g, `static`)\nexport const d = s.replace(/x/g, String.raw`\\$&`)\nexport const e = s.replace(/x/g, function () { return 'ok' })\nexport const f = replace('a', runtimeVal)\nexport const g = s.trim()\nexport const h = s.replace('a')\n",
        },
      ],
      invalid: [
        {
          code: 'export const out = text.replace(needle, userSupplied)\n',
          errors: [{ messageId: 'dynamicReplacement' }],
        },
        {
          code: 'export const out = text.replaceAll(needle, `${prefix}-x`)\n',
          errors: [{ messageId: 'dynamicReplacement' }],
        },
        {
          code: 'export const out = text.replace(needle, customTag`value`)\n',
          errors: [{ messageId: 'dynamicReplacement' }],
        },
      ],
    })
  })

  it('returns false from helper predicates when given undefined nodes', () => {
    assert.equal(isLiteralReplacement(undefined), false)
    assert.equal(isStringRawTag(undefined), false)
    assert.equal(isFunctionReplacement(undefined), false)
    assert.equal(isDynamicReplacement(undefined), false)
  })
})
