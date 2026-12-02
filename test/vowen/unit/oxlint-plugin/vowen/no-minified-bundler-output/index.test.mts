import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-minified-bundler-output/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-minified-bundler-output', () => {
  it('flags minify and sourcemap options in bundler configs and rewrites them to false', () => {
    new RuleTester().run('no-minified-bundler-output', rule, {
      valid: [
        {
          code: "import { defineConfig } from 'rolldown'\nexport default defineConfig({ output: { minify: false, sourcemap: false } })\n",
        },
        {
          code: "import path from 'node:path'\nexport const appOptions = { path, minify: true, sourcemap: true }\n",
        },
        {
          code: "import { defineConfig } from 'rolldown'\nconst mode = false\nexport default defineConfig({ output: { minify: '', minify2: mode, sourcemap: 'none', [mode ? 'a' : 'b']: true, 0: true } })\n",
        },
        {
          code: "import { defineConfig } from 'vite'\nconst x = false\nexport default defineConfig({ build: { minify: x, sourcemap: x } })\n",
        },
        {
          code: "const dt = false\nexport default { optimization: { minimize: false }, devtool: false }\nexport const other = { devtool: 'none', devtool2: '', devtool3: dt }\n",
          filename: 'webpack.config.mjs',
        },
      ],
      invalid: [
        {
          code: "import { defineConfig } from 'rolldown/experimental'\nexport default defineConfig({ output: { minify: true, sourcemap: 'inline' } })\n",
          errors: [{ messageId: 'noMinify' }, { messageId: 'noSourcemap' }],
          output:
            "import { defineConfig } from 'rolldown/experimental'\nexport default defineConfig({ output: { minify: false, sourcemap: false } })\n",
        },
        {
          code: "import { defineConfig } from 'vite'\nexport default defineConfig({ build: { minify: 'esbuild', sourcemap: true } })\n",
          errors: [{ messageId: 'noMinify' }, { messageId: 'noSourcemap' }],
          output:
            "import { defineConfig } from 'vite'\nexport default defineConfig({ build: { minify: false, sourcemap: false } })\n",
        },
        {
          code: "import { defineConfig } from 'rolldown'\nexport default defineConfig({ output: { 'minify': { compress: true }, 'sourcemap': { file: 'a' } } })\n",
          errors: [{ messageId: 'noMinify' }, { messageId: 'noSourcemap' }],
          output:
            "import { defineConfig } from 'rolldown'\nexport default defineConfig({ output: { 'minify': false, 'sourcemap': false } })\n",
        },
        {
          code: "export default { optimization: { minimize: true }, devtool: 'source-map' }\n",
          filename: 'webpack.config.mjs',
          errors: [{ messageId: 'noMinify' }, { messageId: 'noSourcemap' }],
          output:
            'export default { optimization: { minimize: false }, devtool: false }\n',
        },
        {
          code: 'export default { devtool: true }\n',
          filename: 'webpack.config.mjs',
          errors: [{ messageId: 'noSourcemap' }],
          output: 'export default { devtool: false }\n',
        },
        {
          code: 'export default { output: { minify: true } }\n',
          filename: '.config/rolldown/hook.mts',
          errors: [{ messageId: 'noMinify' }],
          output: 'export default { output: { minify: false } }\n',
        },
      ],
    })
  })

  it('ignores malformed Property nodes with missing key or value', () => {
    let reported = 0
    const listener = rule.create({
      filename: 'rolldown.config.mts',
      report: () => {
        reported += 1
      },
    } as never)
    listener.Property?.({ type: 'Property', key: null, value: null } as never)
    listener.Property?.({
      type: 'Property',
      key: { type: 'Identifier', name: 'minify' },
      value: null,
    } as never)
    listener.Property?.({
      type: 'Property',
      key: { type: 'Identifier', name: 'sourcemap' },
      value: null,
    } as never)
    listener['Program:exit']?.({ type: 'Program' } as never)
    assert.equal(reported, 0)
  })
})
