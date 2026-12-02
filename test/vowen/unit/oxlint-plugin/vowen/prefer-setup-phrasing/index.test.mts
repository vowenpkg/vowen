import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-setup-phrasing/index.mts'
import type {
  AstNode,
  RuleContext,
} from '../../../../../../.config/oxlint-plugin/lib/rule/types.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-setup-phrasing', () => {
  it('renames leading prime/seed function names to setup while preserving non-setup senses and nouns', () => {
    new RuleTester().run('prefer-setup-phrasing', rule, {
      valid: [
        {
          code: [
            'export function setupRoster() {}',
            'export function primeFactors(n: number) { return n }',
            'export const seedPath = "/tmp"',
            'export default function () {}',
            'export const res = obj.primeRoster()',
          ].join('\n'),
        },
      ],
      invalid: [
        {
          code: 'function primeRoster() {}\nprimeRoster()\n',
          errors: [{ messageId: 'preferSetup' }, { messageId: 'preferSetup' }],
          output: 'function setupRoster() {}\nsetupRoster()\n',
        },
        {
          code: 'const seedDb = () => {}\nexport { seedDb }\n',
          errors: [{ messageId: 'preferSetup' }],
          output: 'const setupDb = () => {}\nexport { seedDb }\n',
        },
        {
          code: 'function PrimeRoster() {}\nfunction SEED_DB() {}\nPrimeRoster()\nSEED_DB()\n',
          errors: [
            { messageId: 'preferSetup' },
            { messageId: 'preferSetup' },
            { messageId: 'preferSetup' },
            { messageId: 'preferSetup' },
          ],
          output:
            'function SetupRoster() {}\nfunction SETUP_DB() {}\nSetupRoster()\nSETUP_DB()\n',
        },
      ],
    })
  })

  it('ignores Identifier nodes without a string name', () => {
    const reported: unknown[] = []
    const visitors = rule.create({
      report: (arg: unknown) => {
        reported.push(arg)
      },
    } as unknown as RuleContext)

    visitors.FunctionDeclaration({
      type: 'FunctionDeclaration',
      id: { type: 'Identifier', name: undefined },
    } as unknown as AstNode<'FunctionDeclaration'>)

    assert.equal(reported.length, 0)
  })
})
