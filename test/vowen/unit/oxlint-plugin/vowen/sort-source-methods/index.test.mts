import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule, {
  isTypeOnlyStatement,
} from '../../../../../../.config/oxlint-plugin/vowen/sort-source-methods/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('sort-source-methods', () => {
  it('orders top-level private functions, exported functions, and main() last', () => {
    new RuleTester().run('sort-source-methods', rule, {
      valid: [
        {
          code: 'function helperA() {}\nfunction helperB() {}\nexport function apiAlpha() {}\nexport function apiBeta() {}\nfunction main() {}\nvoid helperA\nvoid helperB\nvoid main\n',
        },
        {
          code: '// oxlint-disable-next-line vowen/sort-source-methods -- ordered by pipeline stage\nexport function stageOne() {}\nfunction stepTwo() {}\nvoid stepTwo\n',
        },
        {
          // @lockstep-mirror exemption skips the rule entirely.
          code: '// @lockstep-mirror packages/core/src/lib/yoga.ts @ 0c8c4f7cff2927e3df63a9757a45eff9a343611c\nexport function stageOne() {}\nfunction stepTwo() {}\nvoid stepTwo\n',
        },
        {
          // Anonymous default exports are ignored; single named function is valid.
          code: 'export default function () {}\nfunction onlyNamed() {}\nvoid onlyNamed\n',
        },
      ],
      invalid: [
        {
          code: 'function zeta() {}\nfunction alpha() {}\nvoid alpha\nvoid zeta\n',
          errors: [{ messageId: 'alphaOutOfOrder' }],
          output:
            'function alpha() {}\n\nfunction zeta() {}\nvoid alpha\nvoid zeta\n',
        },
        {
          code: 'function main() {}\nexport function pub() {}\nvoid main\n',
          errors: [{ messageId: 'entrypointOutOfOrder' }],
          output: 'export function pub() {}\n\nfunction main() {}\nvoid main\n',
        },
        {
          // Visibility group violation (private after export) + default export fn.
          code: 'export default function pubDefault() {}\nfunction priv() {}\nvoid priv\n',
          errors: [{ messageId: 'groupOutOfOrder' }],
          output:
            'function priv() {}\n\nexport default function pubDefault() {}\nvoid priv\n',
        },
        {
          // Multiple violations: only the first receives the autofix.
          code: 'function charlie() {}\nfunction bravo() {}\nfunction alpha() {}\nvoid alpha\nvoid bravo\nvoid charlie\n',
          errors: [
            { messageId: 'alphaOutOfOrder' },
            { messageId: 'alphaOutOfOrder' },
          ],
          output:
            'function alpha() {}\n\nfunction bravo() {}\n\nfunction charlie() {}\nvoid alpha\nvoid bravo\nvoid charlie\n',
        },
        {
          // Leading/trailing comments (both contiguous and blank-line-separated)
          // and type-only statements travel with their functions.
          code:
            '// Free-standing file note.\n\n' +
            '// Zeta doc\n' +
            'function zeta() {} // zeta end\n\n' +
            'interface AlphaOpts { a: number }\n' +
            'export type AlphaAlias = string\n' +
            'export interface SharedIfc { b: number }\n' +
            'type LocalType = number\n' +
            'export type { LocalType }\n' +
            '// Alpha doc\n' +
            'function alpha(o: AlphaOpts): AlphaAlias { return String(o.a) }\n\n' +
            '// Free-standing trailing note\n' +
            'void alpha\nvoid zeta\n',
          errors: [{ messageId: 'alphaOutOfOrder' }],
          output:
            '// Free-standing file note.\n\n' +
            'interface AlphaOpts { a: number }\n' +
            'export type AlphaAlias = string\n' +
            'export interface SharedIfc { b: number }\n' +
            'type LocalType = number\n' +
            'export type { LocalType }\n' +
            '// Alpha doc\n' +
            'function alpha(o: AlphaOpts): AlphaAlias { return String(o.a) }\n\n' +
            '// Zeta doc\n' +
            'function zeta() {} // zeta end\n\n' +
            '// Free-standing trailing note\n' +
            'void alpha\nvoid zeta\n',
        },
        {
          // Sandwiched runtime statement prevents autofix, reports without fix.
          code: 'export function pub() {}\nconst sideEffect = 1\nfunction priv() {}\nvoid sideEffect\nvoid priv\n',
          errors: [{ messageId: 'groupOutOfOrder' }],
          output: null,
        },
        {
          // Duplicate entrypoint name in non-strict script triggers positional
          // entrypointOutOfOrder while sorted order already matches source order.
          filename: 'dup-main.js',
          code: 'function main() {}\nfunction main() {}\nvoid main\n',
          errors: [{ messageId: 'entrypointOutOfOrder' }],
          output: null,
        },
      ],
    })
  })

  it('handles nullish node in isTypeOnlyStatement', () => {
    assert.equal(isTypeOnlyStatement(undefined as never), false)
  })
})
