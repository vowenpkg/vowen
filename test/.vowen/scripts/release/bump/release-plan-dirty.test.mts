import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'

import {
  DIRTY_TREE_POLICIES,
  inspectDirtyTree,
} from '../../../../../.vowen/scripts/release/bump/dirty-tree.mts'
import { executeMixedWorkspaceBump } from '../../../../../.vowen/scripts/release/bump/mixed-workspace-bump.mts'
import {
  incrementBumpVersion,
  planReleasePicks,
} from '../../../../../.vowen/scripts/release/bump/release-plan.mts'
import {
  main as runWorkspaceMain,
  parseWorkspaceBumpArgs,
} from '../../../../../.vowen/scripts/release/bump/run-workspace.mts'
import {
  buildReleaseUnits,
  discoverMixedWorkspaceNodes,
} from '../../../../../.vowen/scripts/release/bump/workspace-graph.mts'

import type { AnchorValidationState } from '../../../../../.vowen/scripts/release/bump/anchor-validation.mts'

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd, encoding: 'utf8' }).trim()
}

function initGitRepo(dir: string): void {
  git(dir, ['init', '-b', 'main'])
  git(dir, ['config', 'user.name', 'Vowen Tester'])
  git(dir, ['config', 'user.email', 'tester@vowen.dev'])
  git(dir, ['config', 'commit.gpgsign', 'false'])
  git(dir, ['config', 'tag.gpgsign', 'false'])
}

describe('prerelease propagation and incrementBumpVersion', () => {
  it('increments stable and prerelease versions according to semver prerelease-line rules', () => {
    assert.equal(incrementBumpVersion('1.2.3', 'patch'), '1.2.4')
    assert.equal(incrementBumpVersion('1.2.3', 'minor'), '1.3.0')
    assert.equal(incrementBumpVersion('1.2.3', 'major'), '2.0.0')
    assert.equal(incrementBumpVersion('1.2.3', 'preminor', 'rc'), '1.3.0-rc.0')
    assert.equal(incrementBumpVersion('1.3.0-rc.0', 'prerelease'), '1.3.0-rc.1')
    assert.equal(
      incrementBumpVersion('1.3.0-next.2', 'prerelease', 'rc'),
      '1.3.0-rc.0',
    )
    assert.equal(incrementBumpVersion('1.3.0-rc.1', 'minor'), '1.3.0')
  })

  it('propagates prereleases across transitive dependents, inheriting unambiguous preid', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-preprop-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    mkdirSync(path.join(dir, 'packages/core'), { recursive: true })
    mkdirSync(path.join(dir, 'packages/mid'), { recursive: true })
    mkdirSync(path.join(dir, 'packages/app'), { recursive: true })
    mkdirSync(path.join(dir, 'packages/pre-dep'), { recursive: true })

    writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify(
        { name: 'root', private: true, workspaces: ['packages/*'] },
        null,
        2,
      ),
    )
    writeFileSync(
      path.join(dir, 'packages/core/package.json'),
      JSON.stringify({ name: 'core', version: '1.0.0' }, null, 2),
    )
    writeFileSync(
      path.join(dir, 'packages/mid/package.json'),
      JSON.stringify(
        { name: 'mid', version: '1.0.0', dependencies: { core: '^1.0.0' } },
        null,
        2,
      ),
    )
    writeFileSync(
      path.join(dir, 'packages/app/package.json'),
      JSON.stringify(
        { name: 'app', version: '2.0.0', dependencies: { mid: '^1.0.0' } },
        null,
        2,
      ),
    )
    writeFileSync(
      path.join(dir, 'packages/pre-dep/package.json'),
      JSON.stringify(
        {
          name: 'pre-dep',
          version: '1.0.0-alpha.2',
          dependencies: { core: '^1.0.0' },
        },
        null,
        2,
      ),
    )

    const nodes = discoverMixedWorkspaceNodes(dir, dir, () => undefined)
    const units = buildReleaseUnits(
      { independent: true, tag: '{name}@{version}' },
      nodes,
    )
    const core = units.find(u => u.name === 'core')!
    const states = new Map<typeof core, AnchorValidationState>(
      units.map(unit => [
        unit,
        { kind: 'normal', anchor: `${unit.name}@${unit.version}` },
      ]),
    )

    const picks = planReleasePicks({
      units,
      independent: true,
      targets: new Set([core]),
      states,
      changed: new Set(),
      type: 'preminor',
      preid: 'rc',
      basePreid: 'next',
    })

    assert.deepEqual(
      picks.map(p => ({
        name: p.unit.name,
        reason: p.reason,
        type: p.type,
        to: p.to,
      })),
      [
        { name: 'core', reason: 'target', type: 'preminor', to: '1.1.0-rc.0' },
        {
          name: 'mid',
          reason: 'dependent',
          type: 'prepatch',
          to: '1.0.1-rc.0',
        },
        {
          name: 'app',
          reason: 'dependent',
          type: 'prepatch',
          to: '2.0.1-rc.0',
        },
        {
          name: 'pre-dep',
          reason: 'dependent',
          type: 'prerelease',
          to: '1.0.0-alpha.3',
        },
      ],
    )
  })
})

describe('scoped dirty-tree policy, structured BumpResult, and run-dirty.mts', () => {
  it('allows unrelated dirty tracked files under allow-unrelated-dirty while blocking dirty release inputs', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-dirty-policy-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    initGitRepo(dir)

    const pkgPath = path.join(dir, 'package.json')
    const notesPath = path.join(dir, 'NOTES.txt')
    writeFileSync(pkgPath, '{\n  "name": "demo",\n  "version": "1.0.0"\n}\n')
    writeFileSync(notesPath, 'v1\n')
    git(dir, ['add', '.'])
    git(dir, ['commit', '-m', 'init'])
    git(dir, ['tag', '-a', 'v1.0.0', '-m', 'v1.0.0'])

    // Modify an unrelated tracked file (NOTES.txt)
    writeFileSync(notesPath, 'v1 + local draft\n')

    const cleanVerdict = await inspectDirtyTree({
      top: dir,
      releaseFiles: [pkgPath],
      policy: DIRTY_TREE_POLICIES.CLEAN_REQUIRED,
    })
    assert.equal(cleanVerdict.kind, 'dirty')
    if (cleanVerdict.kind === 'dirty') {
      assert.match(cleanVerdict.message, /run-dirty\.mts/)
    }

    const scopedVerdict = await inspectDirtyTree({
      top: dir,
      releaseFiles: [pkgPath],
      policy: DIRTY_TREE_POLICIES.ALLOW_UNRELATED_DIRTY,
    })
    assert.equal(scopedVerdict.kind, 'clean')

    // End-to-end mixed bump with ALLOW_UNRELATED_DIRTY commits package.json and leaves NOTES.txt dirty!
    const result = await executeMixedWorkspaceBump({
      top: dir,
      input: 'minor',
      all: true,
      dirtyTreePolicy: DIRTY_TREE_POLICIES.ALLOW_UNRELATED_DIRTY,
    })
    assert.equal(result.dryRun, false)
    assert.equal(result.type, 'minor')
    assert.ok(result.commit)
    assert.deepEqual(result.files, ['package.json'])
    assert.equal(result.units[0]?.to, '1.1.0')
    assert.equal(result.units[0]?.tag, 'v1.1.0')
    assert.equal(readFileSync(notesPath, 'utf8'), 'v1 + local draft\n')
    assert.deepEqual(git(dir, ['diff', '--name-only']).split('\n'), [
      'NOTES.txt',
    ])

    // If package.json itself is dirty, ALLOW_UNRELATED_DIRTY still refuses!
    writeFileSync(
      pkgPath,
      '{\n  "name": "demo",\n  "version": "1.1.0",\n  "dirty": true\n}\n',
    )
    const blocked = await inspectDirtyTree({
      top: dir,
      releaseFiles: [pkgPath],
      policy: DIRTY_TREE_POLICIES.ALLOW_UNRELATED_DIRTY,
    })
    assert.equal(blocked.kind, 'dirty')
    if (blocked.kind === 'dirty') {
      assert.deepEqual(blocked.files, ['package.json'])
    }
  })

  it('run-dirty.mts responds to --describe --json as a dedicated self-describing CLI script', () => {
    const scriptPath = path.resolve(
      process.cwd(),
      '.vowen/scripts/release/bump/run-dirty.mts',
    )
    const run = spawnSync(
      process.execPath,
      [scriptPath, '--describe', '--json'],
      { encoding: 'utf8', timeout: 15_000 },
    )
    assert.equal(run.status, 0, run.stderr)
    const manifest = JSON.parse(run.stdout) as {
      description?: string
      name?: string
    }
    assert.equal(manifest.name, 'run-dirty.mts')
    assert.match(manifest.description ?? '', /dirty/i)
  })

  it('run-workspace.mts exposes --describe --json and plans mixed npm + Cargo bumps', async t => {
    const scriptPath = path.resolve(
      process.cwd(),
      '.vowen/scripts/release/bump/run-workspace.mts',
    )
    const described = spawnSync(
      process.execPath,
      [scriptPath, '--describe', '--json'],
      { encoding: 'utf8', timeout: 15_000 },
    )
    assert.equal(described.status, 0, described.stderr)
    const manifest = JSON.parse(described.stdout) as {
      description?: string
      name?: string
    }
    assert.equal(manifest.name, 'run-workspace.mts')
    assert.match(manifest.description ?? '', /npm and Cargo/i)

    const parsed = parseWorkspaceBumpArgs(
      ['minor', '--independent', '--target', 'core', '--dry-run', '--no-tags'],
      '/repo',
    )
    assert.equal(parsed.input, 'minor')
    assert.equal(parsed.independent, true)
    assert.deepEqual(parsed.targets, ['core'])
    assert.equal(parsed.dryRun, true)
    assert.equal(parsed.createTags, false)

    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-run-ws-cli-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    initGitRepo(dir)

    writeFileSync(
      path.join(dir, 'package.json'),
      '{\n  "name": "mixed-demo",\n  "version": "1.0.0"\n}\n',
    )
    writeFileSync(
      path.join(dir, 'Cargo.toml'),
      '[package]\nname = "mixed-crate"\nversion = "1.0.0"\n',
    )
    git(dir, ['add', '.'])
    git(dir, ['commit', '-m', 'init'])
    git(dir, ['tag', '-a', 'v1.0.0', '-m', 'v1.0.0'])

    const result = await runWorkspaceMain(['minor', '--all', '--dry-run'], dir)
    assert.equal(result?.exitCode, 0)
    const data = result?.data as {
      dryRun: boolean
      files: string[]
      units: Array<{ tag: string; packages: Array<{ ecosystem: string }> }>
    }
    assert.equal(data.dryRun, true)
    assert.equal(data.units[0]?.tag, 'v1.1.0')
    assert.deepEqual(
      data.units[0]?.packages.map(pkg => pkg.ecosystem).toSorted(),
      ['cargo', 'npm'],
    )
    assert.deepEqual(data.files, ['Cargo.toml', 'package.json'])
  })

  it('run-workspace.mts subprocess commits, tags, updates Cargo.lock, and rejects error paths cleanly', t => {
    const scriptPath = path.resolve(
      process.cwd(),
      '.vowen/scripts/release/bump/run-workspace.mts',
    )
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-run-ws-subproc-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    initGitRepo(dir)

    writeFileSync(
      path.join(dir, 'package.json'),
      '{\n  "name": "mixed-demo",\n  "version": "1.0.0"\n}\n',
    )
    writeFileSync(
      path.join(dir, 'Cargo.toml'),
      '[package]\nname = "mixed-crate"\nversion = "1.0.0"\n',
    )
    writeFileSync(
      path.join(dir, 'Cargo.lock'),
      'version = 3\n\n[[package]]\nname = "mixed-crate"\nversion = "1.0.0"\n',
    )
    git(dir, ['add', '.'])
    git(dir, ['commit', '-m', 'init'])
    git(dir, ['tag', '-a', 'v1.0.0', '-m', 'v1.0.0'])

    // Live non-dry-run subprocess against external repo via --root updates manifests + Cargo.lock, commits, and tags.
    const liveRun = spawnSync(
      process.execPath,
      [scriptPath, 'minor', '--all', '--root', dir, '--json'],
      { encoding: 'utf8', timeout: 15_000 },
    )
    assert.equal(liveRun.status, 0, liveRun.stderr)
    const livePayload = JSON.parse(liveRun.stdout) as {
      ok: boolean
      exitCode: number
      data: {
        dryRun: boolean
        commit?: string
        files: string[]
        units: Array<{ tag: string; to: string }>
      }
    }
    assert.equal(livePayload.ok, true)
    assert.equal(livePayload.data.dryRun, false)
    assert.ok(livePayload.data.commit)
    assert.equal(livePayload.data.units[0]?.tag, 'v1.1.0')
    assert.deepEqual(livePayload.data.files, [
      'Cargo.lock',
      'Cargo.toml',
      'package.json',
    ])
    assert.match(
      readFileSync(path.join(dir, 'Cargo.lock'), 'utf8'),
      /version = "1\.1\.0"/u,
    )
    assert.equal(git(dir, ['rev-parse', 'HEAD']), livePayload.data.commit)
    assert.ok(git(dir, ['tag', '-l', 'v1.1.0']).includes('v1.1.0'))

    // Error paths: invalid target, unknown flag, nonexistent --root, dirty manifest, stale manifest tag ahead.
    const invalidTarget = spawnSync(
      process.execPath,
      [scriptPath, 'not-a-semver', '--root', dir, '--json'],
      { encoding: 'utf8', timeout: 15_000 },
    )
    assert.equal(invalidTarget.status, 1)
    assert.equal(
      (JSON.parse(invalidTarget.stdout) as { ok: boolean }).ok,
      false,
    )

    const unknownFlag = spawnSync(
      process.execPath,
      [scriptPath, 'patch', '--bogus-flag', '--json'],
      { encoding: 'utf8', timeout: 15_000 },
    )
    assert.equal(unknownFlag.status, 1)

    const missingRoot = spawnSync(
      process.execPath,
      [
        scriptPath,
        'patch',
        '--all',
        '--dry-run',
        '--root',
        path.join(dir, 'does-not-exist'),
        '--json',
      ],
      { encoding: 'utf8', timeout: 15_000 },
    )
    assert.equal(missingRoot.status, 1)
    assert.match(missingRoot.stderr, /does not exist/u)

    // Dirty manifest refused on non-dry-run.
    writeFileSync(
      path.join(dir, 'package.json'),
      '{\n  "name": "mixed-demo",\n  "version": "1.1.0",\n  "dirty": true\n}\n',
    )
    const dirtyRun = spawnSync(
      process.execPath,
      [scriptPath, 'patch', '--all', '--root', dir, '--json'],
      { encoding: 'utf8', timeout: 15_000 },
    )
    assert.equal(dirtyRun.status, 1)
    assert.match(dirtyRun.stderr, /package\.json/u)
    git(dir, ['checkout', '--', 'package.json'])

    // Stale manifest (reachable tag ahead of manifests) is strictly rejected.
    git(dir, ['tag', '-a', 'v2.0.0', '-m', 'v2.0.0'])
    const staleRun = spawnSync(
      process.execPath,
      [scriptPath, 'patch', '--all', '--dry-run', '--root', dir, '--json'],
      { encoding: 'utf8', timeout: 15_000 },
    )
    assert.equal(staleRun.status, 1)
    assert.match(staleRun.stderr, /v2\.0\.0.*manifest says 1\.1\.0/u)
  })
})
