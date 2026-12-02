import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/rolldown-output-hygiene/index.mts'
import { RuleTester } from '../../shared/rule-tester.mts'

describe('rolldown-output-hygiene', () => {
  it('enforces charset ascii, JSDoc stripping, finally bundle.close(), and forbids esbuild keepNames (nodejs/undici#6366)', () => {
    new RuleTester().run('rolldown-output-hygiene', rule, {
      valid: [
        // Compliant Rolldown config file.
        {
          filename: '.config/rolldown/code-is-law.config.mts',
          code: `export default {
  input: 'src/index.mts',
  output: {
    charset: 'ascii',
    comments: { annotation: true, jsdoc: false, legal: true },
    file: 'dist/out.mjs',
    format: 'esm',
  },
}\n`,
        },
        // Compliant Rolldown config with comments: false.
        {
          filename: 'rolldown.config.mts',
          code: `export default {
  input: 'src/index.mts',
  output: {
    charset: 'ascii',
    comments: false,
    format: 'cjs',
  },
}\n`,
        },
        // Compliant programmatic rolldown() caller with try/finally bundle.close().
        {
          filename: 'scripts/build/dist.mts',
          code: `import { rolldown } from 'rolldown'
export async function build() {
  const bundle = await rolldown({ input: 'src/index.mts' })
  try {
    return await bundle.generate({
      charset: 'ascii',
      comments: { annotation: true, jsdoc: false, legal: true },
      format: 'esm',
    })
  } finally {
    await bundle.close()
  }
}\n`,
        },
        // Rolldown plugin file without output options or rolldown() invocation is unaffected.
        {
          filename: '.config/rolldown/bundle/regions.mts',
          code: `import type { Plugin } from 'rolldown'
export function plugin(): Plugin {
  return { name: 'regions' }
}\n`,
        },
        // Compliant Rolldown config with chunk-scoped V8 explicit compile hint via postBanner.
        {
          filename: 'rolldown.config.mts',
          code: `export default {
  input: 'src/index.mts',
  output: {
    banner: '/* license */',
    charset: 'ascii',
    comments: false,
    dir: 'dist',
    format: 'esm',
    postBanner: chunk => (chunk.isEntry ? '//# allFunctionsCalledOnLoad' : ''),
  },
}\n`,
        },
        // Compliant single-chunk Rolldown config (codeSplitting: false) with static postBanner compile hint.
        {
          filename: 'rolldown.config.mts',
          code: `export default {
  input: 'src/index.mts',
  output: {
    charset: 'ascii',
    codeSplitting: false,
    comments: false,
    file: 'dist/cli.mjs',
    format: 'esm',
    postBanner: '//# allFunctionsCalledOnLoad',
  },
}\n`,
        },
        // Unrelated non-bundler file with output/keepNames keys is ignored.
        {
          filename: 'src/app/format.mts',
          code: `export const cfg = { output: { format: 'json' }, keepNames: true }\n`,
        },
      ],
      invalid: [
        // Missing charset: 'ascii' and comments.jsdoc: false in Rolldown config.
        {
          filename: '.config/rolldown/oxlint-plugin.config.mts',
          code: `export default {
  input: 'src/index.mts',
  output: {
    file: 'dist/out.mjs',
    format: 'esm',
  },
}\n`,
          errors: [
            { messageId: 'missingAsciiCharset' },
            { messageId: 'missingJsdocStrip' },
          ],
        },
        // Deprecated legalComments and utf8 charset in Rolldown config.
        {
          filename: 'rolldown.config.mts',
          code: `export default {
  input: 'src/index.mts',
  output: {
    charset: 'utf8',
    legalComments: 'inline',
    comments: { legal: true, jsdoc: true },
    format: 'esm',
  },
}\n`,
          errors: [
            { messageId: 'deprecatedLegalComments' },
            { messageId: 'missingAsciiCharset' },
            { messageId: 'missingJsdocStrip' },
          ],
        },
        // Programmatic rolldown() without try/finally bundle.close().
        {
          filename: 'scripts/build/dist.mts',
          code: `import { rolldown } from 'rolldown'
export async function build() {
  const bundle = await rolldown({ input: 'src/index.mts' })
  const res = await bundle.generate({
    charset: 'ascii',
    comments: { legal: true, annotation: true, jsdoc: false },
    format: 'esm',
  })
  await bundle.close()
  return res
}\n`,
          errors: [{ messageId: 'unclosedRolldownBundle' }],
        },
        // esbuild keepNames: true triggers V8 dictionary-mode __name() calls.
        {
          filename: 'scripts/build/legacy.mts',
          code: `import { build } from 'esbuild'
export async function run() {
  return build({ entryPoints: ['src/index.js'], bundle: true, keepNames: true })
}\n`,
          errors: [{ messageId: 'noEsbuildKeepNames' }],
        },
        // V8 explicit compile hint placed in banner (stripped by minifiers) instead of postBanner.
        {
          filename: 'rolldown.config.mts',
          code: `export default {
  input: 'src/index.mts',
  output: {
    banner: '//# allFunctionsCalledOnLoad',
    charset: 'ascii',
    comments: false,
    format: 'esm',
  },
}\n`,
          errors: [{ messageId: 'compileHintInBanner' }],
        },
        // V8 explicit compile hint placed in banner function instead of postBanner.
        {
          filename: 'rolldown.config.mts',
          code: `export default {
  input: 'src/index.mts',
  output: {
    banner: chunk => (chunk.isEntry ? '//# allFunctionsCalledOnLoad' : ''),
    charset: 'ascii',
    comments: false,
    format: 'esm',
  },
}\n`,
          errors: [{ messageId: 'compileHintInBanner' }],
        },
        // Static postBanner compile hint on multi-chunk build eagerly compiles lazy chunks.
        {
          filename: 'rolldown.config.mts',
          code: `export default {
  input: 'src/index.mts',
  output: {
    charset: 'ascii',
    comments: false,
    dir: 'dist',
    format: 'esm',
    postBanner: \`//# allFunctionsCalledOnLoad\`,
  },
}\n`,
          errors: [{ messageId: 'unscopedCompileHint' }],
        },
      ],
    })
  })
})
