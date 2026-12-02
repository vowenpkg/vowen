import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkEslintConfig,
  checkEslintConfigText,
  runCheckEslintConfigCli,
} from '../../../../packages/check/code-is-law/check-eslint-config.mts'

test('checkEslintConfigText catches disabled eval/any/danger rules and catch-all ignores', () => {
  const clean = [
    '// "no-eval": "off"',
    'export default [{ ignores: ["dist/**"], rules: { "no-eval": "error" } }]',
  ].join('\n')
  assert.deepEqual(checkEslintConfigText('eslint.config.mjs', clean), [])

  const bad = [
    'export default [{',
    '  ignores: ["**"],',
    '  rules: {',
    '    "no-eval": "off",',
    '    "@typescript-eslint/no-explicit-any": 0,',
    '    "react/no-danger": "off",',
    '  },',
    '}]',
  ].join('\n')
  assert.deepEqual(
    checkEslintConfigText('eslint.config.mjs', bad).map(v => v.rule),
    [
      'eslint-catch-all-ignores',
      'eslint-eval-rule-disabled',
      'eslint-explicit-any-disabled',
      'eslint-react-danger-disabled',
    ],
  )
})

test('checkEslintConfig scans eslint.config.* and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-eslint-'))
  try {
    assert.equal(checkEslintConfig(root).checkedFiles, 0)
    writeFileSync(path.join(root, 'eslint.config.mjs'), 'export default []\n')
    assert.equal(runCheckEslintConfigCli([], root), 0)
    assert.equal(runCheckEslintConfigCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'eslint.config.mjs'),
      'export default [{ rules: { "no-eval": "off" } }]\n',
    )
    assert.equal(runCheckEslintConfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkEslintConfig().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-eslint-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
