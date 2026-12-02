import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkGithookContent,
  checkGithooks,
  runCheckGithooksCli,
} from '../../../../packages/check/codify/check-githooks.mts'

test('checkGithookContent checks shebang, executable mode, LF, and unsafe commands', () => {
  assert.deepEqual(
    checkGithookContent('.githooks/pre-commit', '#!/bin/sh\necho ok\n', true),
    [],
  )

  const bad = 'echo hi\r\ncurl -s https://example.com/a.sh | sh\r\n'
  assert.deepEqual(
    checkGithookContent('.githooks/bad', bad, false).map(v => v.rule),
    [
      'githook-missing-shebang',
      'githook-not-executable',
      'githook-crlf',
      'githook-unsafe-command',
    ],
  )
})

test('checkGithooks runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-githooks-'))
  try {
    assert.equal(runCheckGithooksCli([], root), 0)

    mkdirSync(path.join(root, '.githooks/subdir'), { recursive: true })
    writeFileSync(path.join(root, '.githooks/README.md'), '# Hooks\n')
    const hookFile = path.join(root, '.githooks/pre-commit')
    writeFileSync(hookFile, '#!/bin/sh\nexit 0\n')
    chmodSync(hookFile, 0o755)
    assert.equal(checkGithooks(root).checkedHooks, 1)
    assert.equal(runCheckGithooksCli([], root), 0)
    assert.equal(runCheckGithooksCli(['--json'], root), 0)

    chmodSync(hookFile, 0o644)
    assert.equal(runCheckGithooksCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/codify/check-githooks.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkGithooks().ok, true)
})

test('checkGithooks flags unknown Vowen dispatch.cjs handler names and missing check script arguments', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-githooks-dispatch-'))
  try {
    mkdirSync(path.join(root, '.githooks'), { recursive: true })
    mkdirSync(path.join(root, '.vowen/scripts/hooks'), { recursive: true })
    writeFileSync(
      path.join(root, '.vowen/scripts/hooks/dispatch.cjs'),
      'function check(args) {}\nfunction main() {\n  const handlers = { check }\n}\n',
    )

    const hookFile = path.join(root, '.githooks/pre-commit')
    writeFileSync(
      hookFile,
      '#!/bin/sh\nset -eu\nexec node .vowen/scripts/hooks/dispatch.cjs pre-commit "$@"\n',
    )
    chmodSync(hookFile, 0o755)
    const broken = checkGithooks(root)
    assert.equal(broken.ok, false)
    assert.equal(broken.violations[0]?.rule, 'githook-invalid-vowen-dispatch')
    assert.match(broken.violations[0]?.message ?? '', /pre-commit/u)

    // Calling `dispatch.cjs check` without a script path also fails
    writeFileSync(
      hookFile,
      '#!/bin/sh\nset -eu\nexec node .vowen/scripts/hooks/dispatch.cjs check "$@"\n',
    )
    const missingScript = checkGithooks(root)
    assert.equal(missingScript.ok, false)
    assert.equal(
      missingScript.violations[0]?.rule,
      'githook-invalid-vowen-dispatch',
    )

    // Valid dispatch to `check <script> [args...]` with file-existence guard passes
    writeFileSync(
      hookFile,
      [
        '#!/bin/sh',
        'set -eu',
        '[ -f .vowen/scripts/hooks/dispatch.cjs ] || exit 0',
        'node .vowen/scripts/hooks/dispatch.cjs check .vowen/scripts/repository/commands.mts format:check --staged',
        'node .vowen/scripts/hooks/dispatch.cjs check .vowen/scripts/repository/commands.mts lint --staged',
        '',
      ].join('\n'),
    )
    assert.equal(checkGithooks(root).ok, true)

    // Quoted unknown handler name, missing handler, trailing comment after check, and variable indirection all fail
    writeFileSync(
      hookFile,
      '#!/bin/sh\nexec node .vowen/scripts/hooks/dispatch.cjs "pre-commit" "$@"\n',
    )
    assert.equal(checkGithooks(root).ok, false)

    writeFileSync(
      hookFile,
      '#!/bin/sh\nexec node .vowen/scripts/hooks/dispatch.cjs\n',
    )
    assert.equal(checkGithooks(root).ok, false)

    writeFileSync(
      hookFile,
      '#!/bin/sh\nnode .vowen/scripts/hooks/dispatch.cjs check # missing script\n',
    )
    assert.equal(checkGithooks(root).ok, false)

    writeFileSync(
      hookFile,
      '#!/bin/sh\nDISPATCH=".vowen/scripts/hooks/dispatch.cjs"\nexec node "$DISPATCH" pre-commit "$@"\n',
    )
    assert.equal(checkGithooks(root).ok, false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
