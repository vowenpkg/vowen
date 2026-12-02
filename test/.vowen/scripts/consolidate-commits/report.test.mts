import assert from 'node:assert/strict'
import test from 'node:test'

import type { PreRewriteBackup } from '../../../../.vowen/scripts/consolidate-commits/backup.mts'
import {
  consolidationSummary,
  rewritePushGuidance,
} from '../../../../.vowen/scripts/consolidate-commits/report.mts'

test('rewritePushGuidance covers fast-forward, lease-force, unknown, and undefined originRef', () => {
  assert.equal(
    rewritePushGuidance({
      disposition: 'fast-forward',
      originRef: 'origin/main',
    }),
    'origin/main is an ancestor of the new tip; use a normal git push.',
  )
  assert.equal(
    rewritePushGuidance({ disposition: 'fast-forward', originRef: undefined }),
    'the origin default ref is an ancestor of the new tip; use a normal git push.',
  )
  assert.equal(
    rewritePushGuidance({
      disposition: 'lease-force',
      originRef: 'origin/main',
    }),
    'origin/main is not an ancestor of the new tip; pushing requires a separately authorized lease force-push.',
  )
  assert.equal(
    rewritePushGuidance({ disposition: 'lease-force', originRef: undefined }),
    'the origin default ref is not an ancestor of the new tip; pushing requires a separately authorized lease force-push.',
  )
  assert.equal(
    rewritePushGuidance({ disposition: 'unknown', originRef: 'origin/main' }),
    'No origin default ref is available; inspect the destination lineage before pushing.',
  )
})

test('consolidationSummary formats singular/plural counts, bump note, and backup recovery hint', () => {
  const originBackup: PreRewriteBackup = {
    branch: 'backup-20260115-073456',
    destination: 'origin',
    ref: 'refs/heads/backup-20260115-073456',
    tip: 'abcdef1234567890',
  }
  const singularSummary = consolidationSummary({
    backup: originBackup,
    bumpKeptLast: false,
    logicalCommitCount: 1,
    originalCommitCount: 1,
    originalTip: 'abcdef1234567890',
    pushGuidance: 'use a normal git push.',
  })
  assert.equal(
    singularSummary,
    '[consolidate-commits] done: 1 logical commit(s), tree byte-identical to abcdef123456. ' +
      '1 original commit replaced; the original tip is parked at refs/heads/backup-20260115-073456 ' +
      '(origin) — recover with `git fetch origin backup-20260115-073456 && git reset --hard FETCH_HEAD`. ' +
      'Push separately: use a normal git push.',
  )

  const localBackup: PreRewriteBackup = {
    ...originBackup,
    destination: 'local',
  }
  const pluralBumpSummary = consolidationSummary({
    backup: localBackup,
    bumpKeptLast: true,
    logicalCommitCount: 3,
    originalCommitCount: 7,
    originalTip: '1234567890abcdef',
    pushGuidance: 'requires force push.',
  })
  assert.equal(
    pluralBumpSummary,
    '[consolidate-commits] done: 3 logical commit(s) + bump last, tree byte-identical to 1234567890ab. ' +
      '7 original commits replaced; the original tip is parked at refs/heads/backup-20260115-073456 ' +
      '(local) — recover with `git reset --hard backup-20260115-073456`. ' +
      'Push separately: requires force push.',
  )
})
