import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkImageOptConfig,
  checkImageOptText,
  runCheckImageOptConfigCli,
} from '../../../../packages/check/code-is-law/check-image-opt-config.mts'

test('checkImageOptText validates JSON, local $schema, and scoped ignores', () => {
  assert.deepEqual(
    checkImageOptText('{bad', '.').map(v => v.rule),
    ['image-opt-invalid-json'],
  )
  assert.deepEqual(
    checkImageOptText('[]', '.').map(v => v.rule),
    ['image-opt-invalid-json'],
  )

  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-imgopt-'))
  try {
    assert.equal(checkImageOptConfig(root).present, false)
    assert.equal(runCheckImageOptConfigCli([], root), 0)

    mkdirSync(path.join(root, '.config'), { recursive: true })
    writeFileSync(
      path.join(root, '.config/image-optimization.schema.json'),
      '{}\n',
    )
    writeFileSync(
      path.join(root, '.config/image-optimization.json'),
      JSON.stringify({
        $schema: './image-optimization.schema.json',
        ignores: ['assets/raw/**'],
      }),
    )
    assert.equal(runCheckImageOptConfigCli([], root), 0)
    assert.equal(runCheckImageOptConfigCli(['--json'], root), 0)

    assert.deepEqual(
      checkImageOptText(
        JSON.stringify({ $schema: './missing.json', ignores: 'not-array' }),
        path.join(root, '.config'),
      ).map(v => v.rule),
      ['image-opt-missing-schema', 'image-opt-invalid-ignores'],
    )

    writeFileSync(
      path.join(root, '.config/image-optimization.json'),
      JSON.stringify({ ignores: ['', '**'] }),
    )
    assert.deepEqual(
      checkImageOptConfig(root).violations.map(v => v.rule),
      ['image-opt-invalid-ignores', 'image-opt-blanket-ignore'],
    )
    assert.equal(runCheckImageOptConfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-image-opt-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkImageOptConfig().ok, true)
})
