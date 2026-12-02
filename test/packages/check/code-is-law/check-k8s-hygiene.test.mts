import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkK8sHygiene,
  checkK8sManifestText,
  runCheckK8sHygieneCli,
} from '../../../../packages/check/code-is-law/check-k8s-hygiene.mts'

test('checkK8sManifestText catches privileged containers, host namespaces, escalation, and :latest', () => {
  const clean = [
    '# deployment',
    'spec:',
    '  containers:',
    '    - image: ghcr.io/org/app:1.2.3',
    '      securityContext:',
    '        privileged: false',
    '        allowPrivilegeEscalation: false',
  ].join('\n')
  assert.deepEqual(checkK8sManifestText('k8s/app.yaml', clean), [])

  const bad = [
    'spec:',
    '  hostNetwork: true',
    '  containers:',
    '    - image: nginx:latest',
    '      securityContext:',
    '        privileged: true',
    '        allowPrivilegeEscalation: true',
  ].join('\n')
  assert.deepEqual(
    checkK8sManifestText('k8s/bad.yaml', bad).map(v => v.rule),
    [
      'k8s-host-namespace',
      'k8s-latest-image',
      'k8s-privileged-container',
      'k8s-privilege-escalation',
    ],
  )
})

test('checkK8sHygiene runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-k8s-'))
  try {
    assert.equal(runCheckK8sHygieneCli([], root), 0)

    mkdirSync(path.join(root, 'k8s'), { recursive: true })
    writeFileSync(
      path.join(root, 'k8s/ok.yaml'),
      'image: ghcr.io/org/app:1.0.0\n',
    )
    assert.equal(checkK8sHygiene(root).checkedFiles, 1)
    assert.equal(runCheckK8sHygieneCli([], root), 0)
    assert.equal(runCheckK8sHygieneCli(['--json'], root), 0)

    writeFileSync(path.join(root, 'k8s/bad.yml'), 'privileged: true\n')
    assert.equal(runCheckK8sHygieneCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-k8s-hygiene.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkK8sHygiene().ok, true)
})
