import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-map-async-callback/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-map-async-callback', () => {
  it('flags discarded array.map(async ...) statements and allows awaited or returned maps', () => {
    new RuleTester().run('no-map-async-callback', rule, {
      valid: [
        {
          code: 'const items = [1, 2]\nconst results = await Promise.all(items.map(async x => x + 1))\nexport { results }\n',
        },
        {
          code: 'const items = [1, 2]\nitems.map(x => x + 1)\n',
        },
        {
          code: 'declare const unknownObj: { map(cb: (x: number) => Promise<void>): void }\nunknownObj.map(async x => { await Promise.resolve(x) })\n',
        },
        {
          code: 'const items = [1, 2]\nitems["map"](async x => { await Promise.resolve(x) })\nitems.forEach(async x => { await Promise.resolve(x) })\nitems.map()\n',
        },
        {
          code: 'function getItems() { return [1, 2] }\ngetItems().map(async x => { await Promise.resolve(x) })\n',
        },
        {
          code: 'function run() {\n  undeclaredGlobal.map(async x => { await Promise.resolve(x) })\n}\nexport { run }\n',
        },
        {
          code: 'let items = [1, 2]\nitems = [3, 4]\nitems.map(async x => { await Promise.resolve(x) })\n',
        },
      ],
      invalid: [
        {
          code: '[1, 2].map(async x => { await Promise.resolve(x) })\n',
          errors: [{ messageId: 'discardedAsyncMap' }],
        },
        {
          code: 'const items = [1, 2]\nitems.map(async function (x) { await Promise.resolve(x) })\n',
          errors: [{ messageId: 'discardedAsyncMap' }],
        },
        {
          code: 'const items = [1, 2]\nfunction inner() {\n  items.map(async x => { await Promise.resolve(x) })\n}\nexport { inner }\n',
          errors: [{ messageId: 'discardedAsyncMap' }],
        },
      ],
    })
  })
})
