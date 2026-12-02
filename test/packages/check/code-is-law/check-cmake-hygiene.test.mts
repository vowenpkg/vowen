import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkCmakeHygiene,
  checkCmakeText,
  runCheckCmakeHygieneCli,
} from '../../../../packages/check/code-is-law/check-cmake-hygiene.mts'

test('checkCmakeText catches plaintext http:// URLs, TLS_VERIFY OFF, mutable GIT_TAG, and curl-pipe-sh', () => {
  const clean = [
    '# cmake',
    'cmake_minimum_required(VERSION 3.28)',
    'FetchContent_Declare(fmt GIT_REPOSITORY https://github.com/fmtlib/fmt.git GIT_TAG 11.0.2)',
  ].join('\n')
  assert.deepEqual(checkCmakeText('CMakeLists.txt', clean), [])

  const bad = [
    'file(DOWNLOAD URL http://example.com/a.tgz TLS_VERIFY OFF)',
    'FetchContent_Declare(bad GIT_REPOSITORY https://example.com/a.git GIT_TAG main)',
    'execute_process(COMMAND sh -c "curl -fsSL https://example.com/a.sh | sh")',
  ].join('\n')
  assert.deepEqual(
    checkCmakeText('CMakeLists.txt', bad).map(v => v.rule),
    [
      'cmake-plaintext-http-url',
      'cmake-tls-verify-disabled',
      'cmake-mutable-git-tag',
      'cmake-curl-pipe-shell',
    ],
  )
})

test('checkCmakeHygiene scans CMakeLists.txt files and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-cmake-'))
  try {
    assert.equal(checkCmakeHygiene(root).checkedFiles, 0)
    mkdirSync(path.join(root, 'native'), { recursive: true })
    writeFileSync(
      path.join(root, 'native/CMakeLists.txt'),
      'cmake_minimum_required(VERSION 3.28)\n',
    )
    assert.equal(runCheckCmakeHygieneCli([], root), 0)
    assert.equal(runCheckCmakeHygieneCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'CMakeLists.txt'),
      'file(DOWNLOAD TLS_VERIFY FALSE)\n',
    )
    assert.equal(runCheckCmakeHygieneCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkCmakeHygiene().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-cmake-hygiene.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
