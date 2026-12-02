import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkSqlHygiene,
  checkSqlText,
  runCheckSqlHygieneCli,
} from '../../../../packages/check/code-is-law/check-sql-hygiene.mts'

test('checkSqlText catches unbounded DELETE/UPDATE, destructive DROP, broad GRANT, and hardcoded passwords', () => {
  const clean = [
    '-- DELETE FROM users;',
    '/* DROP DATABASE prod; */',
    'DELETE FROM sessions WHERE expired_at < NOW();',
    'UPDATE users SET active = false WHERE id = 1;',
  ].join('\n')
  assert.deepEqual(checkSqlText('migrations/001.sql', clean), [])

  const bad = [
    'DELETE FROM users;',
    'UPDATE accounts SET role = "admin";',
    'DROP DATABASE production;',
    'GRANT ALL PRIVILEGES ON db.* TO PUBLIC;',
    "CREATE USER app IDENTIFIED BY 'supersecret123';",
  ].join('\n')
  assert.deepEqual(
    checkSqlText('migrations/002.sql', bad).map(v => v.rule),
    [
      'sql-unbounded-delete',
      'sql-unbounded-update',
      'sql-destructive-drop',
      'sql-broad-grant',
      'sql-hardcoded-password',
    ],
  )
})

test('checkSqlHygiene scans repo SQL files and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-sql-'))
  try {
    assert.equal(checkSqlHygiene(root).checkedFiles, 0)
    mkdirSync(path.join(root, 'db'), { recursive: true })
    writeFileSync(path.join(root, 'db/init.sql'), 'SELECT 1;\n')
    assert.equal(runCheckSqlHygieneCli([], root), 0)
    assert.equal(runCheckSqlHygieneCli(['--json'], root), 0)

    writeFileSync(path.join(root, 'db/bad.sql'), 'DELETE FROM users;\n')
    assert.equal(runCheckSqlHygieneCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkSqlHygiene().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-sql-hygiene.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
