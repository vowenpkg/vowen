import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import {
  acquireHistoryReleaseLock,
  HISTORY_RELEASE_LOCK_REF,
  HistoryReleaseLockRecoveryError,
  releaseHistoryReleaseLock,
  validateHistoryReleaseLock,
  type HistoryReleaseLockCapability,
  type HistoryReleaseLockGitConfig,
  type HistoryReleaseLockGitResult,
  type HistoryReleaseLockGitRunner,
} from '../../../../../.vowen/scripts/git/history/release-lock.mts'

const TREE_SHA = '1111111111111111111111111111111111111111'
const COMMIT_SHA = '2222222222222222222222222222222222222222'
const OTHER_SHA = '3333333333333333333333333333333333333333'
const SHA256 =
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'

function makeRunner(
  handler: (
    args: readonly string[],
    config: HistoryReleaseLockGitConfig,
  ) => HistoryReleaseLockGitResult | Promise<HistoryReleaseLockGitResult>,
): {
  calls: Array<{
    args: readonly string[]
    config: HistoryReleaseLockGitConfig
  }>
  runner: HistoryReleaseLockGitRunner
} {
  const calls: Array<{
    args: readonly string[]
    config: HistoryReleaseLockGitConfig
  }> = []
  return {
    calls,
    runner: async (args, config) => {
      calls.push({ args, config })
      return handler(args, config)
    },
  }
}

describe('history release-lock', () => {
  it('rejects invalid repository slugs on acquire', async () => {
    const { runner } = makeRunner(() => ({ code: 0, stdout: '', stderr: '' }))
    for (const repository of [
      'noslash',
      'a/b/c',
      './repo',
      '../repo',
      'owner/.',
      'owner/..',
      'bad owner/repo',
    ]) {
      await assert.rejects(
        () =>
          acquireHistoryReleaseLock(
            { repoRoot: '/tmp/repo', repository },
            { runner },
          ),
        /History release lock repository must be an owner\/name slug\./,
      )
    }
  })

  it('throws when hash-object fails or returns an invalid tree OID', async () => {
    const failRunner = makeRunner(() => ({
      code: 128,
      stdout: '',
      stderr: 'fatal',
    }))
    await assert.rejects(
      () =>
        acquireHistoryReleaseLock(
          { repoRoot: '/tmp/repo', repository: 'Org/Repo' },
          { runner: failRunner.runner },
        ),
      /History release lock Git command failed: git hash-object -w -t tree .* returned 128\./,
    )

    const badTreeRunner = makeRunner(() => ({
      code: 0,
      stdout: 'not-a-sha\n',
      stderr: '',
    }))
    await assert.rejects(
      () =>
        acquireHistoryReleaseLock(
          { repoRoot: '/tmp/repo', repository: 'Org/Repo' },
          { runner: badTreeRunner.runner },
        ),
      /History release lock could not resolve a valid tree\./,
    )
  })

  it('throws when commit-tree returns an invalid OID', async () => {
    const { runner } = makeRunner(args => {
      if (args[0] === 'hash-object') {
        return { code: 0, stdout: `${TREE_SHA}\n`, stderr: '' }
      }
      return { code: 0, stdout: 'bad-commit\n', stderr: '' }
    })

    await assert.rejects(
      () =>
        acquireHistoryReleaseLock(
          { repoRoot: '/tmp/repo', repository: 'Org/Repo' },
          { runner },
        ),
      /History release lock owner commit is invalid\./,
    )
  })

  it('acquires a lock and returns a normalized capability with Buffer and SHA-256 support', async () => {
    const { calls, runner } = makeRunner(args => {
      if (args[0] === 'hash-object') {
        return { code: 0, stdout: Buffer.from(`${SHA256}\n`), stderr: '' }
      }
      if (args[0] === 'commit-tree') {
        return { code: 0, stdout: Buffer.from(`${SHA256}\n`), stderr: '' }
      }
      if (args[0] === 'config') {
        return { code: 0, stdout: '', stderr: '' }
      }
      if (args[0] === 'push') {
        return { code: 0, stdout: 'ok', stderr: '' }
      }
      if (args[0] === 'ls-remote') {
        return {
          code: 0,
          stdout: `${SHA256}\t${HISTORY_RELEASE_LOCK_REF}\n`,
          stderr: '',
        }
      }
      throw new Error(`Unexpected git args: ${args.join(' ')}`)
    })

    const capability = await acquireHistoryReleaseLock(
      { repoRoot: '/tmp/repo', repository: 'MyOrg/MyRepo' },
      { runner },
    )

    assert.deepEqual(capability, {
      repository: 'myorg/myrepo',
      remote: 'https://github.com/myorg/myrepo.git',
      ref: HISTORY_RELEASE_LOCK_REF,
      sha: SHA256,
    })

    const commitCall = calls.find(call => call.args[0] === 'commit-tree')
    assert.ok(commitCall)
    assert.equal(commitCall.config.cwd, '/tmp/repo')
    assert.equal(
      commitCall.config.env?.['GIT_AUTHOR_NAME'],
      'Vowen release lock',
    )
    assert.equal(
      commitCall.config.env?.['GIT_COMMITTER_EMAIL'],
      'vowen-release-lock@localhost',
    )
    assert.match(
      commitCall.args[4] ?? '',
      /^vowen history release lock myorg\/myrepo /,
    )
  })

  it('cleans up and rethrows original cause when push fails or lock owner does not match', async () => {
    for (const lsRemoteStdout of [
      '',
      'malformed-line',
      `invalid-sha\t${HISTORY_RELEASE_LOCK_REF}`,
      `${COMMIT_SHA}\trefs/heads/other`,
      `${OTHER_SHA}\t${HISTORY_RELEASE_LOCK_REF}`,
    ]) {
      const { calls, runner } = makeRunner(args => {
        if (args[0] === 'hash-object') {
          return { code: 0, stdout: TREE_SHA, stderr: '' }
        }
        if (args[0] === 'commit-tree') {
          return { code: 0, stdout: COMMIT_SHA, stderr: '' }
        }
        if (args[0] === 'config') {
          return { code: 0, stdout: '', stderr: '' }
        }
        if (args[0] === 'push') {
          return { code: 0, stdout: '', stderr: '' }
        }
        if (args[0] === 'ls-remote') {
          return { code: 0, stdout: lsRemoteStdout, stderr: '' }
        }
        throw new Error(`Unexpected args: ${args.join(' ')}`)
      })

      await assert.rejects(
        () =>
          acquireHistoryReleaseLock(
            { repoRoot: '/tmp/repo', repository: 'org/repo' },
            { runner },
          ),
        /History release lock is held by another owner\./,
      )

      const deleteCall = calls.find(
        call =>
          call.args[0] === 'push' &&
          call.args.includes(`:${HISTORY_RELEASE_LOCK_REF}`),
      )
      assert.ok(deleteCall)
    }

    const pushFailRunner = makeRunner(args => {
      if (args[0] === 'hash-object') {
        return { code: 0, stdout: TREE_SHA, stderr: '' }
      }
      if (args[0] === 'commit-tree') {
        return { code: 0, stdout: COMMIT_SHA, stderr: '' }
      }
      if (args[0] === 'config') {
        return { code: 0, stdout: '', stderr: '' }
      }
      if (
        args[0] === 'push' &&
        args.includes(`${COMMIT_SHA}:${HISTORY_RELEASE_LOCK_REF}`)
      ) {
        return { code: 1, stdout: '', stderr: 'rejected' }
      }
      return { code: 0, stdout: '', stderr: '' }
    })

    await assert.rejects(
      () =>
        acquireHistoryReleaseLock(
          { repoRoot: '/tmp/repo', repository: 'org/repo' },
          { runner: pushFailRunner.runner },
        ),
      /History release lock Git command failed: git push/,
    )
  })

  it('throws HistoryReleaseLockRecoveryError when cleanup deletion also fails', async () => {
    const { runner } = makeRunner(args => {
      if (args[0] === 'hash-object') {
        return { code: 0, stdout: TREE_SHA, stderr: '' }
      }
      if (args[0] === 'commit-tree') {
        return { code: 0, stdout: COMMIT_SHA, stderr: '' }
      }
      if (args[0] === 'config') {
        return { code: 0, stdout: '', stderr: '' }
      }
      if (args[0] === 'push') {
        return { code: 1, stdout: '', stderr: 'push failed' }
      }
      throw new Error(`Unexpected args: ${args.join(' ')}`)
    })

    await assert.rejects(
      () =>
        acquireHistoryReleaseLock(
          { repoRoot: '/tmp/repo', repository: 'Org/Repo' },
          { runner },
        ),
      err => {
        assert.ok(err instanceof HistoryReleaseLockRecoveryError)
        assert.equal(err.name, 'HistoryReleaseLockRecoveryError')
        assert.deepEqual(err.capability, {
          repository: 'org/repo',
          remote: 'https://github.com/org/repo.git',
          ref: HISTORY_RELEASE_LOCK_REF,
          sha: COMMIT_SHA,
        })
        assert.ok(err.cause instanceof AggregateError)
        assert.equal(err.cause.errors.length, 2)
        return true
      },
    )
  })

  it('validates capability fields and remote ownership before validating or releasing', async () => {
    const validCapability: HistoryReleaseLockCapability = {
      repository: 'org/repo',
      remote: 'https://github.com/org/repo.git',
      ref: HISTORY_RELEASE_LOCK_REF,
      sha: COMMIT_SHA,
    }
    const config = { repoRoot: '/tmp/repo', repository: 'Org/Repo' }

    const { runner: okRunner } = makeRunner(args => {
      if (args[0] === 'config') {
        return { code: 0, stdout: '', stderr: '' }
      }
      if (args[0] === 'ls-remote') {
        return {
          code: 0,
          stdout: `${COMMIT_SHA}\t${HISTORY_RELEASE_LOCK_REF}`,
          stderr: '',
        }
      }
      return { code: 0, stdout: '', stderr: '' }
    })

    for (const [badCapability, badConfig] of [
      [validCapability, { repoRoot: '/tmp/repo', repository: 'invalid' }],
      [{ ...validCapability, repository: 'other/repo' }, config],
      [
        { ...validCapability, remote: 'https://github.com/other/repo.git' },
        config,
      ],
      [
        {
          ...validCapability,
          ref: 'refs/heads/other' as typeof HISTORY_RELEASE_LOCK_REF,
        },
        config,
      ],
      [{ ...validCapability, sha: 'short' }, config],
    ] as const) {
      await assert.rejects(
        () =>
          validateHistoryReleaseLock(badCapability, badConfig, {
            runner: okRunner,
          }),
        /History release lock capability is invalid\./,
      )
    }

    const { runner: stolenRunner } = makeRunner(args => {
      if (args[0] === 'config') {
        return { code: 0, stdout: '', stderr: '' }
      }
      return {
        code: 0,
        stdout: `${OTHER_SHA}\t${HISTORY_RELEASE_LOCK_REF}`,
        stderr: '',
      }
    })

    await assert.rejects(
      () =>
        validateHistoryReleaseLock(validCapability, config, {
          runner: stolenRunner,
        }),
      /History release lock ownership changed\./,
    )

    await validateHistoryReleaseLock(validCapability, config, {
      runner: okRunner,
    })

    const { calls: releaseCalls, runner: releaseRunner } = makeRunner(args => {
      if (args[0] === 'config') {
        return { code: 0, stdout: '', stderr: '' }
      }
      if (args[0] === 'ls-remote') {
        return {
          code: 0,
          stdout: `${COMMIT_SHA}\t${HISTORY_RELEASE_LOCK_REF}`,
          stderr: '',
        }
      }
      return { code: 0, stdout: '', stderr: '' }
    })

    await releaseHistoryReleaseLock(validCapability, config, {
      runner: releaseRunner,
    })

    const deleteCall = releaseCalls.find(call => call.args[0] === 'push')
    assert.deepEqual(deleteCall?.args, [
      'push',
      '--porcelain',
      `--force-with-lease=${HISTORY_RELEASE_LOCK_REF}:${COMMIT_SHA}`,
      'https://github.com/org/repo.git',
      `:${HISTORY_RELEASE_LOCK_REF}`,
    ])
  })

  it('uses the default git runner when options are omitted', async t => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'release-lock-git-'))
    const prevPath = process.env['PATH']
    t.after(() => {
      if (prevPath === undefined) {
        delete process.env['PATH']
      } else {
        process.env['PATH'] = prevPath
      }
      rmSync(tmpDir, { recursive: true, force: true })
    })

    const fakeGit = path.join(tmpDir, 'git')
    writeFileSync(
      fakeGit,
      [
        '#!/bin/sh',
        'if [ "$1" = "config" ]; then',
        '  exit 0',
        'fi',
        'if [ "$1" = "ls-remote" ]; then',
        `  printf '%s\\t%s\\n' '${COMMIT_SHA}' '${HISTORY_RELEASE_LOCK_REF}'`,
        '  exit 0',
        'fi',
        'exit 0',
        '',
      ].join('\n'),
    )
    chmodSync(fakeGit, 0o755)
    process.env['PATH'] = `${tmpDir}${path.delimiter}${prevPath ?? ''}`

    const capability: HistoryReleaseLockCapability = {
      repository: 'org/repo',
      remote: 'https://github.com/org/repo.git',
      ref: HISTORY_RELEASE_LOCK_REF,
      sha: COMMIT_SHA,
    }
    const config = { repoRoot: tmpDir, repository: 'org/repo' }

    await validateHistoryReleaseLock(capability, config)
    await releaseHistoryReleaseLock(capability, config)
  })
})
