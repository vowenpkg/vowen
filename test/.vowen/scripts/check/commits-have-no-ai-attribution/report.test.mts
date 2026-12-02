import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { UnreleasedLineError } from '../../../../../.vowen/scripts/check/commits-have-no-ai-attribution/commit-history.mts'
import {
  formatCleanSummary,
  formatFindings,
  formatScopeNotes,
  formatUnreleasedLine,
} from '../../../../../.vowen/scripts/check/commits-have-no-ai-attribution/report.mts'

import type { AttributionScan } from '../../../../../.vowen/scripts/check/commits-have-no-ai-attribution/scan.mts'

function makeScan(overrides: Partial<AttributionScan> = {}): AttributionScan {
  return {
    boundary: undefined,
    branches: [],
    branchesScanned: 2,
    commits: [],
    commitsScanned: 10,
    frozenCommits: [],
    localBranches: [],
    scope: 'origin/main',
    ...overrides,
  }
}

describe('report', () => {
  describe('formatScopeNotes', () => {
    it('returns an empty list when nothing extra applies', () => {
      assert.deepEqual(formatScopeNotes(makeScan()), [])
    })

    it('notes frozen commits when frozenCommits and boundary are present', () => {
      const notes = formatScopeNotes(
        makeScan({
          boundary: {
            commit: 'abc1234',
            kind: 'declared-tag',
            tag: 'v1.2.3',
          },
          frozenCommits: [
            {
              label: 'Co-authored-by',
              line: 'Co-authored-by: Bot <bot@example.com>',
              sha: '1111111111112222',
              subject: 'old commit',
            },
          ],
        }),
      )
      assert.equal(notes.length, 1)
      assert.match(
        notes[0]!,
        /1 offending commit\(s\) at or below the v1\.2\.3 \(declared in release\.releaseLine\.boundaryTag\) release boundary are frozen and not reported\./,
      )
    })

    it('does not emit a frozen note if boundary is missing', () => {
      const notes = formatScopeNotes(
        makeScan({
          boundary: undefined,
          frozenCommits: [
            {
              label: 'Co-authored-by',
              line: 'Co-authored-by: Bot <bot@example.com>',
              sha: '1111111111112222',
              subject: 'old commit',
            },
          ],
        }),
      )
      assert.deepEqual(notes, [])
    })

    it('notes when the repository carries no tags', () => {
      const notes = formatScopeNotes(
        makeScan({
          boundary: { kind: 'no-tags' },
        }),
      )
      assert.deepEqual(notes, [
        '[commits-have-no-ai-attribution] the repository carries no tags, so nothing is released yet and the whole default-branch history is the unreleased tail.',
      ])
    })

    it('notes when no ancestor tag matches without tagPattern', () => {
      const notes = formatScopeNotes(
        makeScan({
          boundary: {
            kind: 'no-ancestor-tag',
            ref: 'origin/main',
            tagCount: 3,
          },
        }),
      )
      assert.deepEqual(notes, [
        "[commits-have-no-ai-attribution] no release boundary: 3 tag(s) exist but none is in origin/main's history, so the whole branch was scanned.",
      ])
    })

    it('notes when no ancestor tag matches with tagPattern', () => {
      const notes = formatScopeNotes(
        makeScan({
          boundary: {
            kind: 'no-ancestor-tag',
            ref: 'origin/v1',
            tagCount: 2,
            tagPattern: 'v*',
          },
        }),
      )
      assert.deepEqual(notes, [
        "[commits-have-no-ai-attribution] no release boundary: 2 tag(s) match the declared release.releaseLine.tagPattern `v*` but none is in origin/v1's history, so the whole branch was scanned.",
      ])
    })

    it('notes local branches with an AI-agent prefix', () => {
      const notes = formatScopeNotes(
        makeScan({
          localBranches: [
            {
              branch: 'claude/fix-bug',
              prefix: 'claude/',
              ref: 'refs/heads/claude/fix-bug',
            },
            {
              branch: 'codex/chore',
              prefix: 'codex/',
              ref: 'refs/heads/codex/chore',
            },
          ],
        }),
      )
      assert.deepEqual(notes, [
        '[commits-have-no-ai-attribution] local branch "claude/fix-bug" carries the "claude/" AI-agent prefix. It is not published, so it does not fail; rename it before pushing.',
        '[commits-have-no-ai-attribution] local branch "codex/chore" carries the "codex/" AI-agent prefix. It is not published, so it does not fail; rename it before pushing.',
      ])
    })
  })

  describe('formatFindings', () => {
    it('formats commit-only findings with commit fix instructions', () => {
      const text = formatFindings(
        makeScan({
          commits: [
            {
              label: 'Co-authored-by',
              line: 'Co-authored-by: Claude <noreply@anthropic.com>',
              sha: 'abcdef1234567890',
              subject: 'feat: add check',
            },
          ],
          scope: 'HEAD..origin/main',
        }),
      )
      assert.match(text, /Where — 1 commit\(s\) \(HEAD\.\.origin\/main\):/)
      assert.match(text, /abcdef123456 feat: add check/)
      assert.match(
        text,
        /saw:\s+Co-authored-by: Claude <noreply@anthropic\.com>/,
      )
      assert.match(text, /wanted:\s+no attribution trailer \(Co-authored-by\)/)
      assert.match(text, /git commit --amend/)
      assert.doesNotMatch(text, /Where — \d+ branch\(es\):/)
      assert.doesNotMatch(text, /git branch -m/)
    })

    it('formats branch-only findings with branch fix instructions', () => {
      const text = formatFindings(
        makeScan({
          branches: [
            {
              branch: 'claude/wip',
              prefix: 'claude/',
              ref: 'refs/remotes/origin/claude/wip',
            },
          ],
        }),
      )
      assert.match(text, /Where — 1 branch\(es\):/)
      assert.match(text, /refs\/remotes\/origin\/claude\/wip/)
      assert.match(text, /saw:\s+branch name "claude\/wip"/)
      assert.match(
        text,
        /wanted:\s+no "claude\/" AI-agent prefix on the branch name/,
      )
      assert.match(text, /git branch -m <old> refactor\/<topic>/)
      assert.doesNotMatch(text, /Where — \d+ commit\(s\)/)
      assert.doesNotMatch(text, /git commit --amend/)
    })

    it('formats both commit and branch findings together', () => {
      const text = formatFindings(
        makeScan({
          branches: [
            {
              branch: 'cursor/experiment',
              prefix: 'cursor/',
              ref: 'refs/remotes/origin/cursor/experiment',
            },
          ],
          commits: [
            {
              label: 'Generated-by',
              line: 'Generated-by: Tool',
              sha: '1234567890abcdef',
              subject: 'chore: update',
            },
          ],
        }),
      )
      assert.match(text, /Where — 1 commit\(s\)/)
      assert.match(text, /Where — 1 branch\(es\)/)
      assert.match(text, /git commit --amend/)
      assert.match(text, /git branch -m/)
    })
  })

  describe('formatUnreleasedLine', () => {
    it('formats report without tagPattern', () => {
      const error = new UnreleasedLineError({
        findingCount: 2,
        ref: 'origin/main',
        tagCount: 5,
      })
      const text = formatUnreleasedLine(error, '/tmp/repo')
      assert.match(text, /Where:\s+\/tmp\/repo — origin\/main/)
      assert.match(
        text,
        /Saw:\s+2 AI-attribution finding\(s\), and none of the/,
      )
      assert.match(
        text,
        /repository's 5 tag\(s\) is in origin\/main's history\./,
      )
      assert.doesNotMatch(text, /matching the declared/)
    })

    it('formats report with tagPattern', () => {
      const error = new UnreleasedLineError({
        findingCount: 1,
        ref: 'origin/v1',
        tagCount: 4,
        tagPattern: 'v1.*',
      })
      const text = formatUnreleasedLine(error, '/tmp/repo')
      assert.match(text, /4 tag\(s\) matching the declared/)
      assert.match(
        text,
        /release\.releaseLine\.tagPattern `v1\.\*` is in origin\/v1's/,
      )
      assert.match(text, /pattern is honored as declared/)
    })
  })

  describe('formatCleanSummary', () => {
    it('omits boundary when undefined', () => {
      const summary = formatCleanSummary(
        makeScan({
          boundary: undefined,
          branchesScanned: 3,
          commitsScanned: 7,
          scope: '--all',
        }),
      )
      assert.equal(
        summary,
        '[commits-have-no-ai-attribution] ok — 7 commit(s) (--all) and 3 branch(es) carry no AI attribution.',
      )
    })

    it('includes described boundary when present', () => {
      const summary = formatCleanSummary(
        makeScan({
          boundary: {
            commit: 'deadbeef',
            kind: 'ancestor-tag',
            of: 'origin/main',
            tag: 'v2.1.0',
          },
          branchesScanned: 1,
          commitsScanned: 4,
          scope: 'origin/main',
        }),
      )
      assert.equal(
        summary,
        '[commits-have-no-ai-attribution] ok — 4 commit(s) (origin/main, boundary v2.1.0 (newest tag reachable from origin/main)) and 1 branch(es) carry no AI attribution.',
      )
    })
  })
})
