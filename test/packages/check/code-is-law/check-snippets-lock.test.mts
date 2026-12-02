import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkSnippetsLock,
  checkSnippetsLockText,
  runCheckSnippetsLockCli,
} from '../../../../packages/check/code-is-law/check-snippets-lock.mts'

test('checkSnippetsLockText validates JSON, schemaVersion, SHA-256 digests, and target files', () => {
  const sha = 'a'.repeat(64)
  assert.deepEqual(
    checkSnippetsLockText('{bad', '.').violations.map(v => v.rule),
    ['snippets-lock-invalid-json'],
  )
  assert.deepEqual(
    checkSnippetsLockText('[]', '.').violations.map(v => v.rule),
    ['snippets-lock-invalid-json'],
  )

  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-snips-'))
  try {
    writeFileSync(path.join(root, '.oxlintrc.json'), '{}\n')
    assert.deepEqual(
      checkSnippetsLockText(
        JSON.stringify({
          schemaVersion: 1,
          sources: { ignored: 'x', grp: { 'a.json': sha } },
          files: { '.oxlintrc.json': { sha256: sha } },
        }),
        root,
      ),
      { checkedFiles: 1, violations: [] },
    )

    assert.deepEqual(
      checkSnippetsLockText(
        JSON.stringify({
          schemaVersion: 0,
          sources: { grp: { 'a.json': 'not-a-sha' } },
          files: { 'missing.json': { sha256: 'short' } },
        }),
        root,
      ).violations.map(v => v.rule),
      [
        'snippets-lock-invalid-version',
        'snippets-lock-invalid-sha256',
        'snippets-lock-invalid-sha256',
        'snippets-lock-missing-file',
      ],
    )

    assert.equal(checkSnippetsLock(root).present, false)
    assert.equal(runCheckSnippetsLockCli([], root), 0)

    mkdirSync(path.join(root, '.vowen'), { recursive: true })
    writeFileSync(
      path.join(root, '.vowen/snippets.lock.json'),
      JSON.stringify({
        schemaVersion: 1,
        files: { '.oxlintrc.json': { sha256: sha } },
      }),
    )
    assert.equal(runCheckSnippetsLockCli([], root), 0)
    assert.equal(runCheckSnippetsLockCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, '.vowen/snippets.lock.json'),
      JSON.stringify({ schemaVersion: 0 }),
    )
    assert.equal(runCheckSnippetsLockCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-snippets-lock.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkSnippetsLock().ok, true)
})
