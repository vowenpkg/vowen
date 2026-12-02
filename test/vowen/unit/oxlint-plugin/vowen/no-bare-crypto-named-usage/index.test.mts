import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule, {
  collectDeclaredNames,
} from '../../../../../../.config/oxlint-plugin/vowen/no-bare-crypto-named-usage/index.mts'
import type {
  AstNode,
  RuleContext,
} from '../../../../../../.config/oxlint-plugin/lib/rule/types.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-bare-crypto-named-usage', () => {
  it('flags bare node:crypto named usages when default crypto is imported and autofixes them', () => {
    new RuleTester().run('no-bare-crypto-named-usage', rule, {
      valid: [
        {
          code: "import crypto from 'node:crypto'\nexport const h = crypto.createHash('sha256')\n",
        },
        {
          code: "import { createHash } from 'node:crypto'\nexport const h = createHash('sha256')\n",
        },
        {
          code: "import crypto from 'node:crypto'\nexport function run() { const hash = crypto.createHash('sha256'); return hash.digest('hex') }\n",
        },
        {
          code: "import crypto from 'node:crypto'\nexport const obj = { hash: 'abc', sign: true }\n",
        },
        {
          code: "import fs from 'node:fs'\nimport crypto from 'node:crypto'\nimport { hash } from './other.mjs'\nconst { randomBytes, hkdf: myHkdf } = obj\nconst [createHash] = arr\nexport function fn(sign: string, pbkdf2 = 1, ...scrypt: number[]) {\n  return [fs, randomBytes, myHkdf, createHash, sign, pbkdf2, scrypt]\n}\n",
        },
        {
          code: "import crypto from 'node:crypto'\nexport function hash() { return 1 }\nclass verify {}\ninterface Iface { hash: string; sign(): void }\nenum Kind { verify = 1 }\nclass Box { randomBytes = 1; createHmac() {} }\nexport const used = [hash(), verify, Box]\n",
        },
      ],
      invalid: [
        {
          code: "import crypto from 'node:crypto'\nexport const h = createHash('sha256')\n",
          errors: [{ messageId: 'bareNamed' }],
          output:
            "import crypto from 'node:crypto'\nexport const h = crypto.createHash('sha256')\n",
        },
        {
          code: "import crypto from 'node:crypto'\nexport const id = randomUUID()\n",
          errors: [{ messageId: 'bareNamed' }],
          output:
            "import crypto from 'node:crypto'\nexport const id = crypto.randomUUID()\n",
        },
        {
          code: "import crypto from 'node:crypto'\nexport function make(x: string) { return createHmac('sha256', x) }\n",
          errors: [{ messageId: 'bareNamed' }],
          output:
            "import crypto from 'node:crypto'\nexport function make(x: string) { return crypto.createHmac('sha256', x) }\n",
        },
      ],
    })
  })

  it('handles defensive AST edge cases in helpers and parentless identifiers', () => {
    const out = new Set<string>()
    collectDeclaredNames(undefined, out)
    assert.equal(out.size, 0)

    let reported = 0
    const listeners = rule.create({
      report() {
        reported += 1
      },
    } as unknown as RuleContext)
    listeners.ImportDeclaration?.({
      type: 'ImportDeclaration',
      source: { value: 'node:crypto' },
      specifiers: [
        { type: 'ImportDefaultSpecifier', local: { name: 'crypto' } },
      ],
    } as unknown as AstNode<'ImportDeclaration'>)
    listeners.Identifier?.({
      type: 'Identifier',
      name: 'createHash',
    } as unknown as AstNode<'Identifier'>)
    assert.equal(reported, 0)
  })
})
