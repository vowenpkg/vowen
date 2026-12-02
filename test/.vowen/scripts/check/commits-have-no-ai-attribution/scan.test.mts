import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  AttributionScanError,
  COMMIT_FORMAT,
  UnreleasedLineError,
} from '../../../../../.vowen/scripts/check/commits-have-no-ai-attribution/commit-history.mts'
import type { GitRunner } from '../../../../../.vowen/scripts/check/commits-have-no-ai-attribution/commit-history.mts'
import {
  findAiAttributionCommits,
  findAiPrefixedBranches,
  parseBranchRefs,
  partitionBranchFindings,
  scanForAiAttribution,
  splitCommitsAtBoundary,
} from '../../../../../.vowen/scripts/check/commits-have-no-ai-attribution/scan.mts'

const RECORD_SEPARATOR = '\x1e'
const FIELD_SEPARATOR = '\x1f'

function formatGitLog(
  records: ReadonlyArray<{ sha: string; subject: string; body: string }>,
): string {
  return records
    .map(
      r =>
        `${r.sha}${FIELD_SEPARATOR}${r.subject}${FIELD_SEPARATOR}${r.body}${RECORD_SEPARATOR}`,
    )
    .join('\n')
}

function makeGitRunner(
  handler: (args: readonly string[]) => {
    ok: boolean
    stdout: string
    error?: string | undefined
  },
): GitRunner {
  return async args => handler(args)
}

function makeTableGitRunner(
  routes: ReadonlyArray<
    readonly [
      prefix: readonly string[],
      result: { ok: boolean; stdout: string; error?: string | undefined },
    ]
  >,
): GitRunner {
  return makeGitRunner(args => {
    for (const [prefix, result] of routes) {
      if (prefix.every((part, idx) => args[idx] === part)) {
        return result
      }
    }
    return { ok: false, stdout: '' }
  })
}

describe('commits-have-no-ai-attribution/scan', () => {
  it('findAiAttributionCommits filters clean commits and maps matches', () => {
    const findings = findAiAttributionCommits([
      {
        body: 'feat: normal commit\n\nNothing suspicious here.',
        sha: 'aaa111',
        subject: 'feat: normal commit',
      },
      {
        body: 'fix: bad commit\n\nCo-authored-by: Claude <noreply@anthropic.com>',
        sha: 'bbb222',
        subject: 'fix: bad commit',
      },
    ])
    assert.deepEqual(findings, [
      {
        label: 'Co-authored-by: @anthropic.com address',
        line: 'Co-authored-by: Claude <noreply@anthropic.com>',
        sha: 'bbb222',
        subject: 'fix: bad commit',
      },
    ])
    assert.deepEqual(findAiAttributionCommits([]), [])
  })

  it('parseBranchRefs trims lines and drops blank and symbolic HEAD refs', () => {
    const input = [
      '',
      '  refs/heads/main  ',
      'refs/remotes/origin/HEAD',
      'refs/remotes/origin/main\r',
      '   ',
      'refs/remotes/origin/codex/fix',
    ].join('\n')
    assert.deepEqual(parseBranchRefs(input), [
      'refs/heads/main',
      'refs/remotes/origin/main',
      'refs/remotes/origin/codex/fix',
    ])
  })

  it('findAiPrefixedBranches detects AI tool prefixes and ignores normal refs', () => {
    const findings = findAiPrefixedBranches([
      'refs/heads/main',
      'refs/heads/codex/refactor',
      'refs/remotes/origin/cursor/cleanup',
    ])
    assert.deepEqual(findings, [
      {
        branch: 'codex/refactor',
        prefix: 'codex/',
        ref: 'refs/heads/codex/refactor',
      },
      {
        branch: 'cursor/cleanup',
        prefix: 'cursor/',
        ref: 'refs/remotes/origin/cursor/cleanup',
      },
    ])
  })

  it('partitionBranchFindings separates published remote refs from local refs', () => {
    const partitioned = partitionBranchFindings([
      {
        branch: 'codex/local',
        prefix: 'codex/',
        ref: 'refs/heads/codex/local',
      },
      {
        branch: 'cursor/remote',
        prefix: 'cursor/',
        ref: 'refs/remotes/origin/cursor/remote',
      },
    ])
    assert.deepEqual(partitioned, {
      local: [
        {
          branch: 'codex/local',
          prefix: 'codex/',
          ref: 'refs/heads/codex/local',
        },
      ],
      published: [
        {
          branch: 'cursor/remote',
          prefix: 'cursor/',
          ref: 'refs/remotes/origin/cursor/remote',
        },
      ],
    })
  })

  it('splitCommitsAtBoundary handles missing boundary, no-tags, no-ancestor-tag, and ancestor-tag', async () => {
    const sampleFinding = {
      label: 'Co-authored-by: @anthropic.com address',
      line: 'Co-authored-by: Claude <noreply@anthropic.com>',
      sha: 'sha-unreleased',
      subject: 'feat: unreleased',
    }
    const frozenFinding = {
      label: 'Co-authored-by: @anthropic.com address',
      line: 'Co-authored-by: Claude <noreply@anthropic.com>',
      sha: 'sha-released',
      subject: 'feat: released',
    }
    const dummyGit = makeGitRunner(() => ({ ok: true, stdout: '' }))

    assert.deepEqual(
      await splitCommitsAtBoundary(
        dummyGit,
        { boundary: undefined, records: [], scanRef: 'HEAD', scope: 'HEAD' },
        [sampleFinding],
      ),
      { commits: [sampleFinding], frozen: [] },
    )

    assert.deepEqual(
      await splitCommitsAtBoundary(
        dummyGit,
        {
          boundary: { kind: 'no-tags' },
          records: [],
          scanRef: 'HEAD',
          scope: 'HEAD',
        },
        [sampleFinding],
      ),
      { commits: [sampleFinding], frozen: [] },
    )

    assert.deepEqual(
      await splitCommitsAtBoundary(
        dummyGit,
        {
          boundary: { kind: 'no-ancestor-tag', ref: 'HEAD', tagCount: 2 },
          records: [],
          scanRef: 'HEAD',
          scope: 'HEAD',
        },
        [],
      ),
      { commits: [], frozen: [] },
    )

    await assert.rejects(
      () =>
        splitCommitsAtBoundary(
          dummyGit,
          {
            boundary: { kind: 'no-ancestor-tag', ref: 'HEAD', tagCount: 2 },
            records: [],
            scanRef: 'HEAD',
            scope: 'HEAD',
          },
          [sampleFinding],
        ),
      error =>
        error instanceof UnreleasedLineError &&
        error.tagPattern === undefined &&
        error.tagCount === 2,
    )

    await assert.rejects(
      () =>
        splitCommitsAtBoundary(
          dummyGit,
          {
            boundary: {
              kind: 'no-ancestor-tag',
              ref: 'HEAD',
              tagCount: 1,
              tagPattern: 'v*',
            },
            records: [],
            scanRef: 'HEAD',
            scope: 'HEAD',
          },
          [sampleFinding],
        ),
      error =>
        error instanceof UnreleasedLineError &&
        error.tagPattern === 'v*' &&
        error.findingCount === 1,
    )

    const splitGit = makeGitRunner(args => {
      if (
        args[0] === 'rev-list' &&
        args[1] === 'HEAD' &&
        args[2] === '^sha-boundary'
      ) {
        return { ok: true, stdout: 'sha-unreleased\n' }
      }
      return { ok: false, stdout: '' }
    })

    assert.deepEqual(
      await splitCommitsAtBoundary(
        splitGit,
        {
          boundary: {
            commit: 'sha-boundary',
            kind: 'ancestor-tag',
            of: 'HEAD',
            tag: 'v1.0.0',
          },
          records: [],
          scanRef: 'HEAD',
          scope: 'HEAD',
        },
        [sampleFinding, frozenFinding],
      ),
      { commits: [sampleFinding], frozen: [frozenFinding] },
    )
  })

  it('scanForAiAttribution throws AttributionScanError when work tree or HEAD is invalid', async () => {
    await assert.rejects(
      () =>
        scanForAiAttribution(
          makeGitRunner(() => ({
            error: 'not a git repository',
            ok: false,
            stdout: '',
          })),
        ),
      error =>
        error instanceof AttributionScanError &&
        error.message.includes(
          'git could not read this directory as a work tree: not a git repository',
        ),
    )

    await assert.rejects(
      () =>
        scanForAiAttribution(
          makeGitRunner(() => ({ ok: true, stdout: 'false\n' })),
        ),
      error =>
        error instanceof AttributionScanError &&
        error.message === 'git could not read this directory as a work tree',
    )

    await assert.rejects(
      () =>
        scanForAiAttribution(
          makeGitRunner(args => {
            if (args[1] === '--is-inside-work-tree') {
              return { ok: true, stdout: 'true\n' }
            }
            return { error: 'bad HEAD', ok: false, stdout: '' }
          }),
        ),
      error =>
        error instanceof AttributionScanError &&
        error.message === 'the repository has no commits: bad HEAD',
    )

    await assert.rejects(
      () =>
        scanForAiAttribution(
          makeGitRunner(args => {
            if (args[1] === '--is-inside-work-tree') {
              return { ok: true, stdout: 'true\n' }
            }
            return { ok: true, stdout: '\n' }
          }),
        ),
      error =>
        error instanceof AttributionScanError &&
        error.message === 'the repository has no commits',
    )
  })

  it('scanForAiAttribution scans HEAD with boundary and candidate branch context', async () => {
    const git = makeTableGitRunner([
      [['rev-parse', '--is-inside-work-tree'], { ok: true, stdout: 'true\n' }],
      [
        ['rev-parse', '--verify', '--quiet', 'HEAD'],
        { ok: true, stdout: 'sha-head\n' },
      ],
      [
        ['rev-parse', '--is-shallow-repository'],
        { ok: true, stdout: 'false\n' },
      ],
      [['describe'], { ok: true, stdout: 'v1.0.0\n' }],
      [
        ['rev-parse', '--verify', '--quiet', 'v1.0.0^{commit}'],
        { ok: true, stdout: 'sha-tag\n' },
      ],
      [['merge-base', '--is-ancestor'], { ok: true, stdout: '' }],
      [
        ['log', 'HEAD', COMMIT_FORMAT],
        {
          ok: true,
          stdout: formatGitLog([
            {
              body: 'feat: top\n\nCo-authored-by: Claude <noreply@anthropic.com>',
              sha: 'sha-head',
              subject: 'feat: top',
            },
            {
              body: 'chore: old\n\nCo-authored-by: Claude <noreply@anthropic.com>',
              sha: 'sha-tag',
              subject: 'chore: old',
            },
          ]),
        },
      ],
      [['rev-list', 'HEAD'], { ok: true, stdout: 'sha-head\n' }],
      [['symbolic-ref', '--quiet', 'HEAD'], { ok: false, stdout: '' }],
      [['check-ref-format'], { ok: true, stdout: '' }],
    ])

    const aiBranchResult = await scanForAiAttribution(git, {
      candidateContext: {
        githubActions: 'true',
        githubEventName: 'pull_request',
        githubHeadRef: 'codex/fix-bug',
      },
    })
    assert.equal(aiBranchResult.commitsScanned, 2)
    assert.equal(aiBranchResult.branchesScanned, 1)
    assert.equal(aiBranchResult.commits.length, 1)
    assert.equal(aiBranchResult.frozenCommits.length, 1)
    assert.deepEqual(aiBranchResult.branches, [
      {
        branch: 'codex/fix-bug',
        prefix: 'codex/',
        ref: 'refs/heads/codex/fix-bug',
      },
    ])
    assert.deepEqual(aiBranchResult.localBranches, [])

    const noBranchResult = await scanForAiAttribution(git)
    assert.deepEqual(noBranchResult.branches, [])
    assert.equal(noBranchResult.branchesScanned, 1)
  })

  it('scanForAiAttribution supports unpushed mode', async () => {
    const git = makeTableGitRunner([
      [['rev-parse', '--is-inside-work-tree'], { ok: true, stdout: 'true\n' }],
      [
        ['rev-parse', '--verify', '--quiet', 'HEAD'],
        { ok: true, stdout: 'sha-head\n' },
      ],
      [
        ['symbolic-ref', 'refs/remotes/origin/HEAD'],
        { ok: true, stdout: 'refs/remotes/origin/main\n' },
      ],
      [['symbolic-ref', '--short'], { ok: true, stdout: 'feat/x\n' }],
      [
        ['symbolic-ref', '--quiet'],
        { ok: true, stdout: 'refs/heads/feat/x\n' },
      ],
      [
        ['rev-parse', '--verify', '--quiet', 'refs/heads/main'],
        { ok: true, stdout: 'sha-main\n' },
      ],
      [
        ['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/main'],
        { ok: true, stdout: 'sha-origin-main\n' },
      ],
      [
        ['log', 'HEAD'],
        {
          ok: true,
          stdout: formatGitLog([
            {
              body: 'feat: unpushed',
              sha: 'sha-head',
              subject: 'feat: unpushed',
            },
          ]),
        },
      ],
    ])

    const result = await scanForAiAttribution(git, { unpushed: true })
    assert.equal(result.boundary, undefined)
    assert.equal(result.commitsScanned, 1)
    assert.deepEqual(result.commits, [])
    assert.equal(result.scope, 'HEAD not main origin/main')
  })

  it('scanForAiAttribution supports --all mode and throws when git for-each-ref fails', async () => {
    const baseHandler = (args: readonly string[]) => {
      if (args[0] === 'rev-parse' && args[1] === '--is-inside-work-tree') {
        return { ok: true, stdout: 'true\n' }
      }
      if (
        args[0] === 'rev-parse' &&
        args[1] === '--verify' &&
        args[3] === 'HEAD'
      ) {
        return { ok: true, stdout: 'sha-head\n' }
      }
      if (args[0] === 'rev-parse' && args[1] === '--is-shallow-repository') {
        return { ok: true, stdout: 'false\n' }
      }
      if (args[0] === 'log' && args[1] === '--all') {
        return {
          ok: true,
          stdout: formatGitLog([
            { body: 'init', sha: 'sha-head', subject: 'init' },
          ]),
        }
      }
      return { ok: false, stdout: '' }
    }

    await assert.rejects(
      () =>
        scanForAiAttribution(
          makeGitRunner(args => {
            if (args[0] === 'for-each-ref') {
              return { error: 'boom', ok: false, stdout: '' }
            }
            return baseHandler(args)
          }),
          { all: true },
        ),
      error =>
        error instanceof AttributionScanError &&
        error.message === 'git for-each-ref failed: boom',
    )

    const result = await scanForAiAttribution(
      makeGitRunner(args => {
        if (args[0] === 'for-each-ref') {
          return {
            ok: true,
            stdout: [
              'refs/heads/main',
              'refs/heads/codex/local',
              'refs/remotes/origin/HEAD',
              'refs/remotes/origin/cursor/remote',
            ].join('\n'),
          }
        }
        return baseHandler(args)
      }),
      { all: true },
    )

    assert.equal(result.branchesScanned, 3)
    assert.deepEqual(result.branches, [
      {
        branch: 'cursor/remote',
        prefix: 'cursor/',
        ref: 'refs/remotes/origin/cursor/remote',
      },
    ])
    assert.deepEqual(result.localBranches, [
      {
        branch: 'codex/local',
        prefix: 'codex/',
        ref: 'refs/heads/codex/local',
      },
    ])
    assert.equal(result.scope, 'all reachable history')
  })
})
