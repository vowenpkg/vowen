import assert from 'node:assert/strict'
import test from 'node:test'

import type { PruneOutcome } from '../../../../../.vowen/scripts/backup/branches/prune.mts'
import {
  describeArchiveState,
  formatOutcomeLines,
  formatStashLines,
  logReportLines,
  reportOutcome,
  reportStashOutcome,
  truncateSubject,
} from '../../../../../.vowen/scripts/backup/branches/report.mts'
import type { StashOutcome } from '../../../../../.vowen/scripts/backup/branches/stashes.mts'

test('formatOutcomeLines formats deleted, kept, vetoed (preRoot and current), and dryRun', () => {
  const manyPaths = Array.from({ length: 12 }, (_, idx) => `file-${idx}.ts`)
  const outcome: PruneOutcome = {
    deleted: ['backup-20260101-000000', 'backup-20260102-000000'],
    kept: [
      {
        keptBecause: 'within the newest 3',
        prunable: false,
        ref: { committedAtMs: 1000, name: 'backup-20260103-000000' },
      },
      {
        prunable: false,
        ref: { committedAtMs: 2000, name: 'backup-20260104-000000' },
      },
    ],
    repoDir: '/tmp/repo-a',
    vetoed: [
      {
        name: 'backup-pre-root',
        onlyOnBackup: ['old-a.ts', 'old-b.ts'],
        preRoot: true,
      },
      {
        name: 'backup-current',
        onlyOnBackup: manyPaths,
        preRoot: false,
      },
    ],
  }

  const liveLines = formatOutcomeLines(outcome)
  assert.deepEqual(liveLines[0], { level: 'info', text: '/tmp/repo-a' })
  assert.deepEqual(liveLines[1], { level: 'info', text: '  deleted 2:' })
  assert.deepEqual(liveLines[2], {
    level: 'info',
    text: '    - backup-20260101-000000',
  })
  assert.deepEqual(liveLines[4], {
    level: 'info',
    text: '  kept backup-20260103-000000 — within the newest 3',
  })
  assert.deepEqual(liveLines[5], {
    level: 'info',
    text: '  kept backup-20260104-000000 — ',
  })

  const warnLines = liveLines.filter(line => line.level === 'warn')
  assert.match(
    warnLines[0]?.text ?? '',
    /HELD backup-pre-root — predates the default branch's root commit, so its 2 extra file\(s\)/,
  )
  assert.equal(warnLines[1]?.text, '      old-a.ts')
  assert.equal(warnLines[2]?.text, '      old-b.ts')
  assert.match(
    warnLines[3]?.text ?? '',
    /HELD backup-current — carries 12 file\(s\) the default branch lacks/,
  )
  // MAX_VETO_PATHS_SHOWN = 10
  assert.equal(warnLines.length, 1 + 2 + 1 + 10)
  assert.equal(warnLines.at(-1)?.text, '      file-9.ts')

  const dryLines = formatOutcomeLines(outcome, { dryRun: true })
  assert.equal(dryLines[1]?.text, '  would delete 2:')
})

test('formatOutcomeLines reports empty repo when no branches exist', () => {
  const emptyOutcome: PruneOutcome = {
    deleted: [],
    kept: [],
    repoDir: '/tmp/empty-repo',
    vetoed: [],
  }
  assert.deepEqual(formatOutcomeLines(emptyOutcome), [
    { level: 'info', text: '/tmp/empty-repo' },
    { level: 'info', text: '  no backup branches' },
  ])

  const keptOnlyOutcome: PruneOutcome = {
    deleted: [],
    kept: [
      {
        keptBecause: 'younger than 14 days',
        prunable: false,
        ref: { committedAtMs: 3000, name: 'backup-20260105-000000' },
      },
    ],
    repoDir: '/tmp/kept-only',
    vetoed: [],
  }
  assert.deepEqual(formatOutcomeLines(keptOnlyOutcome), [
    { level: 'info', text: '/tmp/kept-only' },
    {
      level: 'info',
      text: '  kept backup-20260105-000000 — younger than 14 days',
    },
  ])
})

test('truncateSubject collapses newlines, trims, and cuts long subjects', () => {
  assert.equal(truncateSubject('  hello\nworld  ', 20), 'hello world')
  assert.equal(truncateSubject('abcdefghij', 10), 'abcdefghij')
  assert.equal(truncateSubject('abcdefghijk', 10), 'abcdefghi…')
})

test('describeArchiveState renders operator text for all archive states', () => {
  const ref = 'refs/stash-archive/20260101-000000-abc123'
  assert.equal(describeArchiveState('existing', ref), `${ref} already holds it`)
  assert.equal(describeArchiveState('created', ref), `${ref} written`)
  assert.equal(describeArchiveState('pending', ref), `${ref} would be written`)
  assert.equal(
    describeArchiveState('failed', ref),
    `${ref} COULD NOT BE WRITTEN`,
  )
})

test('formatStashLines reports empty stash list', () => {
  const empty: StashOutcome = {
    dryRun: false,
    repoDir: '/tmp/stash-empty',
    rows: [],
  }
  assert.deepEqual(formatStashLines(empty), [
    { level: 'info', text: '/tmp/stash-empty' },
    { level: 'info', text: '  no stashes' },
  ])
})

test('formatStashLines handles populated dry and live outcomes', () => {
  const longSubject = 'x'.repeat(100)
  const populated: StashOutcome = {
    dryRun: true,
    repoDir: '/tmp/stash-repo',
    rows: [
      {
        archiveRef: 'refs/stash-archive/a',
        archiveState: 'pending',
        dropped: true,
        verdict: {
          evidence: 'already applied',
          index: 0,
          reason: 'already-applied',
          sha: 'aaa',
          subject: 'WIP on main',
          superseded: true,
        },
      },
      {
        archiveRef: 'refs/stash-archive/b',
        archiveState: 'existing',
        dropped: true,
        verdict: {
          evidence: 'unknown reason test',
          index: 2,
          reason: undefined,
          sha: 'bbb',
          subject: longSubject,
          superseded: true,
        },
      },
      {
        archiveRef: 'refs/stash-archive/c',
        archiveState: 'failed',
        dropped: false,
        verdict: {
          evidence: 'still has live files',
          index: 10,
          reason: undefined,
          sha: 'ccc',
          subject: 'keep me',
          superseded: false,
        },
      },
    ],
  }

  const dryLines = formatStashLines(populated)
  assert.equal(dryLines[0]!.text, '/tmp/stash-repo')
  // Padding aligns stash@{0} and stash@{2} to width of stash@{10} (10 chars)
  assert.equal(
    dryLines[1]!.text,
    '  stash@{0}   SUPERSEDED (already-applied)    WIP on main',
  )
  assert.equal(dryLines[1]!.level, 'info')
  assert.equal(
    dryLines[2]!.text,
    '      archive   refs/stash-archive/a would be written',
  )
  assert.equal(dryLines[3]!.text, '      evidence  already applied')
  assert.equal(dryLines[4]!.text, '      action    would drop')

  assert.match(dryLines[5]!.text, /SUPERSEDED \(unknown\).*…$/)
  assert.equal(dryLines[9]!.level, 'warn')
  assert.match(dryLines[9]!.text, /^  stash@\{10\}  KEPT/)
  assert.equal(dryLines[12]!.text, '      action    kept')
  assert.equal(dryLines[13]!.text, '  3 stash(es): would drop 2, kept 1')
  assert.match(dryLines[14]!.text, /^  dry run — no archive ref/)

  const liveLines = formatStashLines({ ...populated, dryRun: false })
  assert.equal(liveLines.at(-1)!.text, '  3 stash(es): dropped 2, kept 1')
})

test('logReportLines, reportOutcome, and reportStashOutcome route to console info and warn', t => {
  const infos: string[] = []
  const warns: string[] = []
  t.mock.method(console, 'info', (msg: string) => {
    infos.push(msg)
  })
  t.mock.method(console, 'warn', (msg: string) => {
    warns.push(msg)
  })

  logReportLines([
    { level: 'info', text: 'info line' },
    { level: 'warn', text: 'warn line' },
  ])
  assert.deepEqual(infos, ['info line'])
  assert.deepEqual(warns, ['warn line'])

  infos.length = 0
  warns.length = 0
  reportOutcome({
    deleted: [],
    kept: [],
    repoDir: '/tmp/r1',
    vetoed: [{ name: 'backup-1', onlyOnBackup: ['a.ts'], preRoot: false }],
  })
  assert.deepEqual(infos, ['/tmp/r1'])
  assert.equal(warns.length, 2)

  infos.length = 0
  warns.length = 0
  reportStashOutcome({
    dryRun: false,
    repoDir: '/tmp/r2',
    rows: [],
  })
  assert.deepEqual(infos, ['/tmp/r2', '  no stashes'])
  assert.deepEqual(warns, [])
})
