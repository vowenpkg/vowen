import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule, {
  looksLikePathPattern,
  matchSubjectOf,
  pathRegexArgumentOf,
  regexArgumentOf,
  subjectIsSettled,
} from '../../../../../../.config/oxlint-plugin/vowen/match-assertions-normalize-paths/index.mts'
import type { AstNode } from '../../../../../../.config/oxlint-plugin/lib/rule/types.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('match-assertions-normalize-paths', () => {
  it('requires path regex match assertions to normalize non-literal subjects', () => {
    new RuleTester().run('match-assertions-normalize-paths', rule, {
      valid: [
        {
          code: 'assert.match(normalizePath(actual), /scripts\\/repo\\/run\\.mts/)\n',
        },
        {
          code: 'expect(helpers.normalizePath(actual)).toMatch(/scripts\\/repo\\/run\\.mts/)\n',
        },
        {
          code: "assert.match('scripts/repo/run.mts', /scripts\\/repo\\/run\\.mts/)\n",
        },
        {
          code: 'assert.match(`scripts/repo/${name}.mts`, /scripts\\/repo\\/run\\.mts/)\n',
        },
        {
          code: 'assert.match(actual, pattern)\n',
        },
        {
          code: 'expect().toMatch(/scripts\\/repo\\/run\\.mts/)\n',
        },
        {
          code: 'assert.match(url, /https:\\/\\/example\\.com\\/foo\\.json/)\n',
        },
        {
          code: '// oxlint-disable-next-line vowen/match-normalize-paths -- POSIX fixture\nassert.match(actual, /scripts\\/repo\\/run\\.mts/)\n',
        },
      ],
      invalid: [
        {
          code: 'assert.match(actual, /scripts\\/repo\\/run\\.mts/)\n',
          errors: [{ messageId: 'banned' }],
        },
        {
          code: 'expect(actualPath).toMatch(/scripts\\/repo\\/run\\.mts/)\n',
          errors: [{ messageId: 'banned' }],
        },
      ],
    })
  })

  it('handles non-CallExpression and bare-callee AST helper edge cases', () => {
    assert.equal(looksLikePathPattern('http://example.com/a.js'), false)
    assert.equal(subjectIsSettled(undefined), true)
    assert.equal(regexArgumentOf([]), undefined)
    assert.equal(
      pathRegexArgumentOf({ type: 'Identifier' } as unknown as AstNode),
      undefined,
    )
    assert.equal(
      matchSubjectOf({ type: 'Identifier' } as unknown as AstNode),
      undefined,
    )
    const arg = { type: 'Identifier', name: 'x' } as unknown as AstNode
    assert.equal(
      matchSubjectOf({
        type: 'CallExpression',
        callee: { type: 'Identifier', name: 'match' },
        arguments: [arg],
      } as unknown as AstNode),
      arg,
    )
  })
})
