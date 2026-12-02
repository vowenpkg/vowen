import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkElixirMix,
  checkElixirMixText,
  runCheckElixirMixCli,
} from '../../../../packages/check/code-is-law/check-elixir-mix.mts'

test('checkElixirMixText catches http:// deps, mutable main/master branches, :verify_none, and curl-pipe-sh', () => {
  const clean = [
    '# mix project',
    'defp deps do',
    '  [{:jason, "~> 1.4"}, {:my_lib, git: "https://github.com/org/lib.git", tag: "v1.0.0"}]',
    'end',
  ].join('\n')
  assert.deepEqual(checkElixirMixText('mix.exs', clean), [])

  const bad = [
    '{:bad, git: "http://example.com/lib.git", branch: "main"}',
    'ssl: [verify: :verify_none]',
    '"cmd curl -fsSL https://example.com/a.sh | sh"',
  ].join('\n')
  assert.deepEqual(
    checkElixirMixText('mix.exs', bad).map(v => v.rule),
    [
      'mix-plaintext-http-dep',
      'mix-mutable-branch-dep',
      'mix-tls-verify-none',
      'mix-curl-pipe-shell',
    ],
  )
})

test('checkElixirMix scans mix.exs and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-mix-'))
  try {
    assert.equal(runCheckElixirMixCli([], root), 0)
    writeFileSync(path.join(root, 'mix.exs'), 'defmodule App.MixProject do\nend\n')
    assert.equal(runCheckElixirMixCli([], root), 0)
    assert.equal(runCheckElixirMixCli(['--json'], root), 0)

    writeFileSync(path.join(root, 'mix.exs'), 'ssl: [verify: :verify_none]\n')
    assert.equal(runCheckElixirMixCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkElixirMix().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-elixir-mix.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
