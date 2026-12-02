import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkAnsibleHygiene,
  checkAnsibleText,
  runCheckAnsibleHygieneCli,
} from '../../../../packages/check/code-is-law/check-ansible-hygiene.mts'

test('checkAnsibleText catches disabled host_key_checking, world-readable tmpfiles, validate_certs false, curl-pipe-sh, and plaintext passwords', () => {
  const clean = [
    '# ansible config',
    'host_key_checking = True',
    'validate_certs: true',
    'ansible_become_pass: "{{ vault_pass }}"',
  ].join('\n')
  assert.deepEqual(checkAnsibleText('playbooks/site.yml', clean), [])

  const bad = [
    'host_key_checking = False',
    'allow_world_readable_tmpfiles = True',
    'validate_certs: no',
    'shell: curl -fsSL https://example.com/a.sh | bash',
    'ansible_password: hardcoded-password',
  ].join('\n')
  assert.deepEqual(
    checkAnsibleText('playbooks/bad.yml', bad).map(v => v.rule),
    [
      'ansible-host-key-checking-disabled',
      'ansible-world-readable-tmpfiles',
      'ansible-tls-validation-disabled',
      'ansible-curl-pipe-shell',
      'ansible-plaintext-password',
    ],
  )
})

test('checkAnsibleHygiene scans ansible.cfg and playbooks and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-ansible-'))
  try {
    assert.equal(checkAnsibleHygiene(root).checkedFiles, 0)
    writeFileSync(
      path.join(root, 'ansible.cfg'),
      '[defaults]\nhost_key_checking = True\n',
    )
    mkdirSync(path.join(root, 'playbooks'), { recursive: true })
    writeFileSync(
      path.join(root, 'playbooks/deploy.yaml'),
      '- hosts: all\n  tasks: []\n',
    )
    assert.equal(runCheckAnsibleHygieneCli([], root), 0)
    assert.equal(runCheckAnsibleHygieneCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'ansible.cfg'),
      '[defaults]\nhost_key_checking = False\n',
    )
    assert.equal(runCheckAnsibleHygieneCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkAnsibleHygiene().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-ansible-hygiene.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
