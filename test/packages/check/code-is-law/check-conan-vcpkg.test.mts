import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkConanVcpkg,
  checkConanVcpkgText,
  runCheckConanVcpkgCli,
} from '../../../../packages/check/code-is-law/check-conan-vcpkg.mts'

test('checkConanVcpkgText validates vcpkg JSON/baselines, HTTPS URLs, Conan TLS, and pinned versions', () => {
  assert.deepEqual(
    checkConanVcpkgText(
      'vcpkg-configuration.json',
      JSON.stringify({
        'default-registry': { kind: 'git', baseline: 'abc123' },
        registries: [{ kind: 'git', baseline: 'def456' }],
      }),
    ),
    [],
  )
  assert.deepEqual(
    checkConanVcpkgText('vcpkg.json', '{bad').map(v => v.rule),
    ['invalid-vcpkg-json'],
  )
  assert.deepEqual(
    checkConanVcpkgText('vcpkg.json', '[]').map(v => v.rule),
    ['invalid-vcpkg-json'],
  )
  assert.deepEqual(
    checkConanVcpkgText(
      'vcpkg-configuration.json',
      JSON.stringify({
        'default-registry': { kind: 'git', repository: 'http://example.com/r' },
        registries: [{ kind: 'git' }],
      }),
    ).map(v => v.rule),
    [
      'cpp-pkg-plaintext-http',
      'vcpkg-missing-registry-baseline',
      'vcpkg-missing-registry-baseline',
    ],
  )
  assert.deepEqual(
    checkConanVcpkgText(
      'conanfile.txt',
      '# conan\n[requires]\nfmt/11.0.2\n',
    ),
    [],
  )
  assert.deepEqual(
    checkConanVcpkgText(
      'conanfile.py',
      'url = "http://example.com/a.tgz"\nverify_ssl=False\nrequires = "fmt/[*]"\n',
    ).map(v => v.rule),
    ['cpp-pkg-plaintext-http', 'conan-tls-disabled', 'conan-wildcard-version'],
  )
})

test('checkConanVcpkg scans Conan/vcpkg files and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-conan-'))
  try {
    assert.equal(checkConanVcpkg(root).checkedFiles, 0)
    writeFileSync(
      path.join(root, 'vcpkg.json'),
      JSON.stringify({ name: 'demo', version: '1.0.0' }),
    )
    assert.equal(runCheckConanVcpkgCli([], root), 0)
    assert.equal(runCheckConanVcpkgCli(['--json'], root), 0)

    writeFileSync(path.join(root, 'conanfile.txt'), 'zlib/[*]\n')
    writeFileSync(path.join(root, 'vcpkg.json'), '{bad')
    assert.equal(runCheckConanVcpkgCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkConanVcpkg().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-conan-vcpkg.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
