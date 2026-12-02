import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-placeholders/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-placeholders', () => {
  it('flags placeholder comments, placeholder error throws, and stub/empty bodies', () => {
    new RuleTester().run('no-placeholders', rule, {
      valid: [
        {
          code: '// Finish this helper.\nexport function add(a: number, b: number) { return a + b }\n',
        },
        { code: '/** @noop */\nexport function noop() {}\n' },
        {
          code: '/** @noop */\nfunction noopDecl() {\n  return\n}\n/** @noop */\nconst noopArrow = () => {\n  return undefined\n}\nexport { noopArrow, noopDecl }\n',
        },
        {
          code: '// regular comment\nexport const exprArrow = () => 1\nexport function plain() {}\nexport function bare() { return }\n',
        },
        { code: "export const marker = 'TODO'\n" },
        {
          code: "export function fail(msg: string) {\n  if (!msg) throw 'missing'\n  if (msg === 'a') throw new CustomError('stub')\n  if (msg === 'b') throw new Error()\n  if (msg === 'c') throw new Error(msg)\n  if (msg === 'd') throw new Error(`bad ${msg}`)\n  throw new Error('real failure')\n}\n",
        },
      ],
      invalid: [
        {
          code: '// TODO: implement caching\nexport const x = 1\n',
          errors: [{ messageId: 'commentMarker' }],
        },
        {
          code: "export function parse() { throw new Error('not implemented') }\n",
          errors: [{ messageId: 'throwPlaceholder' }],
        },
        {
          code: 'export function parseTmpl() { throw new Error(`not implemented`) }\n',
          errors: [{ messageId: 'throwPlaceholder' }],
        },
        {
          code: 'export function handler() {\n  // placeholder\n}\n',
          errors: [{ messageId: 'emptyBody' }],
        },
        {
          code: 'export function stubbed() {\n  // stub\n  return undefined\n}\n',
          errors: [{ messageId: 'stubBody' }],
        },
        {
          code: 'export function stubNull() {\n  // placeholder\n  return null\n}\n',
          errors: [{ messageId: 'stubBody' }],
        },
        {
          code: 'export const fnStub = () => {\n  // placeholder\n}\n',
          errors: [{ messageId: 'emptyBody' }],
        },
        {
          code: 'export const obj = {\n  propStub: () => {\n    // placeholder\n  },\n}\n',
          errors: [{ messageId: 'emptyBody' }],
        },
        {
          code: 'export class Box {\n  methodStub() {\n    // placeholder\n  }\n}\n',
          errors: [{ messageId: 'emptyBody' }],
        },
        {
          code: 'export const wrapped = [1].map(() => {\n  // placeholder\n})\n',
          errors: [{ messageId: 'emptyBody' }],
        },
      ],
    })
  })
})
