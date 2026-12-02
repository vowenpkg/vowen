import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-top-level-await/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-top-level-await', () => {
  it('flags module-scope await and for-await statements', () => {
    new RuleTester().run('no-top-level-await', rule, {
      valid: [
        { code: 'export async function main() { await Promise.resolve(1) }\n' },
        {
          code: 'export async function readAll(stream: AsyncIterable<number>) { for await (const item of stream) { console.log(item) } }\n',
        },
        {
          code: 'export function syncLoop(items: number[]) { for (const item of items) { console.log(item) } }\n',
        },
        {
          code: '// oxlint-disable-next-line vowen/no-top-level-await -- entrypoint\nawait Promise.resolve(1)\n',
        },
        {
          code: '// oxlint-disable-next-line vowen/no-top-level-await -- entrypoint\nfor await (const item of stream) { console.log(item) }\nexport {}\n',
          filename: 'mod.mts',
        },
      ],
      invalid: [
        {
          code: 'await Promise.resolve(1)\nexport {}\n',
          filename: 'mod.mts',
          errors: [{ messageId: 'banned' }],
        },
        {
          code: 'for await (const item of stream) { console.log(item) }\nexport {}\n',
          filename: 'mod.mts',
          errors: [{ messageId: 'banned' }],
        },
      ],
    })
  })
})
