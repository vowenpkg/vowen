import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-handbuilt-file-url/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-handbuilt-file-url', () => {
  it('flags hand-built file:// URLs and autofixes simple template literals', () => {
    new RuleTester().run('no-handbuilt-file-url', rule, {
      valid: [
        { code: 'export const href = pathToFileURL(process.argv[1]).href\n' },
        { code: "export const sample = 'file:///tmp/example.txt'\n" },
        { code: 'export const tpl = `file:///tmp/static.txt`\n' },
        { code: 'export const url = `https://${host}`\n' },
        {
          code: "export const eq = a === b\nexport const msg = 'https://' + host\n",
        },
        {
          code: 'export const href = `file://${entryPath}`\n',
          filename: '.config/oxlint-plugin/vowen/sample/index.mts',
        },
        {
          code: '// oxlint-disable-next-line vowen/no-handbuilt-file-url -- test fixture\nexport const href = `file://${entryPath}`\n',
        },
        {
          code: "// oxlint-disable-next-line vowen/no-handbuilt-file-url -- test fixture\nexport const href = 'file://' + entryPath\n",
        },
      ],
      invalid: [
        {
          code: 'export const href = `file://${entryPath}`\n',
          errors: [{ messageId: 'handbuiltFileUrl' }],
          output: 'export const href = pathToFileURL(entryPath).href\n',
        },
        {
          code: 'export const href = `file:///${entryPath}`\n',
          errors: [{ messageId: 'handbuiltFileUrl' }],
          output: null,
        },
        {
          code: "export const href = 'file://' + entryPath\n",
          errors: [{ messageId: 'handbuiltFileUrl' }],
          output: null,
        },
      ],
    })
  })
})
