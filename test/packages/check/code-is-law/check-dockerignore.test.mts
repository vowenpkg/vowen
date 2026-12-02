import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkDockerignore,
  checkDockerignoreText,
  runCheckDockerignoreCli,
} from '../../../../packages/check/code-is-law/check-dockerignore.mts'

test('checkDockerignoreText enforces .git/.env excludes and catches CRLF, backslashes, duplicates, and un-ignores', () => {
  assert.deepEqual(
    checkDockerignoreText('.dockerignore', '# docker\n.git\n.env*\nnode_modules\n'),
    [],
  )
  assert.deepEqual(
    checkDockerignoreText('.dockerignore', '*\n!dist/**\n'),
    [],
  )
  assert.deepEqual(
    checkDockerignoreText(
      '.dockerignore',
      'dist\\a\r\ndist\r\ndist\r\n!.env\r\n',
    ).map(v => v.rule),
    [
      'dockerignore-crlf',
      'dockerignore-backslash-separator',
      'dockerignore-duplicate-pattern',
      'dockerignore-exposes-sensitive',
      'dockerignore-missing-sensitive-exclude',
      'dockerignore-missing-sensitive-exclude',
    ],
  )
})

test('checkDockerignore scans .dockerignore and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-dockerignore-'))
  try {
    assert.equal(runCheckDockerignoreCli([], root), 0)
    writeFileSync(path.join(root, '.dockerignore'), '.git\n.env\n')
    assert.equal(runCheckDockerignoreCli([], root), 0)
    assert.equal(runCheckDockerignoreCli(['--json'], root), 0)

    writeFileSync(path.join(root, '.dockerignore'), 'node_modules\n')
    assert.equal(runCheckDockerignoreCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkDockerignore().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-dockerignore.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
