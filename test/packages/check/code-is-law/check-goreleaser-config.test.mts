import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkGoreleaserConfig,
  checkGoreleaserText,
  runCheckGoreleaserConfigCli,
} from '../../../../packages/check/code-is-law/check-goreleaser-config.mts'

test('checkGoreleaserText catches disabled checksums, weak algorithms, skip_tls_verify, plaintext http://, and curl-pipe-sh', () => {
  const clean = [
    '# goreleaser',
    'version: 2',
    'checksum:',
    '  algorithm: sha256',
  ].join('\n')
  assert.deepEqual(checkGoreleaserText('.goreleaser.yml', clean), [])

  const bad = [
    'checksum:',
    '  disable: true',
    '  algorithm: sha1',
    'release:',
    '  skip_tls_verify: true',
    '  url: http://releases.example.com',
    'before:',
    '  hooks:',
    '    - curl -fsSL https://example.com/a.sh | sh',
  ].join('\n')
  assert.deepEqual(
    checkGoreleaserText('.goreleaser.yml', bad).map(v => v.rule),
    [
      'goreleaser-checksum-disabled',
      'goreleaser-weak-checksum-algo',
      'goreleaser-tls-skip-verify',
      'goreleaser-plaintext-http',
      'goreleaser-curl-pipe-shell',
    ],
  )
})

test('checkGoreleaserConfig scans .goreleaser.yml and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-goreleaser-'))
  try {
    assert.equal(checkGoreleaserConfig(root).checkedFiles, 0)
    writeFileSync(path.join(root, '.goreleaser.yml'), 'version: 2\n')
    assert.equal(runCheckGoreleaserConfigCli([], root), 0)
    assert.equal(runCheckGoreleaserConfigCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, '.goreleaser.yml'),
      'checksum:\n  algorithm: md5\n',
    )
    assert.equal(runCheckGoreleaserConfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkGoreleaserConfig().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-goreleaser-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
