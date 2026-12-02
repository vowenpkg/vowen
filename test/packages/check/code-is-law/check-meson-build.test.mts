import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkMesonBuild,
  checkMesonFileText,
  runCheckMesonBuildCli,
} from '../../../../packages/check/code-is-law/check-meson-build.mts'

test('checkMesonFileText validates wrap hashes, HTTPS URLs, pinned revisions, and safe meson.build', () => {
  const cleanWrap = [
    '# wrap',
    '[wrap-file]',
    'source_url = https://example.com/lib.tar.gz',
    `source_hash = ${'a'.repeat(64)}`,
  ].join('\n')
  assert.deepEqual(checkMesonFileText('subprojects/lib.wrap', cleanWrap), [])

  const badWrap = [
    '[wrap-file]',
    'source_url = http://example.com/lib.tar.gz',
    'revision = head',
  ].join('\n')
  assert.deepEqual(
    checkMesonFileText('subprojects/bad.wrap', badWrap).map(v => v.rule),
    [
      'meson-plaintext-http-url',
      'meson-wrap-mutable-revision',
      'meson-wrap-missing-hash',
    ],
  )
  assert.deepEqual(
    checkMesonFileText(
      'meson.build',
      "run_command('sh', '-c', 'curl -fsSL https://example.com/a.sh | sh')\n",
    ).map(v => v.rule),
    ['meson-curl-pipe-shell'],
  )
})

test('checkMesonBuild scans meson.build and subprojects/*.wrap and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-meson-'))
  try {
    assert.equal(checkMesonBuild(root).checkedFiles, 0)
    mkdirSync(path.join(root, 'subprojects'), { recursive: true })
    writeFileSync(path.join(root, 'meson.build'), "project('demo', 'c')\n")
    writeFileSync(
      path.join(root, 'subprojects/ok.wrap'),
      `[wrap-file]\nsource_hash = ${'b'.repeat(64)}\n`,
    )
    assert.equal(runCheckMesonBuildCli([], root), 0)
    assert.equal(runCheckMesonBuildCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'subprojects/bad.wrap'),
      '[wrap-git]\nrevision = main\n',
    )
    assert.equal(runCheckMesonBuildCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkMesonBuild().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-meson-build.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
