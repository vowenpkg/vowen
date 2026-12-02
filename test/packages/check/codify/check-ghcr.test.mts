import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  checkGhcr,
  checkGhcrText,
  isGhcrScannedFile,
  runGhcrCli,
} from '../../../../packages/check/codify/check-ghcr.mts'
import { REPO_ROOT } from '../../../../packages/check/codify/runtime.mts'

test('checkGhcrText accepts canonical percent-encoded GHCR package URLs and skips ignored files', () => {
  assert.equal(isGhcrScannedFile('test/foo.test.mts'), false)
  assert.equal(isGhcrScannedFile('dist/foo.generated.mts'), false)
  assert.equal(
    isGhcrScannedFile('packages/check/codify/check-ghcr.mts'),
    false,
  )
  assert.deepEqual(
    checkGhcrText(
      'test/foo.test.mts',
      'https://github.com/orgs/vowenpkg/packages/container/package/vowen%2Fsecurity-tools/settings',
    ),
    [],
  )
  assert.deepEqual(
    checkGhcrText(
      'docs/release.md',
      [
        'https://github.com/orgs/vowenpkg/packages/container/package/vowen%2Fsecurity-tools',
        'https://github.com/users/octocat/packages/container/package/vowen%2Fpurl-guard',
        'https://github.com/orgs/vowenpkg/packages/container/vowen%2Fsecurity-tools/settings',
        'https://github.com/users/octocat/packages/container/vowen%2Fpurl-guard/settings',
      ].join('\n'),
    ),
    [],
  )
})

test('checkGhcrText flags /settings suffix, unescaped nested slashes, and missing oras annotations', () => {
  const settings = checkGhcrText(
    'docs/release.md',
    'https://github.com/orgs/vowenpkg/packages/container/package/vowen%2Fsecurity-tools/settings',
  )
  assert.equal(settings.length, 1)
  assert.equal(settings[0]?.rule, 'ghcr-package-settings-suffix')

  const pkgsSettings = checkGhcrText(
    'docs/release.md',
    'https://github.com/vowenpkg/vowen/pkgs/container/vowen%2Fsecurity-tools/settings',
  )
  assert.equal(pkgsSettings.length, 1)
  assert.equal(pkgsSettings[0]?.rule, 'ghcr-package-settings-suffix')

  const unescaped = checkGhcrText(
    'docs/release.md',
    'https://github.com/orgs/vowenpkg/packages/container/package/vowen/security-tools',
  )
  assert.equal(unescaped.length, 1)
  assert.equal(unescaped[0]?.rule, 'ghcr-unescaped-nested-package-url')

  assert.deepEqual(
    checkGhcrText(
      'docs/release.md',
      'https://github.com/orgs/vowenpkg/packages/container/package/vowen%2Fsecurity-tools/settings <!-- ghcr-url-ignore -->',
    ),
    [],
  )

  const okWorkflow = checkGhcrText(
    '.github/workflows/publish.yml',
    [
      'oras push \\',
      '  --annotation "org.opencontainers.image.title=Vowen" \\',
      '  --annotation "org.opencontainers.image.description=Pre-built tools" \\',
      '  ghcr.io/vowenpkg/vowen/tools:latest file.tar.gz',
    ].join('\n'),
  )
  assert.deepEqual(okWorkflow, [])

  const missingAnnotations = checkGhcrText(
    '.github/workflows/publish.yml',
    'oras push ghcr.io/vowenpkg/vowen/tools:latest file.tar.gz',
  )
  assert.deepEqual(
    missingAnnotations.map(v => v.rule),
    ['ghcr-oras-missing-title', 'ghcr-oras-missing-description'],
  )

  const ignoredOras = checkGhcrText(
    '.github/workflows/publish.yml',
    'oras push ghcr.io/vowenpkg/vowen/tools:latest file.tar.gz # ghcr-url-ignore',
  )
  assert.deepEqual(ignoredOras, [])
})

test('runGhcrCli reports 0 on clean repo and 1 on violations', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ghcr-cli-'))
  t.after(() => {
    rmSync(dir, { force: true, recursive: true })
  })
  mkdirSync(path.join(dir, 'docs'), { recursive: true })
  writeFileSync(
    path.join(dir, 'docs/ok.md'),
    'https://github.com/orgs/vowenpkg/packages/container/vowen%2Fsecurity-tools/settings\n',
  )
  assert.equal(runGhcrCli(['--json'], dir), 0)

  writeFileSync(
    path.join(dir, 'docs/bad.md'),
    'https://github.com/orgs/vowenpkg/packages/container/package/vowen%2Fsecurity-tools/settings\n',
  )
  assert.equal(runGhcrCli([], dir), 1)
})

test('checkGhcr passes on the live repository', () => {
  const summary = checkGhcr(REPO_ROOT)
  assert.equal(summary.ok, true, JSON.stringify(summary.violations))
})
