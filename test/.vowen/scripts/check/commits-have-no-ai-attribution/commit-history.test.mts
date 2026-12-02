import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'

import {
  assertNotShallowCheckout,
  AttributionScanError,
  COMMIT_FORMAT,
  describeGitFailure,
  gitRunner,
  parseCommitRecords,
  readCommitRecords,
  resolveDefaultBranch,
  resolveScanRef,
  resolveScopeExclusions,
  scanAllHistoryCommits,
  scanDefaultBranchCommits,
  scanHeadCommits,
  scanUnpushedCommits,
  UnreleasedLineError,
} from '../../../../../.vowen/scripts/check/commits-have-no-ai-attribution/commit-history.mts'

import type { GitRunner } from '../../../../../.vowen/scripts/check/commits-have-no-ai-attribution/commit-history.mts'

const REC_SEP = '\x1e'
const FIELD_SEP = '\x1f'

type MockGitResponse = {
  ok: boolean
  stdout: string
  error?: string | undefined
}

function createScriptedGit(
  handler: (args: readonly string[], index: number) => MockGitResponse,
): { git: GitRunner; calls: string[][] } {
  const calls: string[][] = []
  const git: GitRunner = async args => {
    const idx = calls.length
    calls.push([...args])
    return handler(args, idx)
  }
  return { calls, git }
}

describe('AttributionScanError and UnreleasedLineError', () => {
  it('formats UnreleasedLineError with and without tagPattern', () => {
    const plain = new UnreleasedLineError({
      findingCount: 2,
      ref: 'HEAD',
      tagCount: 5,
    })
    assert.ok(plain instanceof AttributionScanError)
    assert.equal(plain.findingCount, 2)
    assert.equal(plain.ref, 'HEAD')
    assert.equal(plain.tagCount, 5)
    assert.equal(plain.tagPattern, undefined)
    assert.match(
      plain.message,
      /HEAD carries 2 AI-attribution finding\(s\), and none of the repository's 5 tag\(s\) is in its history/,
    )

    const patterned = new UnreleasedLineError({
      findingCount: 1,
      ref: 'origin/main',
      tagCount: 3,
      tagPattern: 'v*',
    })
    assert.equal(patterned.tagPattern, 'v*')
    assert.match(
      patterned.message,
      /none of the 3 tag\(s\) matching the declared release\.releaseLine\.tagPattern `v\*`/,
    )
  })
})

describe('gitRunner', () => {
  it('executes real git commands in a temporary repo and captures failures', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-commit-history-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const git = gitRunner(dir)
    const init = await git(['init', '-b', 'main'])
    assert.equal(init.ok, true)

    await git(['config', 'user.name', 'Test User'])
    await git(['config', 'user.email', 'test@example.com'])
    await git(['config', 'commit.gpgsign', 'false'])
    await git(['config', 'tag.gpgSign', 'false'])
    await git(['config', 'core.hooksPath', '/dev/null'])
    const commit = await git([
      'commit',
      '--allow-empty',
      '-m',
      'chore: initial commit',
    ])
    assert.equal(commit.ok, true)

    const head = await git(['rev-parse', 'HEAD'])
    assert.equal(head.ok, true)
    assert.match(head.stdout.trim(), /^[0-9a-f]{40}$/)

    const missing = await git(['rev-parse', '--verify', 'does-not-exist'])
    assert.equal(missing.ok, false)
    assert.equal(missing.stdout, '')
    assert.ok(missing.error && missing.error.length > 0)
  })
})

describe('parseCommitRecords and describeGitFailure', () => {
  it('parses COMMIT_FORMAT records, skips blanks and malformed chunks, and preserves field separators in body', () => {
    assert.deepEqual(parseCommitRecords(''), [])
    assert.deepEqual(parseCommitRecords(`\n${REC_SEP}   \n${REC_SEP}`), [])

    const sample = [
      '',
      `bad-chunk-without-separators`,
      `\n\n1111111111111111111111111111111111111111${FIELD_SEP}feat: one${FIELD_SEP}feat: one\n\nbody${FIELD_SEP}extra`,
      `2222222222222222222222222222222222222222${FIELD_SEP}fix: two${FIELD_SEP}fix: two\n`,
      '',
    ].join(REC_SEP)

    assert.deepEqual(parseCommitRecords(sample), [
      {
        body: `feat: one\n\nbody${FIELD_SEP}extra`,
        sha: '1111111111111111111111111111111111111111',
        subject: 'feat: one',
      },
      {
        body: 'fix: two\n',
        sha: '2222222222222222222222222222222222222222',
        subject: 'fix: two',
      },
    ])
  })

  it('formats git failure messages with and without an error string', () => {
    assert.equal(describeGitFailure('git log', {}), 'git log failed')
    assert.equal(
      describeGitFailure('git log', { error: 'bad revision' }),
      'git log failed: bad revision',
    )
  })
})

describe('assertNotShallowCheckout', () => {
  it('passes when rev-parse fails or returns false', async () => {
    const prevGa = process.env['GITHUB_ACTIONS']
    delete process.env['GITHUB_ACTIONS']
    try {
      const { git: failGit } = createScriptedGit(() => ({
        ok: false,
        stdout: '',
      }))
      await assertNotShallowCheckout(failGit)

      const { git: fullGit } = createScriptedGit(() => ({
        ok: true,
        stdout: 'false\n',
      }))
      await assertNotShallowCheckout(fullGit)
    } finally {
      if (prevGa === undefined) {
        delete process.env['GITHUB_ACTIONS']
      } else {
        process.env['GITHUB_ACTIONS'] = prevGa
      }
    }
  })

  it('throws on shallow checkouts outside CI', async () => {
    const { git } = createScriptedGit(() => ({
      ok: true,
      stdout: 'true\n',
    }))
    await assert.rejects(
      () => assertNotShallowCheckout(git, {}),
      err =>
        err instanceof AttributionScanError &&
        err.message.includes('shallow clone') &&
        !err.message.includes('CI self-heal'),
    )
  })

  it('self-heals in GitHub Actions when unshallow fetch succeeds and clears shallow state', async () => {
    let shallowCalls = 0
    const { calls, git } = createScriptedGit(args => {
      if (args[0] === 'rev-parse') {
        shallowCalls += 1
        return { ok: true, stdout: shallowCalls === 1 ? 'true\n' : 'false\n' }
      }
      if (args[0] === 'fetch') {
        return { ok: true, stdout: '' }
      }
      return { ok: false, stdout: '' }
    })

    await assertNotShallowCheckout(git, { GITHUB_ACTIONS: 'true' })
    assert.equal(calls.length, 3)
    assert.deepEqual(calls[1], [
      'fetch',
      '--quiet',
      '--unshallow',
      '--tags',
      'origin',
    ])
  })

  it('throws diagnostic CI heal error when still shallow after fetch', async () => {
    const { git: okStillShallow } = createScriptedGit(args => {
      if (args[0] === 'rev-parse') {
        return { ok: true, stdout: 'true\n' }
      }
      return { ok: true, stdout: '' }
    })
    await assert.rejects(
      () =>
        assertNotShallowCheckout(okStillShallow, { GITHUB_ACTIONS: 'true' }),
      err =>
        err instanceof AttributionScanError &&
        err.message.includes(
          'CI self-heal fetch exited 0 yet the checkout is still shallow',
        ),
    )

    const { git: failedFetchWithReason } = createScriptedGit(args => {
      if (args[0] === 'rev-parse') {
        return { ok: true, stdout: 'true\n' }
      }
      return { error: 'remote hung up', ok: false, stdout: '' }
    })
    await assert.rejects(
      () =>
        assertNotShallowCheckout(failedFetchWithReason, {
          GITHUB_ACTIONS: 'true',
        }),
      err =>
        err instanceof AttributionScanError &&
        err.message.includes('CI self-heal fetch failed: remote hung up'),
    )

    const { git: failedFetchNoReason } = createScriptedGit(args => {
      if (args[0] === 'rev-parse') {
        return { ok: true, stdout: 'true\n' }
      }
      return { ok: false, stdout: '' }
    })
    await assert.rejects(
      () =>
        assertNotShallowCheckout(failedFetchNoReason, {
          GITHUB_ACTIONS: 'true',
        }),
      err =>
        err instanceof AttributionScanError &&
        err.message.includes(
          'CI self-heal fetch failed: git reported no error text',
        ),
    )
  })
})

describe('readCommitRecords', () => {
  it('throws when git log fails or returns zero records, and returns parsed records otherwise', async () => {
    const { git: failGit } = createScriptedGit(() => ({
      error: 'unknown revision',
      ok: false,
      stdout: '',
    }))
    await assert.rejects(
      () => readCommitRecords(failGit, ['HEAD']),
      err =>
        err instanceof AttributionScanError &&
        err.message.includes('unknown revision'),
    )

    const { git: emptyGit } = createScriptedGit(() => ({
      ok: true,
      stdout: '',
    }))
    await assert.rejects(
      () => readCommitRecords(emptyGit, ['HEAD']),
      err =>
        err instanceof AttributionScanError &&
        err.message.includes('resolved 0 commits'),
    )

    const { git: okGit } = createScriptedGit(() => ({
      ok: true,
      stdout: `aaaa${FIELD_SEP}chore: ok${FIELD_SEP}chore: ok${REC_SEP}`,
    }))
    const records = await readCommitRecords(okGit, ['HEAD'])
    assert.equal(records.length, 1)
    assert.equal(records[0]!.sha, 'aaaa')
  })
})

describe('resolveScopeExclusions, resolveDefaultBranch, and resolveScanRef', () => {
  it('computes exclusions for feature branch, default branch, and missing refs', () => {
    assert.deepEqual(
      resolveScopeExclusions({
        currentBranch: 'feat/x',
        defaultBranch: 'main',
        hasLocalDefault: true,
        hasRemoteDefault: true,
      }),
      ['main', 'origin/main'],
    )
    assert.deepEqual(
      resolveScopeExclusions({
        currentBranch: 'main',
        defaultBranch: 'main',
        hasLocalDefault: true,
        hasRemoteDefault: true,
      }),
      ['origin/main'],
    )
    assert.deepEqual(
      resolveScopeExclusions({
        currentBranch: undefined,
        defaultBranch: 'main',
        hasLocalDefault: true,
        hasRemoteDefault: false,
      }),
      ['main'],
    )
    assert.deepEqual(
      resolveScopeExclusions({
        currentBranch: 'feat/x',
        defaultBranch: 'main',
        hasLocalDefault: false,
        hasRemoteDefault: false,
      }),
      [],
    )
  })

  it('resolves default branch from origin/HEAD, then main, then master, else undefined', async () => {
    const { git: originGit } = createScriptedGit(args => {
      if (args[0] === 'symbolic-ref') {
        return { ok: true, stdout: 'refs/remotes/origin/develop\n' }
      }
      return { ok: false, stdout: '' }
    })
    assert.equal(await resolveDefaultBranch(originGit), 'develop')

    const { git: mainGit } = createScriptedGit(args => {
      if (args[3] === 'refs/heads/main') {
        return { ok: true, stdout: 'abc\n' }
      }
      return { ok: false, stdout: '' }
    })
    assert.equal(await resolveDefaultBranch(mainGit), 'main')

    const { git: masterGit } = createScriptedGit(args => {
      if (args[3] === 'refs/heads/master') {
        return { ok: true, stdout: 'def\n' }
      }
      return { ok: false, stdout: '' }
    })
    assert.equal(await resolveDefaultBranch(masterGit), 'master')

    const { git: noneGit } = createScriptedGit(() => ({
      ok: false,
      stdout: '',
    }))
    assert.equal(await resolveDefaultBranch(noneGit), undefined)
  })

  it('resolves scanRef from origin/<default>, then local <default>, else undefined', async () => {
    const { git: remoteGit } = createScriptedGit(args => {
      if (args[3] === 'refs/remotes/origin/main') {
        return { ok: true, stdout: 'abc\n' }
      }
      return { ok: false, stdout: '' }
    })
    assert.equal(await resolveScanRef(remoteGit, 'main'), 'origin/main')

    const { git: localGit } = createScriptedGit(args => {
      if (args[3] === 'refs/heads/main') {
        return { ok: true, stdout: 'abc\n' }
      }
      return { ok: false, stdout: '' }
    })
    assert.equal(await resolveScanRef(localGit, 'main'), 'main')

    const { git: noneGit } = createScriptedGit(() => ({
      ok: false,
      stdout: '',
    }))
    assert.equal(await resolveScanRef(noneGit, 'main'), undefined)
  })
})

describe('scope scanners', () => {
  it('scanUnpushedCommits handles missing default branch (success and failure)', async () => {
    const { git: okGit } = createScriptedGit(args => {
      if (args[0] === 'log' && args[1] === '--all') {
        return {
          ok: true,
          stdout: `1111${FIELD_SEP}chore: a${FIELD_SEP}chore: a${REC_SEP}`,
        }
      }
      return { ok: false, stdout: '' }
    })
    const res = await scanUnpushedCommits(okGit)
    assert.equal(res.boundary, undefined)
    assert.equal(res.scanRef, undefined)
    assert.equal(
      res.scope,
      'all reachable history (no default branch resolved)',
    )
    assert.equal(res.records.length, 1)

    const { git: failGit } = createScriptedGit(args => {
      if (args[0] === 'log') {
        return { error: 'no commits', ok: false, stdout: '' }
      }
      return { ok: false, stdout: '' }
    })
    await assert.rejects(
      () => scanUnpushedCommits(failGit),
      err =>
        err instanceof AttributionScanError &&
        err.message.includes('git log --all failed: no commits'),
    )
  })

  it('scanUnpushedCommits excludes default refs when present and handles empty/missing refs and log errors', async () => {
    const { calls, git: featGit } = createScriptedGit(args => {
      if (args[0] === 'symbolic-ref' && args[1] === '--short') {
        return { ok: true, stdout: 'feat/topic\n' }
      }
      if (args[0] === 'symbolic-ref') {
        return { ok: false, stdout: '' }
      }
      if (args[0] === 'rev-parse') {
        return { ok: true, stdout: '1111\n' }
      }
      if (args[0] === 'log') {
        assert.deepEqual(args, [
          'log',
          'HEAD',
          COMMIT_FORMAT,
          '^main',
          '^origin/main',
        ])
        return { ok: true, stdout: '' }
      }
      return { ok: false, stdout: '' }
    })
    const featRes = await scanUnpushedCommits(featGit)
    assert.equal(featRes.scope, 'HEAD not main origin/main')
    assert.deepEqual(featRes.records, [])
    assert.ok(calls.some(c => c[0] === 'log'))

    const { git: noRefsGit } = createScriptedGit(args => {
      if (args[0] === 'symbolic-ref' && args[1] === '--short') {
        return { ok: true, stdout: '  \n' }
      }
      if (args[0] === 'symbolic-ref') {
        return { ok: true, stdout: 'refs/remotes/origin/main\n' }
      }
      if (args[0] === 'rev-parse') {
        return { ok: false, stdout: '' }
      }
      if (args[0] === 'log') {
        assert.deepEqual(args, ['log', 'HEAD', COMMIT_FORMAT])
        return { ok: true, stdout: '' }
      }
      return { ok: false, stdout: '' }
    })
    const noRefsRes = await scanUnpushedCommits(noRefsGit)
    assert.equal(noRefsRes.scope, 'HEAD (no default-branch ref to exclude)')

    const { git: failLogGit } = createScriptedGit(args => {
      if (args[0] === 'symbolic-ref' && args[1] === '--short') {
        return { ok: false, stdout: '' }
      }
      if (args[0] === 'symbolic-ref') {
        return { ok: true, stdout: 'refs/remotes/origin/main\n' }
      }
      if (args[0] === 'rev-parse') {
        return { ok: false, stdout: '' }
      }
      if (args[0] === 'log') {
        return { error: 'bad HEAD', ok: false, stdout: '' }
      }
      return { ok: false, stdout: '' }
    })
    await assert.rejects(
      () => scanUnpushedCommits(failLogGit),
      err =>
        err instanceof AttributionScanError && err.message.includes('bad HEAD'),
    )
  })

  it('scanAllHistoryCommits scans all commits when not shallow', async () => {
    const { git } = createScriptedGit(args => {
      if (args[0] === 'rev-parse' && args[1] === '--is-shallow-repository') {
        return { ok: true, stdout: 'false\n' }
      }
      if (args[0] === 'log') {
        return {
          ok: true,
          stdout: `aaaa${FIELD_SEP}chore: all${FIELD_SEP}chore: all${REC_SEP}`,
        }
      }
      return { ok: false, stdout: '' }
    })
    const res = await scanAllHistoryCommits(git)
    assert.equal(res.boundary, undefined)
    assert.equal(res.scanRef, undefined)
    assert.equal(res.scope, 'all reachable history')
    assert.equal(res.records.length, 1)
  })

  it('scanDefaultBranchCommits fails loudly without default branch or scanRef, and succeeds with and without declaration', async () => {
    const { git: noDefaultGit } = createScriptedGit(() => ({
      ok: false,
      stdout: '',
    }))
    await assert.rejects(
      () => scanDefaultBranchCommits(noDefaultGit, undefined),
      err =>
        err instanceof AttributionScanError &&
        err.message.includes('default branch could not be resolved'),
    )

    const { git: noScanRefGit } = createScriptedGit(args => {
      if (args[0] === 'symbolic-ref') {
        return { ok: true, stdout: 'refs/remotes/origin/main\n' }
      }
      if (args[1] === '--is-shallow-repository') {
        return { ok: true, stdout: 'false\n' }
      }
      return { ok: false, stdout: '' }
    })
    await assert.rejects(
      () => scanDefaultBranchCommits(noScanRefGit, undefined),
      err =>
        err instanceof AttributionScanError &&
        err.message.includes(
          'neither refs/remotes/origin/main nor refs/heads/main exists',
        ),
    )

    const { git: okNoDeclGit } = createScriptedGit(args => {
      if (args[1] === '--is-shallow-repository') {
        return { ok: true, stdout: 'false\n' }
      }
      if (args[0] === 'symbolic-ref') {
        return { ok: true, stdout: 'refs/remotes/origin/main\n' }
      }
      if (args[0] === 'rev-parse' && args[3] === 'refs/remotes/origin/main') {
        return { ok: true, stdout: 'abc123\n' }
      }
      if (args[0] === 'describe') {
        return { ok: false, stdout: '' }
      }
      if (args[0] === 'for-each-ref') {
        return { ok: true, stdout: '' }
      }
      if (args[0] === 'log') {
        return {
          ok: true,
          stdout: `abc123${FIELD_SEP}chore: root${FIELD_SEP}chore: root${REC_SEP}`,
        }
      }
      return { ok: false, stdout: '' }
    })
    const noDecl = await scanDefaultBranchCommits(okNoDeclGit, undefined)
    assert.deepEqual(noDecl.boundary, { kind: 'no-tags' })
    assert.equal(noDecl.scanRef, 'origin/main')
    assert.equal(noDecl.scope, 'origin/main (the public default branch)')

    const { git: okDeclGit } = createScriptedGit(args => {
      if (args[1] === '--is-shallow-repository') {
        return { ok: true, stdout: 'false\n' }
      }
      if (args[0] === 'symbolic-ref') {
        return { ok: true, stdout: 'refs/remotes/origin/main\n' }
      }
      if (args[0] === 'rev-parse' && args[3] === 'refs/remotes/origin/main') {
        return { ok: true, stdout: 'abc123\n' }
      }
      if (args[0] === 'rev-parse' && args[3] === 'v1.0.0^{commit}') {
        return { ok: true, stdout: 'deadbeef\n' }
      }
      if (args[0] === 'log') {
        return {
          ok: true,
          stdout: `abc123${FIELD_SEP}chore: root${FIELD_SEP}chore: root${REC_SEP}`,
        }
      }
      return { ok: false, stdout: '' }
    })
    const withDecl = await scanDefaultBranchCommits(okDeclGit, {
      boundaryTag: 'v1.0.0',
    })
    assert.deepEqual(withDecl.boundary, {
      commit: 'deadbeef',
      kind: 'declared-tag',
      tag: 'v1.0.0',
    })
  })

  it('scanHeadCommits resolves HEAD boundary with and without declaration', async () => {
    const { git } = createScriptedGit(args => {
      if (args[1] === '--is-shallow-repository') {
        return { ok: true, stdout: 'false\n' }
      }
      if (args[0] === 'describe') {
        return { ok: false, stdout: '' }
      }
      if (args[0] === 'for-each-ref') {
        return { ok: true, stdout: '' }
      }
      if (args[0] === 'rev-parse' && args[3] === 'v2.0.0^{commit}') {
        return { ok: true, stdout: 'feedface\n' }
      }
      if (args[0] === 'log') {
        return {
          ok: true,
          stdout: `1111${FIELD_SEP}feat: head${FIELD_SEP}feat: head${REC_SEP}`,
        }
      }
      return { ok: false, stdout: '' }
    })

    const noDecl = await scanHeadCommits(git, undefined)
    assert.equal(noDecl.scanRef, 'HEAD')
    assert.equal(noDecl.scope, 'HEAD (checked-out candidate)')
    assert.deepEqual(noDecl.boundary, { kind: 'no-tags' })

    const withDecl = await scanHeadCommits(git, { boundaryTag: 'v2.0.0' })
    assert.deepEqual(withDecl.boundary, {
      commit: 'feedface',
      kind: 'declared-tag',
      tag: 'v2.0.0',
    })
  })
})
