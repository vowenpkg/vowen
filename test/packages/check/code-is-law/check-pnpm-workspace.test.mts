import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkPnpmWorkspace,
  checkPnpmWorkspaceText,
  runCheckPnpmWorkspaceCli,
} from '../../../../packages/check/code-is-law/check-pnpm-workspace.mts'

test('checkPnpmWorkspaceText catches duplicate packages, parent traversal, plaintext URLs, and conflicts', () => {
  const clean = [
    '# workspace',
    'packages:',
    '  - packages/*',
    'minimumReleaseAge: 10080',
  ].join('\n')
  assert.deepEqual(checkPnpmWorkspaceText(clean), [])

  const bad = [
    '<<<<<<< HEAD',
    'packages:',
    '  - packages/*',
    '  - packages/*',
    '  - ../outside/*',
    'overrides:',
    '  foo: http://evil.example/foo.tgz',
  ].join('\n')
  assert.deepEqual(
    checkPnpmWorkspaceText(bad).map(v => v.rule),
    [
      'workspace-conflict-marker',
      'workspace-duplicate-package',
      'workspace-parent-traversal',
      'workspace-plaintext-url',
    ],
  )
})

test('checkPnpmWorkspace runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-pnpmws-'))
  try {
    assert.equal(checkPnpmWorkspace(root).present, false)
    assert.equal(runCheckPnpmWorkspaceCli([], root), 0)

    writeFileSync(
      path.join(root, 'pnpm-workspace.yaml'),
      'packages:\n  - packages/*\n',
    )
    assert.equal(runCheckPnpmWorkspaceCli([], root), 0)
    assert.equal(runCheckPnpmWorkspaceCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'pnpm-workspace.yaml'),
      'packages:\n  - ../escape\n',
    )
    assert.equal(runCheckPnpmWorkspaceCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-pnpm-workspace.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkPnpmWorkspace().ok, true)
})
