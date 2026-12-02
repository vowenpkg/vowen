import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-src-import-in-test-expect/index.mts'
import type {
  AstNode,
  RuleContext,
} from '../../../../../../.config/oxlint-plugin/lib/rule/types.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-src-import-in-test-expect', () => {
  it('flags src/-imported helpers used inside expect() matcher arguments', () => {
    new RuleTester().run('no-src-import-in-test-expect', rule, {
      valid: [
        {
          code: "import { normalizePath } from '../../../src/paths.mts'\nexpect(normalizePath('a\\\\b')).toBe('a/b')\n",
          filename: 'sample.test.mts',
        },
        {
          code: "import { MyError } from '../../../src/errors.mts'\nexpect(() => { throw new MyError('x') }).toThrow(MyError)\n",
          filename: 'sample.test.mts',
        },
        {
          code: "import { normalizePath } from '../../../src/paths.mts'\nexpect(result.path).toBe(normalizePath('a/b'))\n",
          filename: 'sample.mts',
        },
        {
          code: "import { other } from './other.mts'\nexpect(result.path).toBe(other('a/b'))\n",
          filename: 'sample.test.mts',
        },
        {
          code: "import { MyClass } from '../../../src/my-class.mts'\nexpect(result).toBe(MyClass.prototype)\n",
          filename: 'sample.test.mts',
        },
        {
          code: "import { helper } from '../../../src/helper.mts'\nexpect(result).toBe(other.helper)\n",
          filename: 'sample.test.mts',
        },
        {
          code: "import { helper } from '../../../src/helper.mts'\nexpect(result).toEqual({ helper: 1 })\n",
          filename: 'sample.test.mts',
        },
        {
          code: "import { helper } from '../../../src/helper.mts'\nexport const res = ((x: unknown) => x)(helper())\n",
          filename: 'sample.test.mts',
        },
      ],
      invalid: [
        {
          code: "import { normalizePath } from '../../../src/paths.mts'\nexpect(result.path).toBe(normalizePath('a/b'))\n",
          filename: 'sample.test.mts',
          errors: [{ messageId: 'srcToolInExpect' }],
        },
        {
          code: "import { normalizePath } from '../../../src/paths.mts'\nexpect(result.path)['toBe'](normalizePath('a/b'))\n",
          filename: 'sample.test.mts',
          errors: [{ messageId: 'srcToolInExpect' }],
        },
      ],
    })
  })

  it('handles CallExpression with missing callee in synthetic AST', () => {
    const reported: unknown[] = []
    const visitors = rule.create({
      filename: 'sample.test.mts',
      sourceCode: {
        visitorKeys: {
          Program: ['body'],
          CallExpression: [],
        },
      },
      report(arg: unknown) {
        reported.push(arg)
      },
    } as unknown as RuleContext)

    const program = {
      type: 'Program',
      range: [0, 1],
      body: [
        {
          type: 'ImportDeclaration',
          source: { type: 'Literal', value: '../src/helper.mts' },
          specifiers: [{ local: { type: 'Identifier', name: 'helper' } }],
        },
        {
          type: 'CallExpression',
          range: [0, 1],
          arguments: [],
        },
      ],
    }

    assert.doesNotThrow(() => {
      visitors.Program?.(program as unknown as AstNode<'Program'>)
    })
    assert.equal(reported.length, 0)
  })
})
