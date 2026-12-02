import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule, {
  rewriteAsides,
} from '../../../../../../.config/oxlint-plugin/vowen/no-parenthetical-aside/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-parenthetical-aside', () => {
  it('flags prose parenthetical clauses in comments and skips code/qualifiers', () => {
    new RuleTester().run('no-parenthetical-aside', rule, {
      valid: [
        {
          code: '// Tuple arguments (a, b) and short qualifiers (all OSes) stay.\nexport const x = 1\n',
        },
        {
          code: '// Call probe(toolsFile, keys) and note (when a body is present).\nexport const x = 1\n',
        },
        {
          code: '// See (see docs/readme.md) or `(this stays inside backticks)`.\nexport const x = 1\n',
        },
        {
          code: '// Single (word) and code (a = b and c d) and shout (use API key for auth).\nexport const x = 1\n',
        },
        {
          code: '// Keyword if (some condition holds true) and backtick `code (stays inside backticks here) end`.\nexport const x = 1\n',
        },
        {
          code: '// Hyphen (some hyphen-word is here) and proper (Linux is used here).\nexport const x = 1\n',
        },
      ],
      invalid: [
        {
          code: '// Copy the manifest (this also copies the files) into dist.\nexport const x = 1\n',
          errors: [{ messageId: 'parentheticalAside' }],
        },
        {
          code: '/* Check the target (matches the sibling tests) first. */\nexport const x = 1\n',
          errors: [{ messageId: 'parentheticalAside' }],
        },
      ],
    })
  })

  it('rewrites prose parenthetical asides cleanly with rewriteAsides', () => {
    assert.equal(
      rewriteAsides('Copy (this also copies the files) now'),
      'Copy, this also copies the files, now',
    )
    assert.equal(
      rewriteAsides('(this also copies the files).'),
      'this also copies the files.',
    )
    assert.equal(
      rewriteAsides('Copy (this also copies the files)'),
      'Copy, this also copies the files',
    )
    assert.equal(
      rewriteAsides('Copy (this also copies the files)\nnext'),
      'Copy, this also copies the files\nnext',
    )
    assert.equal(
      rewriteAsides('Copy (this also copies the files) - ok'),
      'Copy, this also copies the files - ok',
    )
    assert.equal(
      rewriteAsides('Copy (this also copies the files)-ok'),
      'Copy, this also copies the files -ok',
    )
    assert.equal(
      rewriteAsides('Copy (this also copies the files) }'),
      'Copy, this also copies the files }',
    )
    assert.equal(
      rewriteAsides('Keep (a, b) untouched'),
      'Keep (a, b) untouched',
    )
  })
})
