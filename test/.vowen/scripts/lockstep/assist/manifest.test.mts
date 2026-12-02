import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { loadSelectionManifest } from '../../../../../.vowen/scripts/lockstep/assist/manifest.mts'

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-lockstep-manifest-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const VALID_SHA = 'a'.repeat(40)

test('loadSelectionManifest loads root manifest and included sub-manifests', t => {
  const repo = makeTempDir(t)
  writeFileSync(
    path.join(repo, 'lockstep.json'),
    JSON.stringify({
      upstreams: {
        dep: { submodule: 'upstream/dep', repo: 'https://example.com/dep.git' },
      },
      rows: [
        {
          kind: 'version-pin',
          id: 'pin-dep',
          upstream: 'dep',
          pinned_sha: VALID_SHA,
          upgrade_policy: 'track-latest',
        },
      ],
    }),
    'utf8',
  )

  const loaded = loadSelectionManifest(repo)
  assert.equal(loaded.rows.length, 1)
  assert.equal(loaded.rows[0]?.id, 'pin-dep')

  const segRepo = makeTempDir(t)
  mkdirSync(path.join(segRepo, '.config', 'repo'), { recursive: true })
  writeFileSync(
    path.join(segRepo, '.config', 'repo', 'lockstep-sub.json'),
    JSON.stringify({
      rows: [
        {
          kind: 'file-fork',
          id: 'fork-one',
          upstream: 'dep',
          local: 'src/fork.mts',
          upstream_path: 'src/orig.js',
          forked_at_sha: VALID_SHA,
          deviations: ['ESM conversion'],
        },
      ],
    }),
    'utf8',
  )
  writeFileSync(
    path.join(segRepo, '.config', 'repo', 'lockstep.json'),
    JSON.stringify({
      includes: ['lockstep-sub.json'],
      upstreams: {
        dep: { submodule: 'upstream/dep', repo: 'https://example.com/dep.git' },
      },
      rows: [],
    }),
    'utf8',
  )

  const merged = loadSelectionManifest(segRepo)
  assert.equal(merged.rows.length, 1)
  assert.equal(merged.rows[0]?.id, 'fork-one')
})

test('loadSelectionManifest rejects oversized manifests, non-string includes, escapes, and symlinks', t => {
  const oversizeRepo = makeTempDir(t)
  writeFileSync(
    path.join(oversizeRepo, 'lockstep.json'),
    ' '.repeat(2_000_001),
    'utf8',
  )
  assert.throws(
    () => loadSelectionManifest(oversizeRepo),
    /The lockstep manifest exceeds the 2MB input limit/,
  )

  const nonStringRepo = makeTempDir(t)
  writeFileSync(
    path.join(nonStringRepo, 'lockstep.json'),
    JSON.stringify({ includes: [123], rows: [] }),
    'utf8',
  )
  assert.throws(
    () => loadSelectionManifest(nonStringRepo),
    /Manifest includes must name files inside the repository/,
  )

  const escapeRepo = makeTempDir(t)
  writeFileSync(
    path.join(escapeRepo, 'lockstep.json'),
    JSON.stringify({ includes: ['../outside.json'], rows: [] }),
    'utf8',
  )
  assert.throws(
    () => loadSelectionManifest(escapeRepo),
    /Expected a plain relative POSIX path/,
  )

  const symlinkRepo = makeTempDir(t)
  writeFileSync(
    path.join(symlinkRepo, 'real.json'),
    JSON.stringify({ rows: [] }),
    'utf8',
  )
  symlinkSync(
    path.join(symlinkRepo, 'real.json'),
    path.join(symlinkRepo, 'linked.json'),
  )
  writeFileSync(
    path.join(symlinkRepo, 'lockstep.json'),
    JSON.stringify({ includes: ['linked.json'], rows: [] }),
    'utf8',
  )
  assert.throws(
    () => loadSelectionManifest(symlinkRepo),
    /Symlinks are not accepted/,
  )

  const bigIncludeRepo = makeTempDir(t)
  writeFileSync(
    path.join(bigIncludeRepo, 'huge.json'),
    ' '.repeat(2_000_001),
    'utf8',
  )
  writeFileSync(
    path.join(bigIncludeRepo, 'lockstep.json'),
    JSON.stringify({ includes: ['huge.json'], rows: [] }),
    'utf8',
  )
  assert.throws(
    () => loadSelectionManifest(bigIncludeRepo),
    /An included lockstep manifest exceeds the 2MB input limit/,
  )
})
