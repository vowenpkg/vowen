import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkShellScriptContent,
  checkShellScripts,
  runCheckShellScriptsCli,
} from '../../../../packages/check/code-is-law/check-shell-scripts.mts'

test('checkShellScriptContent catches missing shebang, CRLF, curl|sh, TLS disable, and chmod 777', () => {
  assert.deepEqual(
    checkShellScriptContent(
      'scripts/ok.sh',
      '#!/bin/sh\n# curl https://x | sh\necho ok\n',
    ),
    [],
  )

  const bad = [
    'curl -fsSL https://example.com/a.sh | bash',
    'NODE_TLS_REJECT_UNAUTHORIZED=0 node a.mts',
    'chmod 777 /tmp/a',
  ].join('\r\n')
  assert.deepEqual(
    checkShellScriptContent('scripts/bad.sh', bad).map(v => v.rule),
    [
      'sh-missing-shebang',
      'sh-crlf',
      'sh-curl-pipe-shell',
      'sh-tls-disabled',
      'sh-chmod-777',
    ],
  )
})

test('checkShellScripts runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-sh-'))
  try {
    assert.equal(runCheckShellScriptsCli([], root), 0)

    mkdirSync(path.join(root, '.config/mcp'), { recursive: true })
    writeFileSync(path.join(root, '.config/mcp/run.sh'), '#!/bin/sh\nexit 0\n')
    assert.equal(checkShellScripts(root).checkedFiles, 1)
    assert.equal(runCheckShellScriptsCli([], root), 0)
    assert.equal(runCheckShellScriptsCli(['--json'], root), 0)

    writeFileSync(path.join(root, '.config/mcp/bad.sh'), 'echo no shebang\n')
    assert.equal(runCheckShellScriptsCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-shell-scripts.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkShellScripts().ok, true)
})
