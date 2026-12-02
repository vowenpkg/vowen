import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkHtaccessConfig,
  checkHtaccessText,
  runCheckHtaccessConfigCli,
} from '../../../../packages/check/code-is-law/check-htaccess-config.mts'

test('checkHtaccessText catches directory Indexes, ServerSignature On, insecure PHP flags, and wildcard CORS+credentials', () => {
  const clean = [
    '# apache',
    'Options -Indexes',
    'ServerSignature Off',
  ].join('\n')
  assert.deepEqual(checkHtaccessText('.htaccess', clean), [])

  const bad = [
    'Options +Indexes',
    'ServerSignature On',
    'php_flag display_errors on',
    'Header set Access-Control-Allow-Origin "*"',
    'Header set Access-Control-Allow-Credentials "true"',
  ].join('\n')
  assert.deepEqual(
    checkHtaccessText('.htaccess', bad).map(v => v.rule),
    [
      'htaccess-directory-indexes',
      'htaccess-server-signature-on',
      'htaccess-insecure-php-flag',
      'htaccess-wildcard-cors-credentials',
    ],
  )
})

test('checkHtaccessConfig scans .htaccess files and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-htaccess-'))
  try {
    assert.equal(checkHtaccessConfig(root).checkedFiles, 0)
    mkdirSync(path.join(root, 'public'), { recursive: true })
    writeFileSync(path.join(root, 'public/.htaccess'), 'Options -Indexes\n')
    assert.equal(runCheckHtaccessConfigCli([], root), 0)
    assert.equal(runCheckHtaccessConfigCli(['--json'], root), 0)

    writeFileSync(path.join(root, 'public/.htaccess'), 'Options +Indexes\n')
    assert.equal(runCheckHtaccessConfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkHtaccessConfig().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-htaccess-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
