import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkKustomizeConfig,
  checkKustomizeText,
  runCheckKustomizeConfigCli,
} from '../../../../packages/check/code-is-law/check-kustomize-config.mts'

test('checkKustomizeText catches :latest newTag, plaintext http:// resources, inline secretGenerator literals, and alpha plugins', () => {
  const clean = [
    '# kustomize',
    'resources:',
    '  - deployment.yaml',
    'images:',
    '  - name: app',
    '    newTag: 1.4.2',
  ].join('\n')
  assert.deepEqual(checkKustomizeText('kustomization.yaml', clean), [])

  const bad = [
    'resources:',
    '  - http://example.com/base.yaml',
    'images:',
    '  - name: app',
    '    newTag: latest',
    'secretGenerator:',
    '  - name: db-creds',
    '    literals:',
    '      - password=secret',
    'enableAlphaPlugins: true',
  ].join('\n')
  assert.deepEqual(
    checkKustomizeText('kustomization.yaml', bad).map(v => v.rule),
    [
      'kustomize-plaintext-http-resource',
      'kustomize-latest-tag',
      'kustomize-inline-secret-literal',
      'kustomize-alpha-plugins',
    ],
  )
})

test('checkKustomizeConfig scans kustomization files and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-kustomize-'))
  try {
    assert.equal(checkKustomizeConfig(root).checkedFiles, 0)
    mkdirSync(path.join(root, 'k8s/base'), { recursive: true })
    writeFileSync(
      path.join(root, 'k8s/base/kustomization.yaml'),
      'resources:\n  - app.yaml\n',
    )
    assert.equal(runCheckKustomizeConfigCli([], root), 0)
    assert.equal(runCheckKustomizeConfigCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'k8s/base/kustomization.yml'),
      'images:\n  - newTag: latest\n',
    )
    assert.equal(runCheckKustomizeConfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkKustomizeConfig().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-kustomize-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
