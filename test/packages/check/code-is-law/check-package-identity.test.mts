import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkPackageIdentity,
  checkPackageIdentityManifest,
  runCheckPackageIdentityCli,
} from '../../../../packages/check/code-is-law/check-package-identity.mts'

test('checkPackageIdentityManifest enforces private and publishable package identity rules', () => {
  assert.deepEqual(
    checkPackageIdentityManifest('packages/internal', 'internal', {
      name: 'internal',
      version: '0.0.0',
      private: true,
    }),
    [],
  )
  assert.deepEqual(
    checkPackageIdentityManifest('packages/pub', 'pub', {
      name: '@vowen/pub',
      version: '1.2.3',
      license: 'MIT',
      description: 'Public package',
    }),
    [],
  )

  const badPrivScoped = checkPackageIdentityManifest('packages/priv', 'priv', {
    name: '@vowen/priv',
    version: '0.1.0',
    private: true,
  })
  assert.deepEqual(
    badPrivScoped.map(v => v.rule),
    ['private-package-scoped', 'private-package-version'],
  )

  const badPrivName = checkPackageIdentityManifest('packages/priv', 'priv', {
    name: 'other-name',
    version: '0.0.0',
    private: true,
  })
  assert.deepEqual(
    badPrivName.map(v => v.rule),
    ['private-package-dir-mismatch'],
  )

  const badPub = checkPackageIdentityManifest('packages/pub', 'pub', {
    version: '0.0.0',
  })
  assert.deepEqual(
    badPub.map(v => v.rule),
    ['public-package-missing-metadata'],
  )

  const badPrivMissing = checkPackageIdentityManifest('packages/empty', 'empty', {
    private: true,
  })
  assert.deepEqual(
    badPrivMissing.map(v => v.rule),
    ['private-package-version'],
  )
})

test('checkPackageIdentity scans workspace packages and runs on live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-pkg-identity-'))
  try {
    assert.equal(checkPackageIdentity(root).checkedPackages, 0)

    mkdirSync(path.join(root, 'packages/demo'), { recursive: true })
    writeFileSync(path.join(root, 'packages/README.md'), '# ignored\n')
    writeFileSync(
      path.join(root, 'packages/demo/package.json'),
      JSON.stringify({ name: 'demo', version: '0.0.0', private: true }),
    )
    assert.equal(checkPackageIdentity(root).ok, true)
    assert.equal(runCheckPackageIdentityCli([], root), 0)
    assert.equal(runCheckPackageIdentityCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'packages/demo/package.json'),
      JSON.stringify({ name: '@bad/demo', version: '0.1.0', private: true }),
    )
    assert.equal(checkPackageIdentity(root).ok, false)
    assert.equal(runCheckPackageIdentityCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-package-identity.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)

  const live = checkPackageIdentity()
  assert.equal(live.ok, true)
  assert.ok(live.checkedPackages > 0)
})
