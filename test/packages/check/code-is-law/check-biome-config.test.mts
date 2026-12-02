import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkBiomeConfig,
  checkBiomeConfigText,
  runCheckBiomeConfigCli,
} from '../../../../packages/check/code-is-law/check-biome-config.mts'

test('checkBiomeConfigText catches invalid JSONC, disabled linter/formatter/recommended, relaxed safety rules, and catch-all ignores', () => {
  assert.deepEqual(
    checkBiomeConfigText(
      'biome.jsonc',
      `{
        // clean biome config
        "linter": { "enabled": true, "rules": { "recommended": true } },
        "formatter": { "enabled": true },
        "files": { "ignore": ["dist/**"] },
      }`,
    ),
    [],
  )
  assert.deepEqual(
    checkBiomeConfigText('biome.json', '{bad').map(v => v.rule),
    ['invalid-biome-config'],
  )
  assert.deepEqual(
    checkBiomeConfigText('biome.json', '[]').map(v => v.rule),
    ['invalid-biome-config'],
  )
  assert.deepEqual(
    checkBiomeConfigText(
      'biome.json',
      JSON.stringify({
        linter: {
          enabled: false,
          rules: {
            recommended: false,
            suspicious: { noExplicitAny: 'off' },
            security: { noDangerouslySetInnerHtml: 'off' },
          },
        },
        formatter: { enabled: false },
        files: { ignore: ['**'] },
      }),
    ).map(v => v.rule),
    [
      'biome-linter-disabled',
      'biome-recommended-disabled',
      'biome-relaxed-safety-rule',
      'biome-relaxed-safety-rule',
      'biome-formatter-disabled',
      'biome-catch-all-ignore',
    ],
  )
})

test('checkBiomeConfig scans biome.json/jsonc and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-biome-'))
  try {
    assert.equal(checkBiomeConfig(root).checkedFiles, 0)
    writeFileSync(
      path.join(root, 'biome.json'),
      JSON.stringify({ linter: { enabled: true } }),
    )
    assert.equal(runCheckBiomeConfigCli([], root), 0)
    assert.equal(runCheckBiomeConfigCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'biome.json'),
      JSON.stringify({ linter: { enabled: false } }),
    )
    assert.equal(runCheckBiomeConfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkBiomeConfig().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-biome-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
