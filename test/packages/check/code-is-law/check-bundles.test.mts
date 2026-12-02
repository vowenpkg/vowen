import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkBundleManifestText,
  checkBundles,
  runCheckBundlesCli,
} from '../../../../packages/check/code-is-law/check-bundles.mts'

test('checkBundleManifestText validates JSON, schemaVersion, id match, semver, and HTTPS URLs', () => {
  assert.deepEqual(
    checkBundleManifestText('bundles/a/bundle.json', 'a', '{bad').map(
      v => v.rule,
    ),
    ['bundle-invalid-json'],
  )
  assert.deepEqual(
    checkBundleManifestText('bundles/a/bundle.json', 'a', '[]').map(
      v => v.rule,
    ),
    ['bundle-invalid-json'],
  )
  assert.deepEqual(
    checkBundleManifestText('bundles/a/bundle.json', 'a', '{}').map(
      v => v.rule,
    ),
    [
      'bundle-invalid-schema-version',
      'bundle-id-mismatch',
      'bundle-invalid-version',
    ],
  )
  assert.deepEqual(
    checkBundleManifestText(
      'bundles/a/b/bundle.json',
      'a/b',
      JSON.stringify({
        schemaVersion: 1,
        id: 'a/b',
        version: '1.2.3',
        url: 'https://example.com',
      }),
    ),
    [],
  )
  assert.deepEqual(
    checkBundleManifestText(
      'bundles/a/b/bundle.json',
      'a/b',
      JSON.stringify({
        schemaVersion: 0,
        id: 'wrong/id',
        version: 'latest',
        url: 'http://insecure.example',
      }),
    ).map(v => v.rule),
    [
      'bundle-invalid-schema-version',
      'bundle-id-mismatch',
      'bundle-invalid-version',
      'bundle-plaintext-url',
    ],
  )
})

test('checkBundles scans temp fixtures and passes live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-bundles-'))
  try {
    assert.equal(runCheckBundlesCli([], root), 0)

    mkdirSync(path.join(root, 'bundles/demo/v1'), { recursive: true })
    writeFileSync(
      path.join(root, 'bundles/demo/v1/bundle.json'),
      JSON.stringify({ schemaVersion: 1, id: 'demo/v1', version: '0.1.0' }),
    )
    assert.equal(checkBundles(root).checkedBundles, 1)
    assert.equal(runCheckBundlesCli([], root), 0)
    assert.equal(runCheckBundlesCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'bundles/demo/v1/bundle.json'),
      JSON.stringify({ schemaVersion: 1, id: 'mismatch', version: '0.1.0' }),
    )
    assert.equal(runCheckBundlesCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-bundles.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkBundles().ok, true)
})
