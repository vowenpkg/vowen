import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkRolldownConfig,
  checkRolldownConfigText,
  checkRolldownFilterRegexText,
  checkRolldownOutputHygieneText,
  runCheckRolldownConfigCli,
} from '../../../../packages/check/codify/check-rolldown-config.mts'

test('checkRolldownConfigText catches minification, disabled treeshake, eval sourcemap, strict: false, and abs paths', () => {
  const clean = [
    '// minify: true',
    '// oxlint-disable-next-line vowen/no-minified-bundler-output -- Startup size.',
    'export default { output: { charset: "ascii", comments: { annotation: true, jsdoc: false, legal: true }, minify: true, sourcemap: false, format: "esm" } }',
  ].join('\n')
  assert.deepEqual(checkRolldownConfigText('rolldown.config.mts', clean), [])

  const bad = [
    'export default {',
    '  treeshake: false,',
    '  input: "/Users/dev/project/src/index.ts",',
    '  output: {',
    '    charset: "ascii",',
    '    comments: false,',
    '    minify: true,',
    '    sourcemap: "eval-source-map",',
    '    strict: false,',
    '    legalComments: "inline",',
    '  },',
    '}',
  ].join('\n')
  assert.deepEqual(
    checkRolldownConfigText('rolldown.config.mts', bad).map(v => v.rule),
    [
      'bundler-treeshake-disabled',
      'bundler-hardcoded-abs-path',
      'bundler-minified-output',
      'bundler-eval-sourcemap',
      'bundler-strict-disabled',
      'bundler-deprecated-legal-comments',
    ],
  )
})

test('checkRolldownOutputHygieneText enforces charset ascii, JSDoc stripping, and finally bundle.close() (nodejs/undici#6366)', () => {
  const cleanProgrammatic = [
    'import { rolldown } from "rolldown"',
    'const bundle = await rolldown({ input: "src/index.mts", plugins: [directCjsCalls()] })',
    'try {',
    '  await bundle.generate({ charset: "ascii", comments: { annotation: true, jsdoc: false, legal: true }, format: "esm" })',
    '} finally {',
    '  await bundle.close()',
    '}',
  ].join('\n')
  assert.deepEqual(
    checkRolldownOutputHygieneText('scripts/build/dist.mts', cleanProgrammatic),
    [],
  )

  const badProgrammatic = [
    'import { rolldown } from "rolldown"',
    'const bundle = await rolldown({ input: "src/index.mts" })',
    'await bundle.generate({ format: "esm" })',
    'await bundle.close()',
  ].join('\n')
  assert.deepEqual(
    checkRolldownOutputHygieneText(
      'scripts/build/dist.mts',
      badProgrammatic,
    ).map(v => v.rule),
    [
      'rolldown-missing-ascii-charset',
      'rolldown-missing-jsdoc-strip',
      'rolldown-unclosed-bundle',
      'rolldown-missing-direct-cjs-calls',
    ],
  )
})

test('checkRolldownFilterRegexText flags Unicode shorthands in filter.code and regress-fallback features (rolldown#12240)', () => {
  const fastPlugin = [
    'export const plugin = {',
    '  name: "fast",',
    '  transform: {',
    '    filter: { code: /new\\s+URL\\s*\\([\\s\\S]*?import\\.meta\\.url/, id: /\\bfoo\\.mts$/ },',
    '    handler(code) { return code },',
    '  },',
    '}',
  ].join('\n')
  assert.deepEqual(
    checkRolldownFilterRegexText(
      'packages/pasta/rolldown/plugins/fast.mts',
      fastPlugin,
    ),
    [],
  )

  const slowPlugin = [
    'export const plugin = {',
    '  name: "slow",',
    '  transform: {',
    '    filter: {',
    '      code: /\\bnew\\s+URL\\s*\\([\\s\\S]*?import\\.meta\\.url\\b/,',
    '      id: /(?<!node_modules\\/)foo\\.mts$/,',
    '    },',
    '    handler(code) { return code },',
    '  },',
    '}',
  ].join('\n')
  assert.deepEqual(
    checkRolldownFilterRegexText(
      'packages/pasta/rolldown/plugins/slow.mts',
      slowPlugin,
    ).map(v => v.rule),
    ['rolldown-filter-unicode-shorthand', 'rolldown-filter-regress-fallback'],
  )

  // PR #12247 (rolldown@1.5.1+): ASCII shorthands are linear-time, while y/v flags and lookarounds stay on regress.
  assert.deepEqual(
    checkRolldownFilterRegexText(
      'packages/pasta/rolldown/plugins/slow.mts',
      slowPlugin,
      { rolldownVersion: '1.5.1' },
    ).map(v => v.rule),
    ['rolldown-filter-regress-fallback'],
  )

  const flagFallbackPlugin = [
    'export const plugin = {',
    '  name: "flags",',
    '  transform: {',
    '    filter: {',
    '      code: /foo/y,',
    '      id: new RegExp("bar", "v"),',
    '    },',
    '    handler(code) { return code },',
    '  },',
    '}',
  ].join('\n')
  assert.deepEqual(
    checkRolldownFilterRegexText(
      'packages/pasta/rolldown/plugins/flags.mts',
      flagFallbackPlugin,
      { rolldownVersion: '1.5.1' },
    ).map(v => v.rule),
    ['rolldown-filter-regress-fallback', 'rolldown-filter-regress-fallback'],
  )
})

test('checkRolldownConfig runs on fixtures, plugin dirs, CLI, and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-rolldown-'))
  try {
    assert.equal(checkRolldownConfig(root).checkedFiles, 0)
    mkdirSync(path.join(root, '.config/rolldown'), { recursive: true })
    mkdirSync(path.join(root, 'packages/pasta/rolldown/plugins'), {
      recursive: true,
    })
    writeFileSync(
      path.join(root, '.config/rolldown/app.config.mts'),
      'export default { output: { charset: "ascii", comments: { annotation: true, jsdoc: false, legal: true }, minify: false, postBanner: chunk => (chunk.isEntry ? "//# allFunctionsCalledOnLoad" : "") } }\n',
    )
    writeFileSync(
      path.join(root, 'packages/pasta/rolldown/plugins/ok.mts'),
      'export const p = { transform: { filter: { code: "import.meta.url" }, handler(c) { return c } } }\n',
    )
    assert.equal(runCheckRolldownConfigCli([], root), 0)
    assert.equal(runCheckRolldownConfigCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'packages/pasta/rolldown/plugins/slow.mts'),
      'export const p = { transform: { filter: { code: /\\bimport\\.meta\\.url\\b/ }, handler(c) { return c } } }\n',
    )
    assert.equal(runCheckRolldownConfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const live = checkRolldownConfig()
  assert.equal(live.ok, true)
  assert.ok(live.checkedFiles >= 10)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/codify/check-rolldown-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})

test('checkRolldownOutputHygieneText enforces V8 explicit compile hint postBanner rules', () => {
  const bannerHint =
    'export default { output: { charset: "ascii", comments: false, banner: "//# allFunctionsCalledOnLoad" } }\n'
  assert.deepEqual(
    checkRolldownConfigText('rolldown.config.mts', bannerHint).map(v => v.rule),
    ['rolldown-compile-hint-in-banner'],
  )

  const unscopedPostBanner =
    'export default { output: { charset: "ascii", comments: false, postBanner: "//# allFunctionsCalledOnLoad" } }\n'
  assert.deepEqual(
    checkRolldownConfigText('rolldown.config.mts', unscopedPostBanner).map(
      v => v.rule,
    ),
    ['rolldown-unscoped-compile-hint'],
  )

  const scopedPostBanner =
    'export default { output: { charset: "ascii", comments: false, postBanner: chunk => (chunk.isEntry ? "//# allFunctionsCalledOnLoad" : "") } }\n'
  assert.deepEqual(
    checkRolldownConfigText('rolldown.config.mts', scopedPostBanner),
    [],
  )

  const singleChunkStaticPostBanner =
    'export default { output: { charset: "ascii", codeSplitting: false, comments: false, postBanner: "//# allFunctionsCalledOnLoad" } }\n'
  assert.deepEqual(
    checkRolldownConfigText('rolldown.config.mts', singleChunkStaticPostBanner),
    [],
  )
})
