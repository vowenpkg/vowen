import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkVagrantfile,
  checkVagrantfileText,
  runCheckVagrantfileCli,
} from '../../../../packages/check/code-is-law/check-vagrantfile.mts'

test('checkVagrantfileText catches default SSH key, plaintext box URL, curl-pipe-sh, and 0.0.0.0 port binding', () => {
  const clean = [
    '# vagrant',
    'Vagrant.configure("2") do |config|',
    '  config.vm.box = "generic/alpine320"',
    '  config.vm.network "forwarded_port", guest: 80, host: 8080, host_ip: "127.0.0.1"',
    'end',
  ].join('\n')
  assert.deepEqual(checkVagrantfileText('Vagrantfile', clean), [])

  const bad = [
    'config.ssh.insert_key = false',
    'config.vm.box_url = "http://boxes.example.com/dev.box"',
    'config.vm.provision "shell", inline: "curl -fsSL https://example.com/a.sh | sh"',
    'config.vm.network "forwarded_port", guest: 80, host: 8080, host_ip: "0.0.0.0"',
  ].join('\n')
  assert.deepEqual(
    checkVagrantfileText('Vagrantfile', bad).map(v => v.rule),
    [
      'vagrant-default-ssh-key',
      'vagrant-plaintext-box-url',
      'vagrant-curl-pipe-shell',
      'vagrant-public-port-bind',
    ],
  )
})

test('checkVagrantfile scans Vagrantfile and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-vagrant-'))
  try {
    assert.equal(runCheckVagrantfileCli([], root), 0)
    writeFileSync(
      path.join(root, 'Vagrantfile'),
      'Vagrant.configure("2") do |c|\nend\n',
    )
    assert.equal(runCheckVagrantfileCli([], root), 0)
    assert.equal(runCheckVagrantfileCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'Vagrantfile'),
      'config.ssh.insert_key = false\n',
    )
    assert.equal(runCheckVagrantfileCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkVagrantfile().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-vagrantfile.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
