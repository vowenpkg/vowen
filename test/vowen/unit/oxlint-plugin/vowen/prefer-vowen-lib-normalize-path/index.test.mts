import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-vowen-lib-normalize-path/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-vowen-lib-normalize-path', () => {
  it('flags manual path separator rewrites and unnormalized separator checks', () => {
    new RuleTester().run('prefer-vowen-lib-normalize-path', rule, {
      valid: [
        {
          filename: 'src/files.mts',
          code: "import { normalizePath } from './normalize.mts'\nexport const p = normalizePath(raw)\nexport const hasSep = /[/\\\\]/.test(normalizePath(raw))\nexport const lf = raw.replace(/\\r\\n/g, '\\n')\n",
        },
        {
          filename: 'src/paths/normalize.mts',
          code: "export const norm = (p: string) => p.replace(/\\\\/g, '/')\n",
        },
      ],
      invalid: [
        {
          filename: 'src/files.mts',
          code: "export const norm = (p: string) => p.replace(/\\\\/g, '/')\n",
          errors: [{ messageId: 'preferNormalizePath' }],
        },
        {
          filename: 'src/files.mts',
          code: "export const norm = (p: string) => p.replaceAll('\\\\', '/')\n",
          errors: [{ messageId: 'preferNormalizePath' }],
        },
        {
          filename: 'src/files.mts',
          code: 'export const hasSep = /[/\\\\]/.test(raw)\n',
          errors: [{ messageId: 'preferNormalizePathMatch' }],
        },
      ],
    })
  })
})
