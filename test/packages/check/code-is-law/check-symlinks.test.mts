import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkSymlinks,
  runCheckSymlinksCli,
} from '../../../../packages/check/code-is-law/check-symlinks.mts'

test('checkSymlinks allows valid internal symlinks and flags broken or escaping symlinks', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-symlinks-'))
  try {
    assert.equal(runCheckSymlinksCli([], root), 0)

    mkdirSync(path.join(root, 'src/sub'), { recursive: true })
    writeFileSync(path.join(root, 'src/real.mts'), 'export const a = 1\n')
    symlinkSync('../real.mts', path.join(root, 'src/sub/link.mts'))
    assert.equal(checkSymlinks(root).checkedSymlinks, 1)
    assert.equal(runCheckSymlinksCli([], root), 0)
    assert.equal(runCheckSymlinksCli(['--json'], root), 0)

    symlinkSync('./missing.mts', path.join(root, 'src/broken.mts'))
    symlinkSync('/etc/hosts', path.join(root, 'src/escape.mts'))
    const bad = checkSymlinks(root)
    assert.equal(bad.ok, false)
    assert.deepEqual(
      bad.violations.map(v => v.rule).toSorted(),
      ['symlink-broken', 'symlink-escapes-repo'],
    )
    assert.equal(runCheckSymlinksCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-symlinks.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkSymlinks().ok, true)
})
