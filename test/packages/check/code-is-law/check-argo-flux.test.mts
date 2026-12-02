import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkArgoFlux,
  checkArgoFluxText,
  runCheckArgoFluxCli,
} from '../../../../packages/check/code-is-law/check-argo-flux.mts'

test('checkArgoFluxText catches insecure TLS, plaintext http:// repoURL, and wildcard clusterResourceWhitelist', () => {
  const clean = [
    '# argocd',
    'spec:',
    '  source:',
    '    repoURL: https://github.com/org/repo.git',
  ].join('\n')
  assert.deepEqual(checkArgoFluxText('argocd/app.yaml', clean), [])

  const bad = [
    'spec:',
    '  source:',
    '    repoURL: http://git.example.com/repo.git',
    '  insecure: true',
    '  clusterResourceWhitelist:',
    '    - group: "*"',
    '      kind: "*"',
  ].join('\n')
  assert.deepEqual(
    checkArgoFluxText('argocd/proj.yaml', bad).map(v => v.rule),
    [
      'gitops-plaintext-repo-url',
      'gitops-tls-insecure',
      'gitops-wildcard-cluster-whitelist',
    ],
  )
})

test('checkArgoFlux scans argocd/flux/gitops manifests and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-gitops-'))
  try {
    assert.equal(checkArgoFlux(root).checkedFiles, 0)
    mkdirSync(path.join(root, 'argocd'), { recursive: true })
    writeFileSync(
      path.join(root, 'argocd/app.yaml'),
      'repoURL: https://github.com/org/app.git\n',
    )
    assert.equal(runCheckArgoFluxCli([], root), 0)
    assert.equal(runCheckArgoFluxCli(['--json'], root), 0)

    mkdirSync(path.join(root, 'flux'), { recursive: true })
    writeFileSync(path.join(root, 'flux/bad.yml'), 'skipVerify: true\n')
    assert.equal(runCheckArgoFluxCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkArgoFlux().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-argo-flux.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
