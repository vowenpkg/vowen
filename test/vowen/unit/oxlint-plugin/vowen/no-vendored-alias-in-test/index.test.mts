import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule, {
  findRepoRoot,
  readVendoredAliases,
} from '../../../../../../.config/oxlint-plugin/vowen/no-vendored-alias-in-test/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-vendored-alias-in-test', () => {
  it('flags vendored package alias imports in tests and rewrites them to src/external/', () => {
    const tsconfig = JSON.stringify({
      compilerOptions: {
        paths: {
          'tar-fs': ['./src/external/tar-fs.js'],
          'sub-pkg': ['packages/foo/src/external/sub-pkg.js'],
          bad: 'not-an-array',
          mixed: [123, './src/other.js'],
        },
      },
    })
    new RuleTester().run('no-vendored-alias-in-test', rule, {
      valid: [
        {
          code: "import tar from '../src/external/tar-fs.js'\nexport { tar }\n",
          filename: 'test/pack.test.mts',
          files: {
            '../.config/repo/tsconfig.check.json': tsconfig,
          },
        },
        {
          code: "import tar from 'tar-fs'\nexport { tar }\n",
          filename: 'src/pack.mts',
          files: {
            '../.config/repo/tsconfig.check.json': tsconfig,
          },
        },
        {
          code: "import tar from 'tar-fs'\nexport { tar }\n",
          filename: 'test/no-config.test.mts',
        },
        {
          code: "import tar from 'tar-fs'\nexport { tar }\n",
          filename: 'test/invalid-json.test.mts',
          files: {
            '../.config/repo/tsconfig.check.json': '{ invalid json',
          },
        },
        {
          code: "import tar from 'tar-fs'\nexport { tar }\n",
          filename: 'test/empty-paths.test.mts',
          files: {
            '../.config/repo/tsconfig.check.json': '{}',
          },
        },
        {
          code: "import fs from 'node:fs'\nexport { fs }\n",
          filename: 'test/std.test.mts',
          files: {
            '../.config/repo/tsconfig.check.json': tsconfig,
          },
        },
      ],
      invalid: [
        {
          code: "import tar from 'tar-fs'\nexport { tar }\n",
          filename: 'test/pack.test.mts',
          files: {
            '../.config/repo/tsconfig.check.json': tsconfig,
          },
          errors: [{ messageId: 'vendoredAlias' }],
          output:
            "import tar from '../src/external/tar-fs.js'\nexport { tar }\n",
        },
        {
          code: "import sub from 'sub-pkg'\nexport { sub }\n",
          filename: 'pack.test.mts',
          files: {
            '.config/repo/tsconfig.check.json': tsconfig,
          },
          errors: [{ messageId: 'vendoredAlias' }],
          output:
            "import sub from './src/external/sub-pkg.js'\nexport { sub }\n",
        },
      ],
    })
  })

  it('returns empty aliases when tsconfig does not exist and undefined when repo root is absent', () => {
    assert.equal(findRepoRoot(''), undefined)
    assert.equal(readVendoredAliases('/nonexistent-vowen-repo-root').size, 0)
  })
})
