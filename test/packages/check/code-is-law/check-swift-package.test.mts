import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkPackageResolvedText,
  checkPackageSwiftText,
  checkSwiftPackage,
  runCheckSwiftPackageCli,
} from '../../../../packages/check/code-is-law/check-swift-package.mts'

test('checkPackageSwiftText and checkPackageResolvedText catch http:// URLs, branch pins, unsafeFlags, and missing revisions', () => {
  const cleanSwift = [
    '// swift-tools-version: 6.0',
    '.package(url: "https://github.com/apple/swift-log.git", from: "1.6.0")',
  ].join('\n')
  assert.deepEqual(checkPackageSwiftText('Package.swift', cleanSwift), [])

  const badSwift = [
    '.package(url: "http://example.com/pkg.git", branch: "main")',
    'swiftSettings: [.unsafeFlags(["-Ounchecked"])]',
  ].join('\n')
  assert.deepEqual(
    checkPackageSwiftText('Package.swift', badSwift).map(v => v.rule),
    [
      'swift-plaintext-http-url',
      'swift-mutable-branch-pin',
      'swift-unsafe-flags',
    ],
  )

  const sha = 'a'.repeat(40)
  assert.deepEqual(
    checkPackageResolvedText(
      'Package.resolved',
      JSON.stringify({
        pins: [{ identity: 'swift-log', state: { revision: sha } }],
      }),
    ),
    [],
  )
  assert.deepEqual(
    checkPackageResolvedText(
      'Package.resolved',
      JSON.stringify({
        object: {
          pins: [
            { package: 'LegacyPkg', state: { revision: 'short' } },
            { identity: 'NoState' },
            null,
          ],
        },
      }),
    ).map(v => v.rule),
    [
      'swift-pin-missing-revision',
      'swift-pin-missing-revision',
      'swift-pin-missing-revision',
    ],
  )
  assert.deepEqual(
    checkPackageResolvedText('Package.resolved', '{bad').map(v => v.rule),
    ['invalid-package-resolved'],
  )
  assert.deepEqual(
    checkPackageResolvedText('Package.resolved', '[]').map(v => v.rule),
    ['invalid-package-resolved'],
  )
  assert.deepEqual(
    checkPackageResolvedText('Package.resolved', '{}').map(v => v.rule),
    ['invalid-package-resolved'],
  )
})

test('checkSwiftPackage scans Package.swift/Package.resolved and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-swift-'))
  try {
    assert.equal(checkSwiftPackage(root).checkedFiles, 0)
    writeFileSync(
      path.join(root, 'Package.swift'),
      '// swift-tools-version: 6.0\n',
    )
    writeFileSync(
      path.join(root, 'Package.resolved'),
      JSON.stringify({ pins: [] }),
    )
    assert.equal(runCheckSwiftPackageCli([], root), 0)
    assert.equal(runCheckSwiftPackageCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'Package.swift'),
      '.package(url: "https://example.com/a.git", branch: "main")\n',
    )
    writeFileSync(path.join(root, 'Package.resolved'), '{bad')
    assert.equal(runCheckSwiftPackageCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkSwiftPackage().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-swift-package.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
