import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-char-code-comparison/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-char-code-comparison', () => {
  it('flags single-character string comparisons and autofixes to charCodeAt()', () => {
    new RuleTester().run('prefer-char-code-comparison', rule, {
      valid: [
        {
          code: "const s = 'abc'\nexport const ok = s.charCodeAt(0) === 97 /* 'a' */\n",
        },
        { code: "const s = 'abc'\nexport const ok = s === 'abc'\n" },
        { code: "const s = 'abc'\nexport const eq = s[0] == 'a'\n" },
        { code: "export const unbound = unknownStr[0] === 'a'\n" },
        {
          code: "const loop: any = loop\nexport const cyc = loop[0] === 'a'\n",
        },
        {
          code: "export const callRes = getStr()[0] === 'a'\n",
        },
        {
          code: "let mut = 'abc'\nmut = 'def'\nexport const m = mut[0] === 'a'\n",
        },
        {
          code: "const s = 'abc'\nexport const prop = s['length'] === 'a'\n",
        },
        {
          code: "const s = 'abc'\nexport const bad = s[0] === 'a'\n",
          filename:
            '.config/oxlint-plugin/vowen/prefer-char-code-comparison/index.mts',
        },
      ],
      invalid: [
        {
          code: "const s = 'abc'\nexport const bad = s[0] === 'a'\n",
          errors: [{ messageId: 'preferCharacterCode' }],
          output:
            "const s = 'abc'\nexport const bad = s.charCodeAt(0) === 97 /* 'a' */\n",
        },
        {
          code: "export function firstIsDash(s: string) { return s.charAt(0) === '-' }\n",
          errors: [{ messageId: 'preferCharacterCode' }],
          output:
            "export function firstIsDash(s: string) { return s.charCodeAt(0) === 45 /* '-' */ }\n",
        },
        {
          code: "export function isSlash(s: string, i: number) { return s[i] === '/' }\n",
          errors: [{ messageId: 'verifyIndex' }],
          output: null,
        },
        {
          code: "const s = 'abc'\nexport const tpl = `abc`[0] === '\\u007f'\n",
          errors: [{ messageId: 'preferCharacterCode' }],
          output:
            "const s = 'abc'\nexport const tpl = `abc`.charCodeAt(0) === 127 /* '\\u007f' */\n",
        },
        {
          code: "const s = 'abc'\nexport const seq = s.charAt((0, 1)) === '\\''\n",
          errors: [{ messageId: 'preferCharacterCode' }],
          output:
            "const s = 'abc'\nexport const seq = s.charCodeAt((0, 1)) === 39 /* \"'\" */\n",
        },
        {
          code: "const s = 'abc'\nexport const commented = s[/* idx */ 0] === 'a'\n",
          errors: [{ messageId: 'verifyIndex' }],
          output: null,
        },
      ],
    })
  })
})
