import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule, {
  markerDistanceToCode,
} from '../../../../../../.config/oxlint-plugin/vowen/no-malformed-bypass-marker/index.mts'
import { RuleTester } from '../../shared/rule-tester.mts'

describe('no-malformed-bypass-marker', () => {
  it('flags reasonless disable directives and trailing next-line directives', () => {
    new RuleTester().run('no-malformed-bypass-marker', rule, {
      valid: [
        {
          code: '// oxlint-disable-next-line eslint/no-console -- debug output\nconsole.log(1)\n',
        },
        {
          code: 'console.log(1) // oxlint-disable-line eslint/no-console -- debug\n',
        },
        {
          code: '// oxlint-disable-next-line eslint/no-console -- debug\n// extra context\n\nconsole.log(1)\n',
        },
        {
          code: '// oxlint-disable-next-line eslint/no-console -- trailing comment only\n',
        },
        {
          code: '/** oxlint-disable-next-line eslint/no-console */\nconsole.log(1)\n',
        },
        {
          code: '// plain comment\nconsole.log(1)\n',
        },
        {
          code: '// oxlint-disable-next-line vowen/no-malformed-bypass-marker -- intentional test\n// oxlint-disable-next-line eslint/no-console\nconsole.log(1)\n',
        },
      ],
      invalid: [
        {
          code: '// oxlint-disable-next-line eslint/no-console\nconsole.log(1)\n',
          errors: [{ messageId: 'missingDisableReason' }],
          output: null,
        },
        {
          code: '// CLI output intentionally logs to stdout.\n// oxlint-disable-next-line eslint/no-console\nconsole.log(1)\n',
          errors: [{ messageId: 'missingDisableReason' }],
          output:
            '// oxlint-disable-next-line eslint/no-console -- CLI output intentionally logs to stdout.\nconsole.log(1)\n',
        },
        {
          code: '  // Legacy protocol needs raw console.\n  // oxlint-disable-next-line eslint/no-console --\n  console.log(1)\n',
          errors: [{ messageId: 'missingDisableReason' }],
          output:
            '  // oxlint-disable-next-line eslint/no-console -- Legacy protocol needs raw console.\n  console.log(1)\n',
        },
        {
          code: '// oxlint-disable-next-line vowen/other -- ok\n// oxlint-disable-next-line eslint/no-console\nconsole.log(1)\n',
          errors: [{ messageId: 'missingDisableReason' }],
          output: null,
        },
        {
          code: 'console.log(0) // oxlint-disable-line eslint/no-console\n',
          errors: [{ messageId: 'missingDisableReason' }],
          output: null,
        },
        {
          code: '// explanation above code\nconsole.log(0) // oxlint-disable-line eslint/no-console\n',
          errors: [{ messageId: 'missingDisableReason' }],
          output: null,
        },
        {
          code: 'const x = 1\n// oxlint-disable-next-line eslint/no-console\nconsole.log(x)\n',
          errors: [{ messageId: 'missingDisableReason' }],
          output: null,
        },
        {
          code: '/* oxlint-disable-next-line eslint/no-console */\nconsole.log(1)\n',
          errors: [{ messageId: 'missingDisableReason' }],
          output: null,
        },
        {
          // Preceding TypeScript or coverage directives must never be folded.
          code: '// @ts-expect-error legacy typing\n// oxlint-disable-next-line eslint/no-console\nconsole.log(1)\n',
          errors: [{ messageId: 'missingDisableReason' }],
          output: null,
        },
        {
          // Preceding decorative divider with no words must not be folded.
          code: '// ───────\n// oxlint-disable-next-line eslint/no-console\nconsole.log(1)\n',
          errors: [{ messageId: 'missingDisableReason' }],
          output: null,
        },
        {
          code: 'console.log(1) // oxlint-disable-next-line eslint/no-console -- debug\n',
          errors: [{ messageId: 'preferMarkerAbove' }],
          output:
            '// oxlint-disable-next-line eslint/no-console -- debug\nconsole.log(1)\n',
        },
        {
          code: '  console.log(1)   // oxlint-disable-next-line eslint/no-console -- indented\n',
          errors: [{ messageId: 'preferMarkerAbove' }],
          output:
            '  // oxlint-disable-next-line eslint/no-console -- indented\n  console.log(1)\n',
        },
      ],
    })
  })

  it('handles comments without location metadata or offsets', () => {
    assert.equal(markerDistanceToCode(['console.log(1)'], {} as never), 0)

    const reported: Array<{ messageId: string; hasFix: boolean }> = []
    const text =
      'console.log(1) // oxlint-disable-next-line eslint/no-console -- debug\n// oxlint-disable-next-line eslint/no-console'
    const listener = rule.create({
      sourceCode: {
        text,
        getText: () => text,
        getAllComments: () => [
          {
            type: 'Line',
            value: ' oxlint-disable-next-line eslint/no-console -- debug',
            loc: { start: { line: 1 } },
          },
          {
            type: 'Line',
            value: ' oxlint-disable-next-line eslint/no-console',
            loc: { start: { line: 2 } },
          },
        ],
      },
      report: (entry: { messageId: string; fix?: unknown }) => {
        reported.push({
          messageId: entry.messageId,
          hasFix: typeof entry.fix === 'function',
        })
      },
    } as never)
    listener.Program?.({ type: 'Program' } as never)
    assert.deepEqual(reported, [
      { messageId: 'preferMarkerAbove', hasFix: false },
      { messageId: 'missingDisableReason', hasFix: false },
    ])
  })
})
