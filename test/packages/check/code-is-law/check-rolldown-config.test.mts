import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkRolldownConfig,
  checkRolldownConfigText,
  runCheckRolldownConfigCli,
} from '../../../../packages/check/code-is-law/check-rolldown-config.mts'

test('checkRolldownConfigText catches minification, disabled treeshake, eval sourcemap, strict: false, and abs paths', () => {
  const clean = [
    '// minify: true',
    '// oxlint-disable-next-line vowen/no-minified-bundler-output -- Startup size.',
    'export default { output: { minify: true, sourcemap: false, format: "esm" } }',
  ].join('\n')
  assert.deepEqual(checkRolldownConfigText('rolldown.config.mts', clean), [])

  const bad = [
    'export default {',
    '  treeshake: false,',
    '  input: "/Users/dev/project/src/index.ts",',
    '  output: {',
    '    minify: true,',
    '    sourcemap: "eval-source-map",',
    '    strict: false,',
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
    ],
  )
})

test('checkRolldownConfig runs on fixtures, CLI, and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-rolldown-'))
  try {
    assert.equal(checkRolldownConfig(root).checkedFiles, 0)
    mkdirSync(path.join(root, '.config/rolldown'), { recursive: true })
    writeFileSync(
      path.join(root, '.config/rolldown/app.config.mts'),
      'export default { output: { minify: false } }\n',
    )
    assert.equal(runCheckRolldownConfigCli([], root), 0)
    assert.equal(runCheckRolldownConfigCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'rolldown.config.mts'),
      'export default { output: { minify: true } }\n',
    )
    assert.equal(runCheckRolldownConfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkRolldownConfig().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-rolldown-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
