import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import { vowenSourceSpecifier } from '../../../../../../.config/oxlint-plugin/shared/inject-import.mts'
import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-vowen-lib-normalize-path/index.mts'
import { RuleTester } from '../../shared/rule-tester.mts'

describe('prefer-vowen-lib-normalize-path', () => {
  it('flags manual path separator rewrites and unnormalized separator checks', () => {
    const expectedSpecifier = vowenSourceSpecifier(
      path.join(os.tmpdir(), 'dummy', 'cases', 'invalid-0', 'src', 'files.mts'),
      '.vowen/scripts/paths/normalize.mts',
    )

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
          output: `import { normalizePath } from '${expectedSpecifier}'\nexport const norm = (p: string) => normalizePath(p)\n`,
          errors: [{ messageId: 'preferNormalizePath' }],
        },
        {
          filename: 'src/files.mts',
          code: "export const norm = (p: string) => p.replace(/[\\\\/]/g, '/')\n",
          output: `import { normalizePath } from '${expectedSpecifier}'\nexport const norm = (p: string) => normalizePath(p)\n`,
          errors: [{ messageId: 'preferNormalizePath' }],
        },
        {
          filename: 'src/files.mts',
          code: "export const norm = (p: string) => p.replaceAll('\\\\', '/')\n",
          output: `import { normalizePath } from '${expectedSpecifier}'\nexport const norm = (p: string) => normalizePath(p)\n`,
          errors: [{ messageId: 'preferNormalizePath' }],
        },
        {
          filename: 'src/files.mts',
          code: "import type { Foo } from './types.mts'\nimport { other, normalizePath } from './normalize.mts'\nexport const norm = (p: string) => p.replace(/\\\\/g, '/')\n",
          output:
            "import type { Foo } from './types.mts'\nimport { other, normalizePath } from './normalize.mts'\nexport const norm = (p: string) => normalizePath(p)\n",
          errors: [{ messageId: 'preferNormalizePath' }],
        },
        {
          // Non-global .replace(/\\/, '/') stays report-only.
          filename: 'src/files.mts',
          code: "export const firstOnly = (p: string) => p.replace(/\\\\/, '/')\n",
          output: null,
          errors: [{ messageId: 'preferNormalizePath' }],
        },
        {
          // Local shadowing of normalizePath stays report-only.
          filename: 'src/files.mts',
          code: "export function run(normalizePath: (s: string) => string, p: string) { return p.replace(/\\\\/g, '/') }\n",
          output: null,
          errors: [{ messageId: 'preferNormalizePath' }],
        },
        {
          // Local top-level non-import normalizePath stays report-only.
          filename: 'src/files.mts',
          code: "function normalizePath(s: string) { return s }\nexport const norm = (p: string) => p.replace(/\\\\/g, '/')\n",
          output: null,
          errors: [{ messageId: 'preferNormalizePath' }],
        },
        {
          // Optional chaining must stay report-only so nullish short-circuiting is preserved.
          filename: 'src/files.mts',
          code: "export const maybe = (p?: string) => p?.replace(/\\\\/g, '/')\n",
          output: null,
          errors: [{ messageId: 'preferNormalizePath' }],
        },
        {
          filename: 'src/files.mts',
          code: 'export const hasSep = /[/\\\\]/.test(raw)\n',
          output: null,
          errors: [{ messageId: 'preferNormalizePathMatch' }],
        },
      ],
    })
  })
})
