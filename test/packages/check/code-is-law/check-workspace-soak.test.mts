import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkWorkspaceSoak,
  parseSoakExcludes,
  pruneSoakExcludes,
  runCheckWorkspaceSoakCli,
} from '../../../../packages/check/code-is-law/check-workspace-soak.mts'

test('parseSoakExcludes parses single, OR-chained, and removable-dated entries', () => {
  const yaml = [
    'packages:',
    '  - packages/*',
    'minimumReleaseAgeExclude:',
    '  # published: 2026-11-13 | removable: 2026-11-20',
    "  - 'agent-desktop@1.3.1'",
    '',
    '  - oxfmt@0.81.0 || 0.82.0',
    '  - no-version-pkg',
    'overrides:',
    '  foo: 1.0.0',
  ].join('\n')
  const entries = parseSoakExcludes(yaml)
  assert.equal(entries.length, 2)
  assert.equal(entries[0]?.removableDate, '2026-11-20')
  assert.deepEqual(entries[1]?.versions, ['0.81.0', '0.82.0'])
})

test('checkWorkspaceSoak catches expired, duplicate, and stale exclusions', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-soak-check-'))
  try {
    assert.equal(checkWorkspaceSoak(root).present, false)

    writeFileSync(
      path.join(root, 'pnpm-workspace.yaml'),
      [
        'minimumReleaseAgeExclude:',
        '  # published: 2026-12-05 | removable: 2026-12-12',
        "  - 'oxfmt@0.82.0'",
      ].join('\n'),
    )
    writeFileSync(
      path.join(root, 'pnpm-lock.yaml'),
      'packages:\n  oxfmt@0.82.0:\n    resolution: {}\n',
    )
    assert.equal(checkWorkspaceSoak(root, { today: '2026-12-07' }).ok, true)
    assert.equal(runCheckWorkspaceSoakCli(['--today', '2026-12-07'], root), 0)
    assert.equal(
      runCheckWorkspaceSoakCli(['--today', '2026-12-07', '--json'], root),
      0,
    )

    writeFileSync(
      path.join(root, 'pnpm-workspace.yaml'),
      [
        'minimumReleaseAgeExclude:',
        '  # published: 2026-11-13 | removable: 2026-11-20',
        "  - 'oxfmt@0.81.0 || 0.82.0'",
        "  - 'oxfmt@0.82.0'",
      ].join('\n'),
    )
    const bad = checkWorkspaceSoak(root, { today: '2026-12-07' })
    assert.equal(bad.ok, false)
    assert.deepEqual(
      bad.violations.map(v => v.rule),
      ['expired-soak-exclude', 'stale-soak-version', 'duplicate-soak-exclude'],
    )
    assert.equal(runCheckWorkspaceSoakCli(['--today', '2026-12-07'], root), 1)

    // --prune removes expired, stale, and duplicate entries in-place
    const prunedYaml = pruneSoakExcludes(
      [
        'minimumReleaseAgeExclude:',
        '  # regular comment without removable date',
        '  # published: 2026-11-13 | removable: 2026-11-20',
        "  - 'agent-desktop@1.3.1'",
        '  # published: 2026-12-05 | removable: 2026-12-12',
        "  - '@oxfmt/binding-darwin-arm64@0.81.0 || 0.82.0'",
        '  - oxfmt@0.81.0 || 0.82.0',
        '  - oxfmt@0.82.0',
        '  - bare-pkg',
        '  # removable: 2026-12-12',
        'overrides:',
        '  a: 1',
      ].join('\n'),
      "packages:\n  '@oxfmt/binding-darwin-arm64@0.82.0': {}\n  oxfmt@0.82.0: {}\n",
      { today: '2026-12-07' },
    )
    assert.equal(
      pruneSoakExcludes('minimumReleaseAgeExclude:\n  - foo@1.0.0\n', '')
        .changed,
      false,
    )
    assert.equal(prunedYaml.changed, true)
    assert.ok(
      prunedYaml.updatedYaml.includes(
        "  - '@oxfmt/binding-darwin-arm64@0.82.0'",
      ),
    )
    assert.ok(prunedYaml.updatedYaml.includes('  - oxfmt@0.82.0'))
    assert.ok(!prunedYaml.updatedYaml.includes('agent-desktop'))
    assert.ok(!prunedYaml.updatedYaml.includes('0.81.0'))

    assert.equal(
      runCheckWorkspaceSoakCli(
        ['--prune', '--today', '2026-12-07', '--json'],
        root,
      ),
      0,
    )
    assert.equal(
      runCheckWorkspaceSoakCli(['--prune', '--today', '2026-12-07'], root),
      0,
    )
    const afterPrune = readFileSync(
      path.join(root, 'pnpm-workspace.yaml'),
      'utf8',
    )
    assert.ok(!afterPrune.includes('0.81.0'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('check-workspace-soak CLI executes via --describe', () => {
  const emptyRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-soak-empty-'))
  try {
    assert.equal(runCheckWorkspaceSoakCli(['--prune'], emptyRoot), 0)
    writeFileSync(
      path.join(emptyRoot, 'pnpm-workspace.yaml'),
      'minimumReleaseAgeExclude:\n  - foo@1.0.0\n',
    )
    assert.equal(checkWorkspaceSoak(emptyRoot).ok, true)
    assert.equal(runCheckWorkspaceSoakCli([], emptyRoot), 0)
    assert.equal(runCheckWorkspaceSoakCli(['--prune'], emptyRoot), 0)
  } finally {
    rmSync(emptyRoot, { recursive: true, force: true })
  }

  const res = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-workspace-soak.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(res.status, 0)
  assert.match(res.stdout, /minimumReleaseAgeExclude/)
})
