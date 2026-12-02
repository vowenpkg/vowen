import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type {
  Attribution,
  Finding,
  NetZeroFile,
  OscillationRun,
  RepoThrashReport,
  RevertPair,
  ThrashReport,
  WindowCommit,
} from '../../../../.vowen/scripts/auditing-history/types.mts'

describe('auditing-history/types', () => {
  it('loads module and validates exported structural type contracts', async () => {
    const mod =
      await import('../../../../.vowen/scripts/auditing-history/types.mts')
    assert.equal(typeof mod, 'object')

    const attributions: Attribution[] = [
      'same-session',
      'cross-session',
      'cross-author',
    ]

    const original: WindowCommit = {
      sha: '1111111',
      subject: 'feat: add flag',
      authorName: 'Alice',
      authorEmail: 'alice@example.com',
      when: '2026-11-28T10:00:00.000Z',
      isRevertTagged: false,
      patchId: 'patch-abc',
    }
    const undo: WindowCommit = {
      sha: '2222222',
      subject: 'chore: remove flag',
      authorName: 'Bob',
      authorEmail: 'bob@example.com',
      when: '2026-11-28T11:00:00.000Z',
      isRevertTagged: false,
      patchId: undefined,
    }

    const revertFinding: RevertPair = {
      kind: 'untagged-revert',
      original,
      undo,
      attribution: attributions[2]!,
    }
    const oscillationFinding: OscillationRun = {
      kind: 'oscillation',
      file: 'src/index.ts',
      commits: [original, undo],
      attribution: attributions[1]!,
    }
    const netZeroFinding: NetZeroFile = {
      kind: 'net-zero',
      file: 'src/util.ts',
      touchCount: 4,
      netLineDelta: 0,
      attribution: attributions[0]!,
    }

    const findings: Finding[] = [
      revertFinding,
      oscillationFinding,
      netZeroFinding,
    ]

    const repoReport: RepoThrashReport = {
      repo: 'vowen',
      branch: 'main',
      windowDays: 14,
      sinceTag: undefined,
      commitCount: 2,
      findings,
    }

    const report: ThrashReport = {
      repos: [repoReport],
      generatedAt: '2026-11-28T12:00:00.000Z',
    }

    assert.equal(report.repos.length, 1)
    assert.equal(report.repos[0]?.findings[0]?.kind, 'untagged-revert')
    assert.equal(report.repos[0]?.findings[1]?.kind, 'oscillation')
    assert.equal(report.repos[0]?.findings[2]?.kind, 'net-zero')
    assert.equal(undo.patchId, undefined)
  })
})
