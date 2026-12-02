import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkFlakeLockText,
  checkFlakeNixText,
  checkNixFlake,
  runCheckNixFlakeCli,
} from '../../../../packages/check/code-is-law/check-nix-flake.mts'

test('checkFlakeNixText and checkFlakeLockText catch http:// URLs, --impure, unhashed fetches, and missing narHash', () => {
  const cleanNix = [
    '# nix flake',
    '{ inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-24.11";',
    '  src = builtins.fetchTarball { url = "https://example.com/a.tgz"; sha256 = "0abc"; }; }',
  ].join('\n')
  assert.deepEqual(checkFlakeNixText('flake.nix', cleanNix), [])

  const badNix = [
    '{ inputs.bad.url = "http://example.com/flake.tar.gz";',
    '  cmd = "nix build --impure";',
    '  src = builtins.fetchTarball "https://example.com/unhashed.tgz"; }',
  ].join('\n')
  assert.deepEqual(
    checkFlakeNixText('flake.nix', badNix).map(v => v.rule),
    ['nix-plaintext-http-url', 'nix-impure-flag', 'nix-unhashed-fetch'],
  )

  assert.deepEqual(
    checkFlakeLockText('flake.lock', '{bad').map(v => v.rule),
    ['invalid-flake-lock'],
  )
  assert.deepEqual(
    checkFlakeLockText('flake.lock', '[]').map(v => v.rule),
    ['invalid-flake-lock'],
  )
  assert.deepEqual(
    checkFlakeLockText('flake.lock', '{}').map(v => v.rule),
    ['invalid-flake-lock'],
  )
  assert.deepEqual(
    checkFlakeLockText(
      'flake.lock',
      JSON.stringify({
        nodes: {
          root: {},
          ok: { locked: { narHash: 'sha256-abc' } },
          bad: { locked: {} },
          unpinned: {},
        },
      }),
    ).map(v => v.rule),
    ['nix-lock-missing-nar-hash'],
  )
})

test('checkNixFlake scans flake.nix/flake.lock and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-nix-'))
  try {
    assert.equal(checkNixFlake(root).checkedFiles, 0)
    writeFileSync(path.join(root, 'flake.nix'), '{ inputs = {}; }\n')
    writeFileSync(
      path.join(root, 'flake.lock'),
      JSON.stringify({ nodes: { root: {} } }),
    )
    assert.equal(runCheckNixFlakeCli([], root), 0)
    assert.equal(runCheckNixFlakeCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'flake.nix'),
      '{ cmd = "nix build --impure"; }\n',
    )
    writeFileSync(path.join(root, 'flake.lock'), '{bad')
    assert.equal(runCheckNixFlakeCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkNixFlake().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-nix-flake.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
