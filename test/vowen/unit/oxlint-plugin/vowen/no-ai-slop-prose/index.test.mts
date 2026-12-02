import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-ai-slop-prose/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-ai-slop-prose', () => {
  it('flags AI-slop phrases in comments and allows plain comments or ai-slop: allow', () => {
    new RuleTester().run('no-ai-slop-prose', rule, {
      valid: [
        {
          code: '// Read the config file before starting.\nexport const x = 1\n',
        },
        {
          code: '// We delve into the parser. ai-slop: allow\nexport const x = 1\n',
        },
        {
          code: '// This file is a tapestry of rules.\nexport const x = 1\n',
          filename: '.config/oxlint-plugin/vowen/no-ai-slop-prose/index.mts',
        },
      ],
      invalid: [
        {
          code: '// Let us delve into this tapestry of logic.\nexport const x = 1\n',
          errors: [{ message: 'ornamental word' }],
        },
        {
          code: '/* This stands as a testament to the parser. */\nexport const x = 1\n',
          errors: [{ message: 'importance puffery' }],
        },
      ],
    })
  })
})
