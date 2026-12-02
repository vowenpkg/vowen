import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  MIN_RELEASE_AGE_MINUTES,
  checkSupplyChainConfig,
  runCheckSupplyChainConfigCli,
} from '../../../../packages/check/code-is-law/check-supply-chain-config.mts'

test('checkSupplyChainConfig enforces 7-day minimumReleaseAge, no Corepack packageManager, no npm-run-all, and pinned deps', () => {
  assert.equal(MIN_RELEASE_AGE_MINUTES, 10_080)
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-supply-chain-'))
  try {
    writeFileSync(
      path.join(root, 'pnpm-workspace.yaml'),
      'packages:\n  - packages/*\nminimumReleaseAge: 10080\n',
    )
    writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({
        name: 'demo',
        dependencies: { foo: '1.2.3' },
        devEngines: { packageManager: { name: 'pnpm', version: '>=12' } },
      }),
    )
    mkdirSync(path.join(root, 'packages/a'), { recursive: true })
    writeFileSync(
      path.join(root, 'packages/a/package.json'),
      JSON.stringify({ name: '@demo/a', dependencies: { bar: '^2.0.0' } }),
    )
    assert.equal(checkSupplyChainConfig(root).ok, true)
    assert.equal(runCheckSupplyChainConfigCli([], root), 0)
    assert.equal(runCheckSupplyChainConfigCli(['--json'], root), 0)

    // Violate all 3 rules
    writeFileSync(
      path.join(root, 'pnpm-workspace.yaml'),
      'packages:\n  - packages/*\n',
    )
    writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({
        name: 'demo',
        packageManager: 'pnpm@12.0.0',
        dependencies: {
          wild: '*',
          tag: 'latest',
          gitdep: 'git+https://example.com/repo.git',
        },
        devDependencies: { nonString: 123 },
      }),
    )
    const bad = checkSupplyChainConfig(root)
    assert.equal(bad.ok, false)
    assert.deepEqual(
      bad.violations.map(v => v.rule),
      [
        'missing-minimum-release-age',
        'corepack-package-manager-field',
        'unsafe-dependency-spec',
        'unsafe-dependency-spec',
        'unsafe-dependency-spec',
      ],
    )
    assert.equal(runCheckSupplyChainConfigCli([], root), 1)

    // Violate 7-day floor and forbidden npm-run-all2 dep
    writeFileSync(
      path.join(root, 'pnpm-workspace.yaml'),
      'packages:\n  - packages/*\nminimumReleaseAge: 4320\n',
    )
    writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({
        name: 'demo',
        devDependencies: { 'npm-run-all2': '8.0.0' },
      }),
    )
    const shortSoak = checkSupplyChainConfig(root)
    assert.deepEqual(
      shortSoak.violations.map(v => v.rule),
      ['minimum-release-age-below-7d', 'forbidden-npm-run-all-dep'],
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('check-supply-chain-config CLI executes on live repo and --describe', () => {
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-supply-chain-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.match(desc.stdout, /minimumReleaseAge/)

  const live = checkSupplyChainConfig()
  assert.equal(live.ok, true)
})
