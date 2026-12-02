import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkBazelConfig,
  checkBazelText,
  runCheckBazelConfigCli,
} from '../../../../packages/check/code-is-law/check-bazel-config.mts'

test('checkBazelText catches http:// URLs, unhashed http_archive, mutable git branch, and --insecure flags', () => {
  const clean = [
    '# bazel',
    'http_archive(name = "rules_cc", urls = ["https://example.com/a.tgz"], sha256 = "abc")',
  ].join('\n')
  assert.deepEqual(checkBazelText('WORKSPACE.bazel', clean), [])

  const bad = [
    'http_archive(name = "bad", urls = ["http://example.com/a.tgz"])',
    'git_repository(name = "repo", branch = "main")',
    'build --insecure',
  ].join('\n')
  assert.deepEqual(
    checkBazelText('WORKSPACE', bad).map(v => v.rule),
    [
      'bazel-plaintext-http-url',
      'bazel-mutable-git-branch',
      'bazel-insecure-flag',
      'bazel-unhashed-http-archive',
    ],
  )
})

test('checkBazelConfig scans Bazel workspace/rc files and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-bazel-'))
  try {
    assert.equal(checkBazelConfig(root).checkedFiles, 0)
    writeFileSync(path.join(root, 'MODULE.bazel'), 'module(name = "demo")\n')
    assert.equal(runCheckBazelConfigCli([], root), 0)
    assert.equal(runCheckBazelConfigCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'WORKSPACE'),
      'http_archive(name = "x", urls = ["https://example.com/x.tgz"])\n',
    )
    writeFileSync(path.join(root, '.bazelrc'), 'build --insecure\n')
    assert.equal(runCheckBazelConfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkBazelConfig().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-bazel-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
