import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkCrossFileParity,
  runCheckCrossFileParityCli,
} from '../../../../packages/check/code-is-law/check-cross-file-parity.mts'

test('checkCrossFileParity detects drift across all 7 cross-file and cross-repo invariants', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-parity-'))
  try {
    assert.equal(runCheckCrossFileParityCli([], root), 0)

    mkdirSync(path.join(root, '.vowen/scripts/constants'), { recursive: true })
    mkdirSync(path.join(root, '.vowen/scripts/mcp/vowen'), { recursive: true })
    mkdirSync(path.join(root, '.config/mcp'), { recursive: true })
    mkdirSync(path.join(root, 'template/base/universal'), { recursive: true })

    writeFileSync(
      path.join(root, '.vowen/scripts/constants/soak.mts'),
      'export const SOAK_DAYS = 7\n',
    )
    writeFileSync(
      path.join(root, '.npmrc'),
      'registry=https://registry.example.com/\nmin-release-age=7\n',
    )
    writeFileSync(
      path.join(root, 'pnpm-workspace.yaml'),
      'minimumReleaseAge: 10080\n',
    )
    writeFileSync(path.join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n')
    writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({ name: 'demo', packageManager: 'pnpm@10.0.0' }),
    )
    writeFileSync(path.join(root, '.node-version'), '24.0.0\n')
    writeFileSync(
      path.join(root, '.mise.toml'),
      '[tools]\nnode = "24.0.0"\n[env]\nNPM_CONFIG_REGISTRY = "https://registry.example.com/"\n',
    )
    writeFileSync(
      path.join(root, '.config/fetch-allowlist.json'),
      JSON.stringify({
        hosts: [
          { host: 'api.github.com', scopes: ['runtime', 'fetch'] },
          { host: 'github.com', scopes: ['runtime'] },
          { host: 'fetch-only.example.com', scopes: ['fetch'] },
        ],
        allowDomains: ['api.github.com', 'github.com'],
      }),
    )
    writeFileSync(
      path.join(root, '.config/external-tools.json'),
      JSON.stringify({ tools: { cmake: { origin: 'gh-asset' } } }),
    )
    writeFileSync(path.join(root, '.config/mcp/launch-node.sh'), '#!/bin/sh\n')
    writeFileSync(path.join(root, '.vowen/scripts/mcp/vowen/run.mts'), 'export {}\n')
    writeFileSync(
      path.join(root, 'template/base/universal/.mcp.json'),
      JSON.stringify({
        mcpServers: {
          vowen: {
            args: [
              '.config/mcp/launch-node.sh',
              '.vowen/scripts/mcp/vowen/run.mts',
            ],
          },
          skipNull: null,
          skipNoArgs: {},
        },
      }),
    )

    assert.equal(runCheckCrossFileParityCli([], root), 0)
    assert.equal(runCheckCrossFileParityCli(['--json'], root), 0)

    // Introduce drift across all 7 invariants
    writeFileSync(
      path.join(root, 'pnpm-workspace.yaml'),
      'minimumReleaseAge: 1440\n',
    )
    writeFileSync(
      path.join(root, '.mise.toml'),
      '[tools]\nnode = "22.0.0"\n[env]\nNPM_CONFIG_REGISTRY = "https://other.example.com/"\n',
    )
    writeFileSync(
      path.join(root, '.config/fetch-allowlist.json'),
      JSON.stringify({
        hosts: [{ host: 'api.github.com', scopes: ['runtime'] }],
        allowDomains: ['stale.example.com'],
      }),
    )
    writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({ name: 'demo', packageManager: 'yarn@4.0.0' }),
    )
    writeFileSync(
      path.join(root, 'template/base/universal/.mcp.json'),
      JSON.stringify({
        mcpServers: {
          broken: { args: ['.vowen/scripts/mcp/missing/run.mts'] },
        },
      }),
    )

    const drifted = checkCrossFileParity(root)
    assert.equal(drifted.ok, false)
    assert.equal(drifted.checkedInvariants, 7)
    assert.deepEqual(
      drifted.violations.map(v => v.rule),
      [
        'parity-soak-window-drift',
        'parity-node-version-drift',
        'parity-npm-registry-drift',
        'parity-fetch-allowlist-drift',
        'parity-external-tools-allowlist',
        'parity-package-manager-lockfile',
        'parity-template-mcp-references',
      ],
    )
    assert.equal(runCheckCrossFileParityCli([], root), 1)

    // Edge cases: unknown packageManager, malformed/non-object JSON
    writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({ name: 'demo', packageManager: 'unknown@1.0.0' }),
    )
    writeFileSync(path.join(root, '.config/fetch-allowlist.json'), '{bad')
    assert.equal(checkCrossFileParity(root).violations.length, 4)
    writeFileSync(path.join(root, '.config/fetch-allowlist.json'), '[]')
    assert.equal(checkCrossFileParity(root).violations.length, 4)
    writeFileSync(path.join(root, '.config/fetch-allowlist.json'), '{}')
    assert.equal(checkCrossFileParity(root).violations.length, 4)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  // Live Vowen repo check!
  const live = checkCrossFileParity()
  assert.equal(live.ok, true)
  assert.equal(live.checkedInvariants, 7)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-cross-file-parity.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
