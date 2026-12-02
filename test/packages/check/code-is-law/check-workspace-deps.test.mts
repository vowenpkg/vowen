import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkWorkspaceDeps,
  checkWorkspaceDepsManifest,
  runCheckWorkspaceDepsCli,
} from '../../../../packages/check/code-is-law/check-workspace-deps.mts'

test('checkWorkspaceDepsManifest catches http://, link:/file:/, and */latest specifiers', () => {
  assert.deepEqual(
    checkWorkspaceDepsManifest('package.json', {
      dependencies: { a: '1.2.3', b: 'workspace:*' },
      devDependencies: { c: '^2.0.0' },
    }),
    [],
  )
  assert.deepEqual(
    checkWorkspaceDepsManifest('package.json', {
      dependencies: {
        a: 'http://evil.example/a.tgz',
        b: 'link:../local',
        c: 'file:/Users/me/pkg',
        d: '*',
        e: 'latest',
      },
    }).map(v => v.rule),
    [
      'dep-plaintext-http',
      'dep-local-link-or-abs-file',
      'dep-local-link-or-abs-file',
      'dep-wildcard-or-latest',
      'dep-wildcard-or-latest',
    ],
  )
})

test('checkWorkspaceDeps scans temp fixtures and passes live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-wsdeps-'))
  try {
    assert.equal(runCheckWorkspaceDepsCli([], root), 0)

    mkdirSync(path.join(root, 'packages/a'), { recursive: true })
    mkdirSync(path.join(root, 'packages/b'), { recursive: true })
    writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({ dependencies: { ok: '1.0.0' } }),
    )
    writeFileSync(path.join(root, 'packages/a/package.json'), '{bad json')
    writeFileSync(path.join(root, 'packages/b/package.json'), '[]')
    assert.equal(checkWorkspaceDeps(root).checkedManifests, 1)
    assert.equal(runCheckWorkspaceDepsCli([], root), 0)
    assert.equal(runCheckWorkspaceDepsCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'packages/a/package.json'),
      JSON.stringify({ dependencies: { bad: 'latest' } }),
    )
    assert.equal(runCheckWorkspaceDepsCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-workspace-deps.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkWorkspaceDeps().ok, true)
})
