import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-exists-sync/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-exists-sync', () => {
  it('flags fs.access/stat existence checks and custom wrappers, autofixing wrappers to existsSync', () => {
    new RuleTester().run('prefer-exists-sync', rule, {
      valid: [
        {
          code: "import { existsSync } from 'node:fs'\nexport const ok = existsSync('a.txt')\n",
        },
        {
          code: "const s = fs.statSync('a.txt')\nexport const n = s.size\n",
        },
        {
          code: "const s = fs.statSync('a.txt')\nexport const m = s['mtimeMs']\n",
        },
        {
          code: "export const directSize = fs.statSync('a.txt').size\nexport const awaitedSize = (await fs.promises.stat('a.txt')).size\n",
        },
        {
          code: "fs['statSync']('a.txt')\n",
        },
        {
          code: "// oxlint-disable-next-line vowen/prefer-exists-sync -- intentional\nfs.statSync('a.txt')\n",
        },
      ],
      invalid: [
        {
          code: "export const ok = fileExists('a.txt')\n",
          errors: [{ messageId: 'fileExists' }],
          output:
            "import { existsSync } from 'node:fs'\nexport const ok = existsSync('a.txt')\n",
        },
        {
          code: "export const both = fileExists('a.txt') && pathExists('b.txt')\n",
          errors: [{ messageId: 'fileExists' }, { messageId: 'fileExists' }],
          output: null,
        },
        {
          code: 'export const badArity = fileExists()\nexport const badSpread = pathExists(...paths)\n',
          errors: [{ messageId: 'fileExists' }, { messageId: 'fileExists' }],
          output: null,
        },
        {
          code: "const existsSync = (p: string) => p.length > 0\nexport const ok = isFile('a.txt')\nexport { existsSync }\n",
          errors: [{ messageId: 'fileExists' }],
          output: null,
        },
        {
          code: "await fs.promises.access('a.txt')\n",
          errors: [{ messageId: 'access' }],
          output: null,
        },
        {
          code: "fs.statSync('a.txt')\n",
          errors: [{ messageId: 'stat' }],
          output: null,
        },
      ],
    })
  })
})
