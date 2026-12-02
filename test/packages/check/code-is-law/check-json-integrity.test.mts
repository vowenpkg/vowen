import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkJsonIntegrity,
  runCheckJsonIntegrityCli,
  validateJsonFileText,
} from '../../../../packages/check/code-is-law/check-json-integrity.mts'

test('validateJsonFileText flags UTF-8 BOM and invalid JSON syntax', () => {
  assert.deepEqual(validateJsonFileText('ok.json', '{"a":1}\n'), [])
  assert.deepEqual(
    validateJsonFileText('bom.json', '\uFEFF{"a":1}').map(v => v.rule),
    ['json-bom'],
  )
  assert.deepEqual(
    validateJsonFileText('bad.json', '{trailing,}').map(v => v.rule),
    ['invalid-json'],
  )
})

test('checkJsonIntegrity scans root, .config/, data/, and workspace packages cleanly on live Vowen', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-json-integrity-'))
  try {
    mkdirSync(path.join(root, '.config'), { recursive: true })
    mkdirSync(path.join(root, 'data'), { recursive: true })
    mkdirSync(path.join(root, 'packages/a'), { recursive: true })
    writeFileSync(path.join(root, 'package.json'), '{"name":"demo"}\n')
    writeFileSync(path.join(root, '.config/tsconfig.json'), '{ /* jsonc */ }\n')
    writeFileSync(path.join(root, '.config/settings.json'), '{"ok":true}\n')
    writeFileSync(path.join(root, 'data/snap.json'), '[]\n')
    writeFileSync(path.join(root, 'packages/a/package.json'), '{"name":"a"}\n')

    const ok = checkJsonIntegrity(root)
    assert.equal(ok.ok, true)
    assert.equal(ok.checkedFiles, 4)
    assert.equal(checkJsonIntegrity(root, ['missing.json']).checkedFiles, 0)
    assert.equal(runCheckJsonIntegrityCli([], root), 0)
    assert.equal(runCheckJsonIntegrityCli(['--json'], root), 0)

    writeFileSync(path.join(root, 'data/broken.json'), '{bad')
    assert.equal(checkJsonIntegrity(root).ok, false)
    assert.equal(runCheckJsonIntegrityCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-json-integrity.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)

  const live = checkJsonIntegrity()
  assert.equal(live.ok, true)
  assert.ok(live.checkedFiles > 0)
})
