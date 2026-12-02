import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import {
  findChangedUnitsExcludingReleaseCommits,
  validateManifestVsTagAnchors,
} from '../../../../../.vowen/scripts/release/bump/anchor-validation.mts'
import {
  buildReleaseUnits,
  discoverMixedWorkspaceNodes,
  findCargoWorkspaceRoot,
  planInternalDependencyRanges,
  rewriteDependencyRange,
} from '../../../../../.vowen/scripts/release/bump/workspace-graph.mts'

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

describe('mixed package.json + Cargo.toml workspace graph and range rewriting', () => {
  it('rewrites internal dependency ranges preserving prefix and precision while leaving protocols intact', () => {
    assert.equal(rewriteDependencyRange('^1.0.0', '1.2.0'), '^1.2.0')
    assert.equal(rewriteDependencyRange('^1.0', '1.2.0'), '^1.2')
    assert.equal(rewriteDependencyRange('^1', '2.0.0'), '^2')
    assert.equal(rewriteDependencyRange('~1.0.0', '1.0.5'), '~1.0.5')
    assert.equal(rewriteDependencyRange('=1.0.0', '1.1.0'), '=1.1.0')
    assert.equal(rewriteDependencyRange('1.0.0', '1.1.0'), '1.1.0')
    // Prerelease always expands to full X.Y.Z-pre.0 even for major/minor ranges.
    assert.equal(
      rewriteDependencyRange('^1.0', '1.1.0-next.0'),
      '^1.1.0-next.0',
    )
    // Protocol and compound specs stay untouched.
    assert.equal(rewriteDependencyRange('workspace:*', '2.0.0'), 'workspace:*')
    assert.equal(rewriteDependencyRange('catalog:', '2.0.0'), 'catalog:')
    assert.equal(
      rewriteDependencyRange('>=1.0.0 <2.0.0', '1.2.0'),
      '>=1.0.0 <2.0.0',
    )
  })

  it('discovers mixed npm + Cargo workspaces with version inheritance and workspace.dependencies ranges', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-mixed-ws-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    mkdirSync(path.join(dir, 'packages/core'), { recursive: true })
    mkdirSync(path.join(dir, 'packages/cli'), { recursive: true })
    mkdirSync(path.join(dir, 'crates/engine'), { recursive: true })
    mkdirSync(path.join(dir, 'crates/binding'), { recursive: true })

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
      JSON.stringify({ name: '@acme/core', version: '1.0.0' }, null, 2),
    )
    writeFileSync(
      path.join(dir, 'packages/cli/package.json'),
      JSON.stringify(
        {
          name: '@acme/cli',
          version: '1.0.0',
          dependencies: { '@acme/core': '^1.0', other: 'workspace:*' },
        },
        null,
        2,
      ),
    )
    writeFileSync(
      path.join(dir, 'Cargo.toml'),
      [
        '[workspace]',
        'members = ["crates/*"]',
        '',
        '[workspace.package]',
        'version = "1.0.0"',
        '',
        '[workspace.dependencies]',
        'engine = { path = "crates/engine", version = "^1.0" }',
        '',
      ].join('\n'),
    )
    writeFileSync(
      path.join(dir, 'crates/engine/Cargo.toml'),
      '[package]\nname = "engine"\nversion.workspace = true\n',
    )
    writeFileSync(
      path.join(dir, 'crates/binding/Cargo.toml'),
      [
        '[package]',
        'name = "binding"',
        'version.workspace = true',
        '',
        '[dependencies]',
        'engine = { workspace = true }',
        '',
      ].join('\n'),
    )

    const nodes = discoverMixedWorkspaceNodes(dir, dir, () => undefined)
    assert.equal(nodes.length, 5)
    const engine = nodes.find(n => n.name === 'engine')
    const binding = nodes.find(n => n.name === 'binding')
    assert.equal(engine?.ecosystem, 'cargo')
    assert.equal(engine?.inherits, dir)
    assert.equal(engine?.version?.file, path.join(dir, 'Cargo.toml'))
    assert.deepEqual(engine?.version?.path, ['workspace', 'package', 'version'])
    assert.ok(
      binding?.deps.some(d => d.name === 'engine' && d.kind === 'runtime'),
    )

    const units = buildReleaseUnits(
      { independent: false, tag: 'v{version}' },
      nodes,
    )
    assert.equal(units.length, 1)
    assert.equal(units[0]?.members.length, 4)

    const ranges = planInternalDependencyRanges(nodes, [
      { unit: units[0]!, to: '1.2.0' },
    ])
    assert.deepEqual(
      ranges.map(r => ({
        dep: r.dependency,
        field: r.field,
        from: r.from,
        to: r.to,
      })),
      [
        {
          dep: 'engine',
          field: 'workspace.dependencies',
          from: '^1.0',
          to: '^1.2',
        },
        {
          dep: '@acme/core',
          field: 'dependencies',
          from: '^1.0',
          to: '^1.2',
        },
      ],
    )
  })

  it('respects Cargo exclude globs and rejects duplicate ungrouped cross-ecosystem names', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cargo-glob-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    mkdirSync(path.join(dir, 'packages/shared'), { recursive: true })
    mkdirSync(path.join(dir, 'crates/shared'), { recursive: true })
    mkdirSync(path.join(dir, 'crates/excluded-tool'), { recursive: true })

    writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify(
        { name: 'root', private: true, workspaces: ['packages/*'] },
        null,
        2,
      ),
    )
    writeFileSync(
      path.join(dir, 'packages/shared/package.json'),
      JSON.stringify({ name: 'shared', version: '1.0.0' }, null, 2),
    )
    writeFileSync(
      path.join(dir, 'Cargo.toml'),
      [
        '[workspace]',
        'members = ["crates/shared"]',
        'exclude = ["crates/excluded-*"]',
        '',
      ].join('\n'),
    )
    writeFileSync(
      path.join(dir, 'crates/shared/Cargo.toml'),
      '[package]\nname = "shared"\nversion = "1.0.0"\n',
    )
    writeFileSync(
      path.join(dir, 'crates/excluded-tool/Cargo.toml'),
      '[package]\nname = "excluded-tool"\nversion = "1.0.0"\n',
    )

    // Excluded glob crate must NOT attach to parent workspace.
    assert.equal(
      findCargoWorkspaceRoot(path.join(dir, 'crates/excluded-tool'), dir),
      undefined,
    )
    assert.equal(
      findCargoWorkspaceRoot(path.join(dir, 'crates/shared'), dir),
      dir,
    )

    const nodes = discoverMixedWorkspaceNodes(dir, dir, () => undefined)
    // Ungrouped independent mode refuses silent overwrite of duplicate npm + cargo name.
    assert.throws(
      () =>
        buildReleaseUnits(
          { independent: true, tag: '{name}@{version}' },
          nodes,
        ),
      /Duplicate package name "shared" across ecosystems/,
    )

    // Explicitly grouping keeps BOTH ecosystems in the release unit.
    const grouped = buildReleaseUnits(
      {
        independent: true,
        groups: { shared: ['shared'] },
        tag: '{name}@{version}',
      },
      nodes,
    )
    assert.equal(grouped.length, 1)
    assert.deepEqual(grouped[0]?.members.map(m => m.ecosystem).toSorted(), [
      'cargo',
      'npm',
    ])

    // Tag templates without {version} are rejected.
    assert.throws(
      () =>
        buildReleaseUnits({ independent: false, tag: 'release-only' }, nodes),
      /must contain "\{version\}"/,
    )
  })
})

describe('strict manifest-vs-tag anchor validation and release-commit diff filtering', () => {
  it('rejects reachable tags ahead of manifest and off-lineage tags not in HEAD', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-anchor-strict-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    initGitRepo(dir)

    writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'demo', version: '1.0.0' }, null, 2),
    )
    git(dir, ['add', '.'])
    git(dir, ['commit', '-m', 'init'])
    git(dir, ['tag', '-a', 'v2.0.0', '-m', 'v2.0.0'])

    const nodes = discoverMixedWorkspaceNodes(dir, dir, () => undefined)
    const units = buildReleaseUnits(
      { independent: false, tag: 'v{version}' },
      nodes,
    )

    await assert.rejects(
      () =>
        validateManifestVsTagAnchors({
          top: dir,
          tagTemplate: 'v{version}',
          scope: units,
        }),
      /"v2\.0\.0" is released, but the manifest says 1\.0\.0/,
    )

    // Remove v2.0.0 and place v1.0.0 on a side branch not merged into main.
    git(dir, ['tag', '-d', 'v2.0.0'])
    git(dir, ['checkout', '-b', 'side'])
    writeFileSync(path.join(dir, 'side.txt'), 'side\n')
    git(dir, ['add', 'side.txt'])
    git(dir, ['commit', '-m', 'side commit'])
    git(dir, ['tag', '-a', 'v1.0.0', '-m', 'v1.0.0'])
    git(dir, ['checkout', 'main'])

    await assert.rejects(
      () =>
        validateManifestVsTagAnchors({
          top: dir,
          tagTemplate: 'v{version}',
          scope: units,
        }),
      /The "v1\.0\.0" release commit is not in the history of HEAD; merge it first/,
    )
  })

  it('filters out files touched only by tagged release commits while detecting real changes', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-anchor-filter-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    initGitRepo(dir)

    mkdirSync(path.join(dir, 'packages/a'), { recursive: true })
    mkdirSync(path.join(dir, 'packages/b'), { recursive: true })
    writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify(
        { name: 'root', private: true, workspaces: ['packages/*'] },
        null,
        2,
      ),
    )
    writeFileSync(
      path.join(dir, 'packages/a/package.json'),
      JSON.stringify({ name: 'pkg-a', version: '1.0.0' }, null, 2),
    )
    writeFileSync(
      path.join(dir, 'packages/b/package.json'),
      JSON.stringify({ name: 'pkg-b', version: '1.0.0' }, null, 2),
    )
    git(dir, ['add', '.'])
    git(dir, ['commit', '-m', 'initial'])
    git(dir, ['tag', '-a', 'pkg-a@1.0.0', '-m', 'pkg-a@1.0.0'])
    git(dir, ['tag', '-a', 'pkg-b@1.0.0', '-m', 'pkg-b@1.0.0'])

    // Real commit touching only pkg-a
    writeFileSync(path.join(dir, 'packages/a/index.js'), 'export const a = 1\n')
    git(dir, ['add', 'packages/a/index.js'])
    git(dir, ['commit', '-m', 'feat(a): add a'])

    // Tagged release commit for pkg-a that ALSO touches a file inside pkg-b (e.g. range rewrite)
    writeFileSync(
      path.join(dir, 'packages/a/package.json'),
      JSON.stringify({ name: 'pkg-a', version: '1.1.0' }, null, 2),
    )
    writeFileSync(
      path.join(dir, 'packages/b/package.json'),
      JSON.stringify(
        {
          name: 'pkg-b',
          version: '1.0.0',
          description: 'touched by release commit',
        },
        null,
        2,
      ),
    )
    git(dir, ['add', '.'])
    git(dir, ['commit', '-m', 'release: pkg-a@1.1.0'])
    git(dir, ['tag', '-a', 'pkg-a@1.1.0', '-m', 'pkg-a@1.1.0'])

    const nodes = discoverMixedWorkspaceNodes(dir, dir, () => undefined)
    const units = buildReleaseUnits(
      { independent: true, tag: '{name}@{version}' },
      nodes,
    )
    const states = await validateManifestVsTagAnchors({
      top: dir,
      tagTemplate: '{name}@{version}',
      scope: units,
    })
    const changed = await findChangedUnitsExcludingReleaseCommits({
      top: dir,
      nodes,
      units,
      states,
    })

    // Neither pkg-a (just tagged) nor pkg-b (only touched by pkg-a's tagged release commit) should be changed!
    assert.equal(changed.size, 0)

    // Now add TWO non-release commits (touching pkg-b first, then pkg-a) plus a release commit touching pkg-b
    // to prove multi-SHA commit inspection does not drop earlier commits!
    writeFileSync(path.join(dir, 'packages/b/index.js'), 'export const b = 1\n')
    git(dir, ['add', 'packages/b/index.js'])
    git(dir, ['commit', '-m', 'feat(b): add b'])

    writeFileSync(
      path.join(dir, 'packages/a/extra.js'),
      'export const extra = 1\n',
    )
    git(dir, ['add', 'packages/a/extra.js'])
    git(dir, ['commit', '-m', 'feat(a): add extra'])

    // Second release commit for pkg-a that ALSO touches packages/b/index.js
    writeFileSync(
      path.join(dir, 'packages/a/package.json'),
      JSON.stringify({ name: 'pkg-a', version: '1.2.0' }, null, 2),
    )
    writeFileSync(path.join(dir, 'packages/b/index.js'), 'export const b = 2\n')
    git(dir, ['add', '.'])
    git(dir, ['commit', '-m', 'release: pkg-a@1.2.0'])
    git(dir, ['tag', '-a', 'pkg-a@1.2.0', '-m', 'pkg-a@1.2.0'])

    const nodesAfter = discoverMixedWorkspaceNodes(dir, dir, () => undefined)
    const unitsAfter = buildReleaseUnits(
      { independent: true, tag: '{name}@{version}' },
      nodesAfter,
    )
    const statesAfter = await validateManifestVsTagAnchors({
      top: dir,
      tagTemplate: '{name}@{version}',
      scope: unitsAfter,
    })
    const changedAfter = await findChangedUnitsExcludingReleaseCommits({
      top: dir,
      nodes: nodesAfter,
      units: unitsAfter,
      states: statesAfter,
    })
    assert.deepEqual(
      [...changedAfter].map(unit => unit.name),
      ['pkg-b'],
    )
  })
})
