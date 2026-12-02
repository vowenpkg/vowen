import assert from 'node:assert/strict'
import test from 'node:test'

import {
  formatReservationEvidence,
  readReservationManifest,
  readReservationTree,
  rejectReservationEvidence,
  verifyReservationCommit,
  verifyReservationManifests,
  verifyReservationTrees,
} from '../../../../../.vowen/scripts/release/reservation/provenance.mts'
import type { ReservationTreeEntry } from '../../../../../.vowen/scripts/release/reservation/provenance.mts'

const PARENT_SHA = '1'.repeat(40)
const CHILD_SHA = '2'.repeat(40)
const TREE_SHA = '3'.repeat(40)
const BLOB_SHA_A = '4'.repeat(40)
const BLOB_SHA_B = '5'.repeat(40)
const SRC_TREE_SHA = '6'.repeat(40)

function makeTreeEntry(
  entryPath: string,
  sha: string,
  mode = '100644',
  type = 'blob',
): ReservationTreeEntry {
  return { mode, path: entryPath, sha, type }
}

test('rejectReservationEvidence throws a structured provenance error', () => {
  assert.throws(
    () => rejectReservationEvidence('corrupt data'),
    /Reservation provenance is unverified\. Where: immutable release evidence\. Saw corrupt data; wanted complete source and artifact equivalence\./u,
  )
})

test('readReservationManifest validates JSON syntax, duplicate keys, and object shape', () => {
  assert.deepEqual(
    readReservationManifest('{"name":"pkg","version":"1.0.0"}'),
    { name: 'pkg', version: '1.0.0' },
  )

  assert.throws(
    () => readReservationManifest('{"name":"pkg","name":"dup"}'),
    /Saw invalid or duplicate manifest keys;/u,
  )
  assert.throws(
    () => readReservationManifest('{bad json'),
    /Saw invalid or duplicate manifest keys;/u,
  )

  for (const nonObject of ['null', '[]', '"str"', '123']) {
    assert.throws(
      () => readReservationManifest(nonObject),
      /Saw a non-object manifest;/u,
    )
  }
})

test('verifyReservationManifests allows version-only changes and rejects identity or structural changes', () => {
  const parent = JSON.stringify({
    name: 'vowen-pkg',
    version: '1.0.0',
    description: 'clean',
  })
  const child = JSON.stringify({
    name: 'vowen-pkg',
    version: '1.0.1',
    description: 'clean',
  })
  verifyReservationManifests(parent, child, 'vowen-pkg', '1.0.1')

  const invalidPairs: Array<[string, string, RegExp]> = [
    [
      JSON.stringify({ name: 'other', version: '1.0.0' }),
      child,
      /unmatched root package identity or version/u,
    ],
    [
      parent,
      JSON.stringify({ name: 'other', version: '1.0.1' }),
      /unmatched root package identity or version/u,
    ],
    [
      JSON.stringify({ name: 'vowen-pkg', version: 100 }),
      child,
      /unmatched root package identity or version/u,
    ],
    [
      JSON.stringify({ name: 'vowen-pkg', version: '1.0.1' }),
      child,
      /unmatched root package identity or version/u,
    ],
    [
      parent,
      JSON.stringify({ name: 'vowen-pkg', version: '1.0.2' }),
      /unmatched root package identity or version/u,
    ],
    [
      JSON.stringify({ name: 'vowen-pkg', version: '1.0.0', private: true }),
      JSON.stringify({ name: 'vowen-pkg', version: '1.0.1', private: true }),
      /unmatched root package identity or version/u,
    ],
    [
      JSON.stringify({
        name: 'vowen-pkg',
        version: '1.0.0',
        publishConfig: { directory: 'dist' },
      }),
      JSON.stringify({
        name: 'vowen-pkg',
        version: '1.0.1',
        publishConfig: { directory: 'dist' },
      }),
      /unmatched root package identity or version/u,
    ],
    [
      parent,
      JSON.stringify({
        name: 'vowen-pkg',
        version: '1.0.1',
        description: 'changed',
      }),
      /manifest changes beyond the version/u,
    ],
  ]

  for (const [p, c, pattern] of invalidPairs) {
    assert.throws(
      () => verifyReservationManifests(p, c, 'vowen-pkg', '1.0.1'),
      pattern,
    )
  }
})

test('verifyReservationCommit checks parent/child SHAs, tree SHA, and source signature binding', () => {
  const validCommit = {
    sha: CHILD_SHA,
    parents: [{ sha: PARENT_SHA }],
    commit: {
      tree: { sha: TREE_SHA },
      verification: { verified: true },
    },
  }
  assert.equal(
    verifyReservationCommit(validCommit, PARENT_SHA, CHILD_SHA),
    TREE_SHA,
  )

  assert.throws(
    () => verifyReservationCommit(validCommit, 'bad', CHILD_SHA),
    /a release without an exact attested parent/u,
  )
  assert.throws(
    () => verifyReservationCommit(validCommit, PARENT_SHA, 'bad'),
    /a release without an exact attested parent/u,
  )
  assert.throws(
    () => verifyReservationCommit(validCommit, PARENT_SHA, PARENT_SHA),
    /a release without an exact attested parent/u,
  )
  assert.throws(
    () =>
      verifyReservationCommit(
        { ...validCommit, parents: 'bad' },
        PARENT_SHA,
        CHILD_SHA,
      ),
    /a release without an exact attested parent/u,
  )
  assert.throws(
    () =>
      verifyReservationCommit(
        { ...validCommit, parents: [{ sha: PARENT_SHA }, { sha: PARENT_SHA }] },
        PARENT_SHA,
        CHILD_SHA,
      ),
    /a release without an exact attested parent/u,
  )
  assert.throws(
    () =>
      verifyReservationCommit(
        { ...validCommit, parents: [{ sha: '9'.repeat(40) }] },
        PARENT_SHA,
        CHILD_SHA,
      ),
    /a release without an exact attested parent/u,
  )
  assert.throws(
    () =>
      verifyReservationCommit(
        {
          ...validCommit,
          commit: { tree: { sha: 'bad' }, verification: { verified: true } },
        },
        PARENT_SHA,
        CHILD_SHA,
      ),
    /a release without an exact attested parent/u,
  )
  assert.throws(
    () =>
      verifyReservationCommit(
        {
          ...validCommit,
          commit: {
            tree: { sha: TREE_SHA },
            verification: { verified: false },
          },
        },
        PARENT_SHA,
        CHILD_SHA,
      ),
    /Remote npm scan receipt is invalid/u,
  )
})

test('readReservationTree parses valid root trees and rejects malformed roots or entries', () => {
  const rawTree = {
    sha: TREE_SHA,
    truncated: false,
    tree: [
      { path: 'package.json', mode: '100644', type: 'blob', sha: BLOB_SHA_A },
      { path: 'CHANGELOG.md', mode: '100644', type: 'blob', sha: BLOB_SHA_B },
      { path: 'src', mode: '040000', type: 'tree', sha: SRC_TREE_SHA },
    ],
  }
  const tree = readReservationTree(rawTree, TREE_SHA)
  assert.equal(tree.size, 3)
  assert.deepEqual(tree.get('src'), {
    mode: '040000',
    path: 'src',
    sha: SRC_TREE_SHA,
    type: 'tree',
  })

  for (const badRoot of [
    { ...rawTree, sha: 'f'.repeat(40) },
    { ...rawTree, truncated: true },
    { ...rawTree, tree: 'not-array' },
  ]) {
    assert.throws(
      () => readReservationTree(badRoot, TREE_SHA),
      /an incomplete root tree/u,
    )
  }

  for (const badEntry of [
    { path: 123, mode: '100644', type: 'blob', sha: BLOB_SHA_A },
    { path: '', mode: '100644', type: 'blob', sha: BLOB_SHA_A },
    { path: './package.json', mode: '100644', type: 'blob', sha: BLOB_SHA_A },
    { path: 'dir/file.txt', mode: '100644', type: 'blob', sha: BLOB_SHA_A },
    { path: '.', mode: '040000', type: 'tree', sha: BLOB_SHA_A },
    { path: '..', mode: '040000', type: 'tree', sha: BLOB_SHA_A },
    { path: 'package.json', mode: 644, type: 'blob', sha: BLOB_SHA_A },
    { path: 'package.json', mode: '100644', type: null, sha: BLOB_SHA_A },
    { path: 'package.json', mode: '100644', type: 'blob', sha: 'bad' },
  ]) {
    assert.throws(
      () =>
        readReservationTree(
          { sha: TREE_SHA, truncated: false, tree: [badEntry] },
          TREE_SHA,
        ),
      /an ambiguous root tree entry/u,
    )
  }

  assert.throws(
    () =>
      readReservationTree(
        {
          sha: TREE_SHA,
          truncated: false,
          tree: [
            {
              path: 'package.json',
              mode: '100644',
              type: 'blob',
              sha: BLOB_SHA_A,
            },
            {
              path: 'package.json',
              mode: '100644',
              type: 'blob',
              sha: BLOB_SHA_B,
            },
          ],
        },
        TREE_SHA,
      ),
    /an ambiguous root tree entry/u,
  )
})

test('verifyReservationTrees permits metadata blob updates and rejects any other change', () => {
  const parent = new Map<string, ReservationTreeEntry>([
    ['package.json', makeTreeEntry('package.json', BLOB_SHA_A)],
    ['CHANGELOG.md', makeTreeEntry('CHANGELOG.md', BLOB_SHA_A)],
    ['src', makeTreeEntry('src', SRC_TREE_SHA, '040000', 'tree')],
  ])
  const validChild = new Map<string, ReservationTreeEntry>([
    ['package.json', makeTreeEntry('package.json', BLOB_SHA_B)],
    ['CHANGELOG.md', makeTreeEntry('CHANGELOG.md', BLOB_SHA_B)],
    ['src', makeTreeEntry('src', SRC_TREE_SHA, '040000', 'tree')],
  ])
  verifyReservationTrees(parent, validChild)

  const extraChild = new Map(validChild)
  extraChild.set('extra.txt', makeTreeEntry('extra.txt', BLOB_SHA_A))
  assert.throws(
    () => verifyReservationTrees(parent, extraChild),
    /added or removed root paths/u,
  )

  const renamedChild = new Map<string, ReservationTreeEntry>([
    ['package.json', makeTreeEntry('package.json', BLOB_SHA_B)],
    ['CHANGELOG.md', makeTreeEntry('CHANGELOG.md', BLOB_SHA_B)],
    ['other', makeTreeEntry('other', SRC_TREE_SHA, '040000', 'tree')],
  ])
  assert.throws(
    () => verifyReservationTrees(parent, renamedChild),
    /a removed path or changed file type or mode/u,
  )

  const modeChangedChild = new Map<string, ReservationTreeEntry>([
    ['package.json', makeTreeEntry('package.json', BLOB_SHA_B, '100755')],
    ['CHANGELOG.md', makeTreeEntry('CHANGELOG.md', BLOB_SHA_B)],
    ['src', makeTreeEntry('src', SRC_TREE_SHA, '040000', 'tree')],
  ])
  assert.throws(
    () => verifyReservationTrees(parent, modeChangedChild),
    /a removed path or changed file type or mode/u,
  )

  const typeChangedChild = new Map<string, ReservationTreeEntry>([
    ['package.json', makeTreeEntry('package.json', BLOB_SHA_B)],
    ['CHANGELOG.md', makeTreeEntry('CHANGELOG.md', BLOB_SHA_B)],
    ['src', makeTreeEntry('src', SRC_TREE_SHA, '040000', 'blob')],
  ])
  assert.throws(
    () => verifyReservationTrees(parent, typeChangedChild),
    /a removed path or changed file type or mode/u,
  )

  const symlinkManifest = new Map<string, ReservationTreeEntry>([
    [
      'package.json',
      makeTreeEntry('package.json', BLOB_SHA_A, '120000', 'blob'),
    ],
    ['CHANGELOG.md', makeTreeEntry('CHANGELOG.md', BLOB_SHA_A)],
    ['src', makeTreeEntry('src', SRC_TREE_SHA, '040000', 'tree')],
  ])
  assert.throws(
    () => verifyReservationTrees(symlinkManifest, symlinkManifest),
    /nonregular reservation metadata/u,
  )

  const treeManifest = new Map<string, ReservationTreeEntry>([
    ['package.json', makeTreeEntry('package.json', BLOB_SHA_A)],
    [
      'CHANGELOG.md',
      makeTreeEntry('CHANGELOG.md', BLOB_SHA_A, '100644', 'tree'),
    ],
    ['src', makeTreeEntry('src', SRC_TREE_SHA, '040000', 'tree')],
  ])
  assert.throws(
    () => verifyReservationTrees(treeManifest, treeManifest),
    /nonregular reservation metadata/u,
  )

  const sourceChangedChild = new Map<string, ReservationTreeEntry>([
    ['package.json', makeTreeEntry('package.json', BLOB_SHA_B)],
    ['CHANGELOG.md', makeTreeEntry('CHANGELOG.md', BLOB_SHA_B)],
    ['src', makeTreeEntry('src', BLOB_SHA_B, '040000', 'tree')],
  ])
  assert.throws(
    () => verifyReservationTrees(parent, sourceChangedChild),
    /source changes beyond reservation metadata/u,
  )

  const missingChangelog = new Map<string, ReservationTreeEntry>([
    ['package.json', makeTreeEntry('package.json', BLOB_SHA_A)],
    ['src', makeTreeEntry('src', SRC_TREE_SHA, '040000', 'tree')],
  ])
  assert.throws(
    () => verifyReservationTrees(missingChangelog, missingChangelog),
    /missing reservation metadata/u,
  )
})

test('formatReservationEvidence formats evidence with and without historical tags', () => {
  const evidence = {
    assetSha512: 'c'.repeat(128),
    attestedCommit: PARENT_SHA,
    invocation: 'https://github.com/VowenDev/vowen/actions/runs/1/attempts/1',
    releaseCommit: CHILD_SHA,
    tag: 'v1.0.1',
  }
  assert.equal(
    formatReservationEvidence(evidence),
    `verified reservation source equivalence; tag v1.0.1 -> ${CHILD_SHA}; npm attested source ${PARENT_SHA}`,
  )
  assert.equal(
    formatReservationEvidence(evidence, [
      { tag: 'v1.0.0', commit: PARENT_SHA },
    ]),
    `verified reservation source equivalence; tag v1.0.1 -> ${CHILD_SHA}; npm attested source ${PARENT_SHA}; other tags: v1.0.0 -> ${PARENT_SHA}`,
  )
})
