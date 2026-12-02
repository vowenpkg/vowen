import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule, {
  readEditorConfigLineLength,
} from '../../../../../../.config/oxlint-plugin/vowen/terse-lint-disable-reason/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('terse-lint-disable-reason', () => {
  it('flags lint-disable lines exceeding printWidth while allowing terse phrases', () => {
    const longDisable =
      '// oxlint-disable-next-line vowen/no-placeholders -- ' +
      'this explanation is intentionally much wider than eighty columns\n' +
      'export const x = 1\n'

    new RuleTester().run('terse-lint-disable-reason', rule, {
      valid: [
        {
          files: { '.editorconfig': 'root = true\nmax_line_length = 80\n' },
          code: '// oxlint-disable-next-line vowen/no-placeholders -- fixture\nexport const x = 1\n',
        },
        {
          // No disable-with-reason directive at all hits early return.
          code: '// oxlint-disable-next-line vowen/no-placeholders\nexport const plain = 1\n',
        },
        {
          // JSDoc continuation and backtick-quoted illustrations are ignored.
          code:
            '/**\n' +
            ' * // oxlint-disable-next-line vowen/no-placeholders -- this illustrative line is much wider than eighty columns\n' +
            ' */\n' +
            '// Example: `// oxlint-disable-next-line vowen/no-placeholders -- also illustrative and over eighty columns`\n' +
            'export const doc = 1\n',
        },
        {
          // Irreducible rule list leaves fewer than MIN_REASON_COLUMNS even with minimal reason.
          files: { '.editorconfig': 'root = true\nmax_line_length = 80\n' },
          code:
            '      // oxlint-disable-next-line vowen/very-long-rule-name-one, vowen/very-long-rule-name-two -- short\n' +
            'export const irreducible = 1\n',
        },
      ],
      invalid: [
        {
          files: { '.editorconfig': 'root = true\nmax_line_length = 80\n' },
          code: longDisable,
          errors: [{ messageId: 'longDisableReason' }],
        },
        {
          // Without .editorconfig, walks up to root, swallows ENOENT, and uses DEFAULT_PRINT_WIDTH (80).
          code: longDisable,
          errors: [{ messageId: 'longDisableReason' }],
        },
      ],
    })
  })

  it('walks ancestor directories in readEditorConfigLineLength and returns undefined at root', () => {
    const found = readEditorConfigLineLength('/a/b/c', filePath =>
      filePath === '/a/.editorconfig' ? 'max_line_length = 100\n' : undefined,
    )
    assert.equal(found, 100)

    const missing = readEditorConfigLineLength('/a/b/c', () => undefined)
    assert.equal(missing, undefined)
  })
})
