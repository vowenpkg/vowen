import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkMarkdownlintConfig,
  checkMarkdownlintConfigText,
  runCheckMarkdownlintConfigCli,
} from '../../../../packages/check/code-is-law/check-markdownlint-config.mts'

test('checkMarkdownlintConfigText catches invalid JSONC, disabled defaults/MD041, unsafe MD033, and missing custom rules', () => {
  assert.deepEqual(
    checkMarkdownlintConfigText(
      '.markdownlint.json',
      JSON.stringify({
        default: true,
        MD033: { allowed_elements: ['details', 'summary'] },
      }),
    ),
    [],
  )
  assert.deepEqual(
    checkMarkdownlintConfigText('.markdownlint.json', '{bad').map(v => v.rule),
    ['invalid-markdownlint-config'],
  )
  assert.deepEqual(
    checkMarkdownlintConfigText('.markdownlint.json', '[]').map(v => v.rule),
    ['invalid-markdownlint-config'],
  )
  assert.deepEqual(
    checkMarkdownlintConfigText(
      '.config/.markdownlint-cli2.jsonc',
      `{
        // comment
        "config": {
          "default": false,
          "MD041": false,
          "MD033": false,
        },
      }`,
    ).map(v => v.rule),
    [
      'markdownlint-defaults-disabled',
      'markdownlint-md041-disabled',
      'markdownlint-unsafe-html-allowed',
    ],
  )
  assert.deepEqual(
    checkMarkdownlintConfigText(
      '.markdownlint.json',
      JSON.stringify({ MD033: { allowed_elements: ['script', 'iframe'] } }),
    ).map(v => v.rule),
    ['markdownlint-unsafe-html-allowed', 'markdownlint-unsafe-html-allowed'],
  )
})

test('checkMarkdownlintConfig runs on fixtures, CLI, and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-mdlint-'))
  try {
    assert.equal(checkMarkdownlintConfig(root).checkedFiles, 0)
    mkdirSync(path.join(root, '.config/rules'), { recursive: true })
    writeFileSync(path.join(root, '.config/rules/ok.mts'), 'export {}\n')
    writeFileSync(
      path.join(root, '.config/.markdownlint-cli2.jsonc'),
      JSON.stringify({
        config: { default: true },
        customRules: ['./rules/ok.mts', 'pkg-rule'],
      }),
    )
    assert.equal(runCheckMarkdownlintConfigCli([], root), 0)
    assert.equal(runCheckMarkdownlintConfigCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, '.config/.markdownlint-cli2.jsonc'),
      JSON.stringify({
        config: { default: true },
        customRules: ['./rules/missing.mts'],
      }),
    )
    assert.equal(runCheckMarkdownlintConfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkMarkdownlintConfig().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-markdownlint-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
