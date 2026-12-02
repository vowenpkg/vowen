import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-windows-test-helpers/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

const HELPER_DIR_FILES = {
  'test/vowen/_shared/lib/.keep': '',
}

describe('prefer-windows-test-helpers', () => {
  it('flags small sleeps, skipIf(isWin32), and long timeouts when _shared/lib exists', () => {
    new RuleTester().run('prefer-windows-test-helpers', rule, {
      valid: [
        {
          filename: 'sample.test.mts',
          files: HELPER_DIR_FILES,
          code: [
            'setTimeout(() => {}, 300)',
            'setTimeout(() => {}, 0)',
            "itUnixOnly('works on unix', () => {})",
            "it.skipIf(isLinux())('linux only', () => {})",
            "other.skipIf(isWin32())('other', () => {})",
            "it('fast', () => {}, 1000)",
            "it('no timeout', () => {})",
            '// oxlint-disable-next-line vowen/prefer-windows-test-helpers -- waived above',
            'setTimeout(() => {}, 25)',
            'setTimeout(() => {}, 25) // oxlint-disable-line vowen/prefer-windows-test-helpers -- waived inline',
            '',
          ].join('\n'),
        },
        {
          filename: 'plain.mts',
          files: HELPER_DIR_FILES,
          code: 'setTimeout(() => {}, 50)\n',
        },
        {
          filename: 'no-helpers-first.test.mts',
          code: 'setTimeout(() => {}, 50)\n',
        },
        {
          filename: 'no-helpers-second.test.mts',
          code: 'setTimeout(() => {}, 50)\n',
        },
      ],
      invalid: [
        {
          filename: 'sample.test.mts',
          files: HELPER_DIR_FILES,
          code: 'setTimeout(() => {}, 50)\n',
          errors: [{ messageId: 'smallSleep' }],
        },
        {
          filename: 'sample.test.mts',
          files: HELPER_DIR_FILES,
          code: "it.skipIf(isWin32())('unix only', () => {})\n",
          errors: [{ messageId: 'skipIfWindows' }],
        },
        {
          filename: 'sample.test.mts',
          files: HELPER_DIR_FILES,
          code: "describe.skipIf(!isWin32)('win only', () => {})\n",
          errors: [{ messageId: 'skipIfNotWindows' }],
        },
        {
          filename: 'sample.test.mts',
          files: HELPER_DIR_FILES,
          code: "test('slow test', () => {}, 5000)\n",
          errors: [{ messageId: 'longTimeout' }],
        },
      ],
    })
  })

  it('handles context fallbacks and missing callee safely', () => {
    const reports: unknown[] = []
    const visitor = rule.create({
      filename: new URL('./index.test.mts', import.meta.url).pathname,
      sourceCode: { lines: undefined },
      report(arg: unknown) {
        reports.push(arg)
      },
    } as never)

    visitor.CallExpression?.({ arguments: [] } as never)
    assert.equal(reports.length, 0)

    const emptyNameVisitor = rule.create({
      sourceCode: { lines: [] },
      report() {},
    } as never)
    assert.deepEqual(emptyNameVisitor, {})
  })
})
