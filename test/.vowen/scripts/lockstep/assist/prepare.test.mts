import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  commit,
  entriesAt,
  filesAt,
  prepare,
} from '../../../../../.vowen/scripts/lockstep/assist/prepare.mts'

function runGit(cwd: string, args: string[]): string {
  const result = nodeSpawnSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
  })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}

function initGitRepo(dir: string): void {
  runGit(dir, ['init', '--quiet'])
  runGit(dir, ['config', 'user.email', 'test@example.com'])
  runGit(dir, ['config', 'user.name', 'Test User'])
  runGit(dir, ['config', 'commit.gpgsign', 'false'])
}

function setupRepo(t: test.TestContext): {
  baseSha: string
  repo: string
  targetSha: string
  upstream: string
} {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-lockstep-prepare-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const repo = path.join(root, 'repo')
  const upstream = path.join(repo, 'upstream', 'dep')
  mkdirSync(path.join(repo, 'src'), { recursive: true })
  mkdirSync(path.join(repo, 'test'), { recursive: true })
  mkdirSync(path.join(upstream, 'cone', 'sub'), { recursive: true })

  initGitRepo(upstream)
  writeFileSync(path.join(upstream, 'cone', 'a.js'), 'export const a = 1\n')
  const scriptPath = path.join(upstream, 'cone', 'sub', 'run.sh')
  writeFileSync(scriptPath, '#!/bin/sh\necho 1\n')
  chmodSync(scriptPath, 0o755)
  writeFileSync(path.join(upstream, 'spec.md'), '# Spec v1\n')
  runGit(upstream, ['add', '.'])
  runGit(upstream, ['commit', '--quiet', '-m', 'base'])
  const baseSha = runGit(upstream, ['rev-parse', 'HEAD'])

  writeFileSync(path.join(upstream, 'cone', 'a.js'), 'export const a = 2\n')
  writeFileSync(path.join(upstream, 'spec.md'), '# Spec v2\n')
  runGit(upstream, ['add', '.'])
  runGit(upstream, ['commit', '--quiet', '-m', 'target'])
  const targetSha = runGit(upstream, ['rev-parse', 'HEAD'])

  initGitRepo(repo)
  writeFileSync(path.join(repo, 'src', 'impl.mts'), 'export const impl = 1\n')
  writeFileSync(path.join(repo, 'test', 'impl.test.mts'), 'assert(1)\n')
  runGit(repo, ['add', 'src/impl.mts', 'test/impl.test.mts'])
  runGit(repo, ['commit', '--quiet', '-m', 'local init'])

  return { baseSha, repo, targetSha, upstream }
}

function writeManifest(repo: string, manifest: Record<string, unknown>): void {
  writeFileSync(
    path.join(repo, 'lockstep.json'),
    JSON.stringify(manifest),
    'utf8',
  )
}

test('commit validates full SHA format and resolves commit SHA', t => {
  const { baseSha, upstream } = setupRepo(t)
  assert.throws(
    () => commit(upstream, 'HEAD'),
    /Use a full immutable commit SHA/,
  )
  assert.throws(
    () => commit(upstream, baseSha.slice(0, 12)),
    /Use a full immutable commit SHA/,
  )
  assert.equal(commit(upstream, baseSha), baseSha)
})

test('entriesAt and filesAt sort entries, detect modes, and reject non-regular git entries', t => {
  const { targetSha, upstream } = setupRepo(t)
  const entries = entriesAt(upstream, targetSha, ['cone'])
  assert.deepEqual(
    entries.map(e => ({ path: e.path, mode: e.mode })),
    [
      { path: 'cone/a.js', mode: 0o644 },
      { path: 'cone/sub/run.sh', mode: 0o755 },
    ],
  )
  assert.deepEqual(filesAt(upstream, targetSha, ['cone']), [
    'cone/a.js',
    'cone/sub/run.sh',
  ])

  symlinkSync('a.js', path.join(upstream, 'cone', 'link.js'))
  runGit(upstream, ['add', 'cone/link.js'])
  runGit(upstream, ['commit', '--quiet', '-m', 'add symlink'])
  const linkSha = runGit(upstream, ['rev-parse', 'HEAD'])
  assert.throws(
    () => entriesAt(upstream, linkSha, ['cone']),
    /Evidence must contain regular tracked files/,
  )
})

test('prepare handles file-fork, feature-parity, spec-conformance, and version-pin rows', t => {
  const { baseSha, repo, targetSha } = setupRepo(t)

  writeManifest(repo, {
    upstreams: {
      dep: { submodule: 'upstream/dep', repo: 'https://example.com/dep.git' },
    },
    rows: [
      {
        kind: 'version-pin',
        id: 'pin-dep',
        upstream: 'dep',
        pinned_sha: targetSha,
        materialization: 'sparse',
        sparse_cone: ['cone', 'spec.md'],
        upgrade_policy: 'track-latest',
      },
      {
        kind: 'file-fork',
        id: 'fork-row',
        upstream: 'dep',
        local: 'src/impl.mts',
        upstream_path: 'cone/a.js',
        forked_at_sha: baseSha,
        conformance_test: 'test/impl.test.mts',
        deviations: ['esm port'],
      },
      {
        kind: 'feature-parity',
        id: 'parity-row',
        upstream: 'dep',
        criticality: 5,
        local_area: 'src/',
        test_area: 'test/',
      },
      {
        kind: 'spec-conformance',
        id: 'spec-row',
        upstream: 'dep',
        local_impl: 'src/impl.mts',
        spec_version: '1.0',
        spec_path: 'spec.md',
        conformance_test: 'test/impl.test.mts',
      },
    ],
  })

  const forkItem = prepare({ repo, row: 'fork-row' })
  assert.equal(forkItem.version, 1)
  assert.equal(forkItem.row.kind, 'file-fork')
  assert.equal(forkItem.row.materialization, 'sparse')
  assert.deepEqual(forkItem.row.deviations, ['esm port'])
  assert.equal(forkItem.evidence.length, 4)

  const parityItem = prepare({ repo, row: 'parity-row', base: baseSha })
  assert.deepEqual(parityItem.row.localAreas, ['src'])
  assert.deepEqual(parityItem.row.testAreas, ['test'])
  assert.deepEqual(parityItem.row.deviations, [])

  const specItem = prepare({ repo, row: 'spec-row', base: baseSha })
  assert.equal(specItem.row.kind, 'spec-conformance')
  assert.equal(
    specItem.evidence.some(e => e.side === 'upstream' && e.path === 'spec.md'),
    true,
  )

  const pinItem = prepare({
    repo,
    row: 'pin-dep',
    base: baseSha,
    local: ['src/impl.mts'],
    tests: ['test/impl.test.mts'],
  })
  assert.equal(pinItem.row.kind, 'version-pin')
})

test('prepare handles missing version-pin row and spec-conformance without spec_path', t => {
  const { baseSha, repo, targetSha } = setupRepo(t)
  writeManifest(repo, {
    upstreams: {
      dep: { submodule: 'upstream/dep', repo: 'https://example.com/dep.git' },
    },
    rows: [
      {
        kind: 'spec-conformance',
        id: 'spec-no-path',
        upstream: 'dep',
        local_impl: 'src/impl.mts',
        spec_version: '1.0',
        conformance_test: 'test/impl.test.mts',
      },
    ],
  })

  const item = prepare({
    repo,
    row: 'spec-no-path',
    base: baseSha,
    target: targetSha,
    upstreamPaths: ['spec.md'],
  })
  assert.equal(item.row.materialization, 'full')
  assert.equal(item.row.targetSha, targetSha)
})

test('prepare rejects invalid row selections, mappings, sparse escapes, missing shas, and dirty trees', t => {
  const { baseSha, repo, targetSha } = setupRepo(t)

  writeManifest(repo, {
    upstreams: {
      dep: { submodule: 'upstream/dep', repo: 'https://example.com/dep.git' },
    },
    sites: { ts: { path: 'src' } },
    rows: [
      {
        kind: 'lang-parity',
        id: 'lang-only',
        name: 'Lang',
        description: 'Lang row',
        category: 'api',
        ports: { ts: { status: 'implemented' } },
      },
      {
        kind: 'file-fork',
        id: 'dup-row',
        upstream: 'dep',
        local: 'src/impl.mts',
        upstream_path: 'cone/a.js',
        forked_at_sha: baseSha,
        deviations: ['d'],
      },
      {
        kind: 'file-fork',
        id: 'dup-row',
        upstream: 'dep',
        local: 'src/impl.mts',
        upstream_path: 'cone/a.js',
        forked_at_sha: baseSha,
        deviations: ['d'],
      },
      {
        kind: 'file-fork',
        id: 'missing-up',
        upstream: 'ghost',
        local: 'src/impl.mts',
        upstream_path: 'cone/a.js',
        forked_at_sha: baseSha,
        conformance_test: 'test/impl.test.mts',
        deviations: ['d'],
      },
      {
        kind: 'version-pin',
        id: 'pin-one',
        upstream: 'dep',
        pinned_sha: targetSha,
        materialization: 'sparse',
        sparse_cone: ['cone'],
        upgrade_policy: 'track-latest',
      },
      {
        kind: 'version-pin',
        id: 'pin-two',
        upstream: 'dep',
        pinned_sha: targetSha,
        upgrade_policy: 'locked',
      },
    ],
  })

  assert.throws(
    () => prepare({ repo, row: 'nonexistent' }),
    /Select exactly one upstream-backed lockstep row/,
  )
  assert.throws(
    () => prepare({ repo, row: 'dup-row' }),
    /Select exactly one upstream-backed lockstep row/,
  )
  assert.throws(
    () => prepare({ repo, row: 'lang-only' }),
    /Select exactly one upstream-backed lockstep row/,
  )
  assert.throws(
    () => prepare({ repo, row: 'missing-up' }),
    /The selected row has no declared submodule/,
  )
  assert.throws(
    () => prepare({ repo, row: 'pin-one', base: baseSha }),
    /The upstream has multiple version-pin rows/,
  )

  writeManifest(repo, {
    upstreams: {
      dep: { submodule: 'upstream/dep', repo: 'https://example.com/dep.git' },
    },
    rows: [
      {
        kind: 'version-pin',
        id: 'pin-one',
        upstream: 'dep',
        pinned_sha: targetSha,
        materialization: 'sparse',
        sparse_cone: ['cone'],
        upgrade_policy: 'track-latest',
      },
      {
        kind: 'feature-parity',
        id: 'no-base',
        upstream: 'dep',
        criticality: 5,
        local_area: 'src',
        test_area: 'test',
      },
      {
        kind: 'file-fork',
        id: 'no-test',
        upstream: 'dep',
        local: 'src/impl.mts',
        upstream_path: 'cone/a.js',
        forked_at_sha: baseSha,
        deviations: ['d'],
      },
    ],
  })

  assert.throws(
    () => prepare({ repo, row: 'no-base' }),
    /Supply --base when the manifest has no previous commit/,
  )
  assert.throws(
    () => prepare({ repo, row: 'no-test' }),
    /Declare local and test mappings/,
  )
  assert.throws(
    () => prepare({ repo, row: 'pin-one', base: baseSha }),
    /Declare local and test mappings/,
  )
  assert.throws(
    () =>
      prepare({
        repo,
        row: 'pin-one',
        base: baseSha,
        local: ['src/impl.mts'],
        tests: ['test/impl.test.mts'],
        upstreamPaths: ['spec.md'],
      }),
    /Upstream evidence paths must stay inside the declared sparse cone/,
  )

  writeManifest(repo, {
    upstreams: {
      dep: { submodule: 'upstream/dep', repo: 'https://example.com/dep.git' },
    },
    rows: [
      {
        kind: 'feature-parity',
        id: 'no-up-areas',
        upstream: 'dep',
        criticality: 5,
        local_area: 'src',
        test_area: 'test',
      },
    ],
  })
  assert.throws(
    () =>
      prepare({ repo, row: 'no-up-areas', base: baseSha, target: targetSha }),
    /Declare an upstream file mapping/,
  )

  writeManifest(repo, {
    upstreams: {
      dep: { submodule: 'upstream/dep', repo: 'https://example.com/dep.git' },
    },
    rows: [
      {
        kind: 'file-fork',
        id: 'dirty-fork',
        upstream: 'dep',
        local: 'src/impl.mts',
        upstream_path: 'cone/a.js',
        forked_at_sha: baseSha,
        conformance_test: 'test/impl.test.mts',
        deviations: ['d'],
      },
    ],
  })
  writeFileSync(path.join(repo, 'src', 'impl.mts'), 'dirty change\n')
  assert.throws(
    () => prepare({ repo, row: 'dirty-fork', target: targetSha }),
    /Commit the selected local and test areas/,
  )
})

test('prepare truncates on empty, oversized, binary, and high-count or high-byte evidence', t => {
  const { baseSha, repo, targetSha, upstream } = setupRepo(t)

  // Empty, >12KB, binary, plus 11 files of 11,500 bytes (126,500 bytes > 128KB when combined)
  mkdirSync(path.join(upstream, 'bulk'), { recursive: true })
  writeFileSync(path.join(upstream, 'bulk', '00-empty.txt'), '')
  writeFileSync(
    path.join(upstream, 'bulk', '01-oversize.txt'),
    'x'.repeat(12_001),
  )
  writeFileSync(
    path.join(upstream, 'bulk', '02-binary.bin'),
    Buffer.from([0x61, 0x00, 0x62]),
  )
  for (let i = 0; i < 12; i += 1) {
    const label = String(i).padStart(2, '0')
    writeFileSync(
      path.join(upstream, 'bulk', `10-chunk-${label}.txt`),
      'a'.repeat(11_500),
    )
  }
  runGit(upstream, ['add', 'bulk'])
  runGit(upstream, ['commit', '--quiet', '-m', 'bulk'])
  const bulkSha = runGit(upstream, ['rev-parse', 'HEAD'])

  // Also create a commit with > 48 small files to hit the i >= 48 break branch.
  mkdirSync(path.join(upstream, 'many'), { recursive: true })
  for (let i = 0; i < 50; i += 1) {
    const label = String(i).padStart(2, '0')
    writeFileSync(path.join(upstream, 'many', `f-${label}.txt`), `f${i}\n`)
  }
  runGit(upstream, ['add', 'many'])
  runGit(upstream, ['commit', '--quiet', '-m', 'many'])
  const manySha = runGit(upstream, ['rev-parse', 'HEAD'])

  writeManifest(repo, {
    upstreams: {
      dep: { submodule: 'upstream/dep', repo: 'https://example.com/dep.git' },
    },
    rows: [
      {
        kind: 'spec-conformance',
        id: 'bulk-row',
        upstream: 'dep',
        local_impl: 'src/impl.mts',
        spec_version: '1.0',
        conformance_test: 'test/impl.test.mts',
      },
    ],
  })

  const bulkItem = prepare({
    repo,
    row: 'bulk-row',
    base: baseSha,
    target: bulkSha,
    upstreamPaths: ['bulk'],
  })
  assert.equal(bulkItem.truncated, true)
  assert.equal(
    bulkItem.evidence.some(e => e.path.endsWith('00-empty.txt')),
    false,
  )
  assert.equal(
    bulkItem.evidence.some(e => e.path.endsWith('01-oversize.txt')),
    false,
  )
  assert.equal(
    bulkItem.evidence.some(e => e.path.endsWith('02-binary.bin')),
    false,
  )

  const manyItem = prepare({
    repo,
    row: 'bulk-row',
    base: targetSha,
    target: manySha,
    upstreamPaths: ['many'],
  })
  assert.equal(manyItem.truncated, true)
  const manyUpstreamCount = manyItem.evidence.filter(
    e => e.side === 'upstream',
  ).length
  assert.equal(manyUpstreamCount, 48)
})
