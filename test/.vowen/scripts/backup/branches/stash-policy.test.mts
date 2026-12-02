import assert from 'node:assert/strict'
import test from 'node:test'

import {
  MAX_EVIDENCE_PATHS_SHOWN,
  REGENERABLE_BASENAMES,
  REGENERABLE_DIR_SEGMENTS,
  classifyStashEvidence,
  formatEvidencePaths,
  isRegenerablePath,
} from '../../../../../.vowen/scripts/backup/branches/stash-policy.mts'

test('isRegenerablePath matches exact lockfiles and build directories only', () => {
  for (const basename of REGENERABLE_BASENAMES) {
    assert.equal(isRegenerablePath(basename), true)
    assert.equal(isRegenerablePath(`packages/app/${basename}`), true)
  }
  for (const dir of REGENERABLE_DIR_SEGMENTS) {
    assert.equal(isRegenerablePath(`${dir}/out.js`), true)
    assert.equal(
      isRegenerablePath(`packages\\app\\${dir}\\nested\\a.txt`),
      true,
    )
    // A bare file named like a build directory is not inside one.
    assert.equal(isRegenerablePath(dir), false)
  }

  assert.equal(isRegenerablePath('.config/pnpm-workspace.vowen.yaml'), false)
  assert.equal(isRegenerablePath('src/index.ts'), false)
})

test('formatEvidencePaths truncates past MAX_EVIDENCE_PATHS_SHOWN with true remainder count', () => {
  assert.equal(MAX_EVIDENCE_PATHS_SHOWN, 6)
  assert.equal(formatEvidencePaths(['a.ts', 'b.ts']), 'a.ts, b.ts')

  const exact = Array.from({ length: 6 }, (_, idx) => `p${idx}`)
  assert.equal(formatEvidencePaths(exact), 'p0, p1, p2, p3, p4, p5')

  const extra = Array.from({ length: 8 }, (_, idx) => `p${idx}`)
  assert.equal(formatEvidencePaths(extra), 'p0, p1, p2, p3, p4, p5, and 2 more')
})

test('classifyStashEvidence fails closed when any probe is undefined', () => {
  const singleBlind = classifyStashEvidence({
    index: 0,
    presentPaths: [],
    reverseApplies: undefined,
    sha: 'sha0',
    subject: 'WIP',
    touchedPaths: ['a.ts'],
  })
  assert.equal(singleBlind.superseded, false)
  assert.equal(singleBlind.reason, undefined)
  assert.match(
    singleBlind.evidence,
    /the reverse-apply probe\(s\) could not run/,
  )

  const allBlind = classifyStashEvidence({
    index: 1,
    presentPaths: undefined,
    reverseApplies: undefined,
    sha: 'sha1',
    subject: 'WIP all blind',
    touchedPaths: undefined,
  })
  assert.equal(allBlind.superseded, false)
  assert.equal(allBlind.reason, undefined)
  assert.match(
    allBlind.evidence,
    /touched-paths and reverse-apply and present-paths probe\(s\)/,
  )
})

test('classifyStashEvidence keeps empty stash and supersedes already-applied stash', () => {
  const empty = classifyStashEvidence({
    index: 0,
    presentPaths: [],
    reverseApplies: false,
    sha: 'sha-empty',
    subject: 'empty',
    touchedPaths: [],
  })
  assert.equal(empty.superseded, false)
  assert.equal(empty.reason, undefined)
  assert.match(empty.evidence, /touches no path/)

  const applied = classifyStashEvidence({
    index: 1,
    presentPaths: ['src/a.ts', 'src/b.ts'],
    reverseApplies: true,
    sha: 'sha-applied',
    subject: 'applied',
    touchedPaths: ['src/a.ts', 'src/b.ts'],
  })
  assert.equal(applied.superseded, true)
  assert.equal(applied.reason, 'already-applied')
  assert.match(applied.evidence, /all 2 path\(s\) already carry this content/)
})

test('classifyStashEvidence handles paths-gone, regenerable-only, and kept stashes', () => {
  const pathsGone = classifyStashEvidence({
    index: 0,
    presentPaths: [],
    reverseApplies: false,
    sha: 'sha-gone',
    subject: 'renamed away',
    touchedPaths: ['old/a.ts', 'old/b.ts'],
  })
  assert.equal(pathsGone.superseded, true)
  assert.equal(pathsGone.reason, 'paths-gone')
  assert.match(
    pathsGone.evidence,
    /all 2 path\(s\) it touches are gone from the checkout.*old\/a\.ts, old\/b\.ts/,
  )

  const regenerableOnly = classifyStashEvidence({
    index: 1,
    presentPaths: ['pnpm-lock.yaml'],
    reverseApplies: false,
    sha: 'sha-regen',
    subject: 'lockfile + gone dist',
    touchedPaths: ['pnpm-lock.yaml', 'dist/bundle.js'],
  })
  assert.equal(regenerableOnly.superseded, true)
  assert.equal(regenerableOnly.reason, 'regenerable-only')
  assert.match(
    regenerableOnly.evidence,
    /all 2 path\(s\) it touches are regenerable by a script: pnpm-lock\.yaml, dist\/bundle\.js/,
  )

  const kept = classifyStashEvidence({
    index: 2,
    presentPaths: ['pnpm-lock.yaml', 'src/live.ts'],
    reverseApplies: false,
    sha: 'sha-kept',
    subject: 'mixed',
    touchedPaths: ['old/gone.ts', 'pnpm-lock.yaml', 'src/live.ts'],
  })
  assert.equal(kept.superseded, false)
  assert.equal(kept.reason, undefined)
  assert.match(
    kept.evidence,
    /1 of 3 path\(s\) it touches still exist and are not regenerable: src\/live\.ts/,
  )
})
