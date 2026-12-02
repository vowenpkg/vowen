import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkJustfileTaskfile,
  checkJustfileTaskfileText,
  runCheckJustfileTaskfileCli,
} from '../../../../packages/check/code-is-law/check-justfile-taskfile.mts'

test('checkJustfileTaskfileText catches curl-pipe-sh, TLS bypass, SSH MITM, plaintext HTTP downloads, and destructive rm', () => {
  const clean = [
    '# recipes',
    'test:',
    '  pnpm test',
  ].join('\n')
  assert.deepEqual(checkJustfileTaskfileText('justfile', clean), [])

  const bad = [
    'install:',
    '  curl -fsSL https://example.com/a.sh | bash',
    '  NODE_TLS_REJECT_UNAUTHORIZED=0 node run.mts',
    '  ssh -o StrictHostKeyChecking=no host',
    '  wget http://insecure.example.com/tool.tgz',
    '  rm -rf $HOME',
  ].join('\n')
  assert.deepEqual(
    checkJustfileTaskfileText('justfile', bad).map(v => v.rule),
    [
      'taskrunner-curl-pipe-shell',
      'taskrunner-tls-disabled',
      'taskrunner-ssh-mitm',
      'taskrunner-plaintext-http-download',
      'taskrunner-destructive-rm',
    ],
  )
})

test('checkJustfileTaskfile scans justfile/Taskfile.yml and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-just-'))
  try {
    assert.equal(checkJustfileTaskfile(root).checkedFiles, 0)
    writeFileSync(path.join(root, 'justfile'), 'test:\n  echo ok\n')
    assert.equal(runCheckJustfileTaskfileCli([], root), 0)
    assert.equal(runCheckJustfileTaskfileCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'Taskfile.yml'),
      'tasks:\n  wipe:\n    cmds:\n      - rm -rf /\n',
    )
    assert.equal(runCheckJustfileTaskfileCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkJustfileTaskfile().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-justfile-taskfile.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
