import { strict as assert } from 'node:assert'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-lib-versions-over-semver/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-lib-versions-over-semver', () => {
  it('flags runtime semver imports outside src/external/ while allowing type imports', () => {
    new RuleTester().run('prefer-lib-versions-over-semver', rule, {
      valid: [
        {
          code: "import type { SemVer } from 'semver'\nexport type V = SemVer\n",
        },
        {
          code: "import path from 'node:path'\nimport x from 'my-semver'\nexport { path, x }\n",
        },
        {
          code: "import semver from 'semver'\nexport { semver }\n",
          filename: 'src/external/semver.mts',
        },
        {
          code: "// oxlint-disable-next-line vowen/prefer-lib-versions-over-semver -- range intersection\nimport semver from 'semver'\nexport { semver }\n",
        },
      ],
      invalid: [
        {
          code: "import semver from 'semver'\nexport { semver }\n",
          errors: [{ messageId: 'banned' }],
        },
        {
          code: "import satisfies from 'semver/functions/satisfies.js'\nexport { satisfies }\n",
          errors: [{ messageId: 'banned' }],
        },
      ],
    })
  })

  it('ignores ImportDeclaration nodes with non-string-literal source', () => {
    let reported = 0
    const context = {
      sourceCode: { getText: () => '' },
      getFilename: () => 'src/foo.mts',
      report: () => {
        reported += 1
      },
    }
    const listeners = rule.create(
      context as unknown as Parameters<typeof rule.create>[0],
    )
    listeners.ImportDeclaration({
      type: 'ImportDeclaration',
      source: { type: 'TemplateLiteral' },
    } as unknown as Parameters<typeof listeners.ImportDeclaration>[0])
    assert.equal(reported, 0)
  })
})
