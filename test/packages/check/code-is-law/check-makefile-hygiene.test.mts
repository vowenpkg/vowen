import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkMakefileHygiene,
  checkMakefileText,
  runCheckMakefileHygieneCli,
} from '../../../../packages/check/code-is-law/check-makefile-hygiene.mts'

test('checkMakefileText catches curl|sh, TLS disable, chmod 777, and hardcoded secrets', () => {
  const clean = [
    '# build',
    'API_TOKEN := $(ENV_TOKEN)',
    'build:',
    '\tpnpm build',
  ].join('\n')
  assert.deepEqual(checkMakefileText('Makefile', clean), [])

  const bad = [
    'export API_SECRET=supersecret',
    'install:',
    '\tcurl -s https://example.com/a.sh | bash',
    '\tcurl -k https://example.com',
    '\tchmod 777 ./dist',
  ].join('\n')
  assert.deepEqual(
    checkMakefileText('Makefile', bad).map(v => v.rule),
    [
      'makefile-hardcoded-secret',
      'makefile-curl-pipe-shell',
      'makefile-tls-disabled',
      'makefile-chmod-777',
    ],
  )
})

test('checkMakefileHygiene runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-make-'))
  try {
    assert.equal(runCheckMakefileHygieneCli([], root), 0)

    writeFileSync(path.join(root, 'Makefile'), 'test:\n\tpnpm test\n')
    assert.equal(checkMakefileHygiene(root).checkedFiles, 1)
    assert.equal(runCheckMakefileHygieneCli([], root), 0)
    assert.equal(runCheckMakefileHygieneCli(['--json'], root), 0)

    writeFileSync(path.join(root, 'GNUmakefile'), 'bad:\n\tchmod 777 .\n')
    assert.equal(runCheckMakefileHygieneCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-makefile-hygiene.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkMakefileHygiene().ok, true)
})
