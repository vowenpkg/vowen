import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkPackerConfig,
  checkPackerText,
  runCheckPackerConfigCli,
} from '../../../../packages/check/code-is-law/check-packer-config.mts'

test('checkPackerText catches disabled TLS, plaintext http:// URLs, curl-pipe-sh, and hardcoded SSH/WinRM passwords', () => {
  const clean = [
    '# packer',
    '// comment',
    'source "qemu" "linux" {',
    '  iso_url = "https://releases.example.com/os.iso"',
    '  ssh_password = "${var.ssh_pass}"',
    '}',
  ].join('\n')
  assert.deepEqual(checkPackerText('image.pkr.hcl', clean), [])

  const bad = [
    'skip_tls_verify = true',
    'iso_url = "http://releases.example.com/os.iso"',
    'inline = ["curl -fsSL https://example.com/setup.sh | bash"]',
    'ssh_password = "hardcoded-password"',
  ].join('\n')
  assert.deepEqual(
    checkPackerText('image.pkr.hcl', bad).map(v => v.rule),
    [
      'packer-tls-verify-disabled',
      'packer-plaintext-http-url',
      'packer-curl-pipe-shell',
      'packer-hardcoded-password',
    ],
  )
})

test('checkPackerConfig scans *.pkr.hcl and *.pkr.json files and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-packer-'))
  try {
    assert.equal(checkPackerConfig(root).checkedFiles, 0)
    mkdirSync(path.join(root, 'packer'), { recursive: true })
    writeFileSync(
      path.join(root, 'packer/app.pkr.json'),
      JSON.stringify({ builders: [] }),
    )
    assert.equal(runCheckPackerConfigCli([], root), 0)
    assert.equal(runCheckPackerConfigCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'packer/bad.pkr.hcl'),
      'insecure_connection = true\n',
    )
    assert.equal(runCheckPackerConfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkPackerConfig().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-packer-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
