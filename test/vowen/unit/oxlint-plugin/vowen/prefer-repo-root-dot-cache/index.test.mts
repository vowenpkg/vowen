import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-repo-root-dot-cache/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-repo-root-dot-cache', () => {
  it('enforces .cache/vowen or .cache/repo ownership and rejects node_modules/.cache', () => {
    new RuleTester().run('prefer-repo-root-dot-cache', rule, {
      valid: [
        {
          code: [
            "import os from 'node:os'",
            "import path from 'node:path'",
            "export const empty = ''",
            "export const withNewline = '\\n.cache/other'",
            "export const p1 = '.cache/vowen/out'",
            "export const p2 = path.join(root, '.cache', 'repo', 'data')",
            "export const bareCache = path.join(root, '.cache')",
            "export const extIdent = path.join(userHomeDir, '.cache', 'tool')",
            "export const extMember = path.join(cfg.homeDir, '.cache', 'tool')",
            "export const extCall = path.join(os.homedir(), '.cache', 'tool')",
            "export const extBareCall = path.join(tmpdir(), '.cache', 'tool')",
            "export const extAbs = path.join('/tmp/app', '.cache', 'tool')",
            "export const notPath = buildPath(root, '.cache', 'other')",
            'export const tplValid = `.cache/vowen/${name}`',
            'export const tplRepo = `${root}/.cache/repo/item`',
            'export const tplExt = `${os.tmpdir()}/.cache/other`',
            'export const tplNewline = `.cache/other\\n${name}`',
            'export const tplOther = `hello/${name}`',
          ].join('\n'),
        },
      ],
      invalid: [
        {
          code: "export const bad = 'node_modules/.cache/vitest'\n",
          errors: [{ messageId: 'pathLiteral' }],
        },
        {
          code: "import path from 'node:path'\nexport const bad = path.join(root, 'node_modules', '.cache', 'x')\n",
          errors: [{ messageId: 'pathJoin' }],
        },
        {
          code: "import path from 'node:path'\nexport const bad = path.join(root, 'node_modules/.cache/x')\n",
          errors: [{ messageId: 'pathLiteral' }],
        },
        {
          code: "export const bad = '.cache/other/file'\n",
          errors: [{ messageId: 'unownedCache' }],
        },
        {
          code: "import path from 'node:path'\nexport const bad1 = path.resolve(root, '.cache', 'other')\nexport const bad2 = path.join(getRoot(), '.cache', 'other')\nexport const bad3 = path.join(TOOL_CACHE_DIR, 'other')\nexport const bad4 = path.join(flag ? rootA : rootB, '.cache', 'other')\n",
          errors: [
            { messageId: 'unownedCache' },
            { messageId: 'unownedCache' },
            { messageId: 'unownedCache' },
            { messageId: 'unownedCache' },
          ],
        },
        {
          code: [
            'export const t1 = `.cache/other/${name}`',
            'export const t2 = `./.cache/other/${name}`',
            'export const t3 = `${root}/.cache/other`',
            'export const t4 = `${TOOL_CACHE_DIR}/other`',
            'export const t5 = `node_modules/.cache/${name}`',
          ].join('\n'),
          errors: [
            { messageId: 'unownedCache' },
            { messageId: 'unownedCache' },
            { messageId: 'unownedCache' },
            { messageId: 'unownedCache' },
            { messageId: 'pathLiteral' },
          ],
        },
      ],
    })
  })
})
