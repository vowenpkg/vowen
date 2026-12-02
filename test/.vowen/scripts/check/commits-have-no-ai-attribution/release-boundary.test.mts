import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import {
  collectUnreleasedShas,
  countTagLines,
  countTags,
  countTagsMatchingPattern,
  describeReleaseBoundary,
  isAncestorCommit,
  partitionByUnreleasedShas,
  readReleaseLineDeclaration,
  ReleaseBoundaryError,
  resolveAncestorTagBoundary,
  resolveCommitSha,
  resolveDeclaredTagBoundary,
  resolveReleaseBoundary,
  resolveTaglessBoundary,
} from '../../../../../.vowen/scripts/check/commits-have-no-ai-attribution/release-boundary.mts'

import type { GitRunner } from '../../../../../.vowen/scripts/check/commits-have-no-ai-attribution/commit-history.mts'

function createTmpRepo(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-release-boundary-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

function writeVowenJson(repoRoot: string, data: unknown): void {
  const configDir = path.join(repoRoot, '.config', 'repo')
  mkdirSync(configDir, { recursive: true })
  writeFileSync(
    path.join(configDir, 'vowen.json'),
    JSON.stringify(data),
    'utf8',
  )
}

function stubGit(
  handler: (args: readonly string[]) => {
    ok: boolean
    stdout: string
    error?: string
  },
): { calls: Array<readonly string[]>; git: GitRunner } {
  const calls: Array<readonly string[]> = []
  const git: GitRunner = async args => {
    calls.push(args)
    return handler(args)
  }
  return { calls, git }
}

describe('release-boundary', () => {
  describe('readReleaseLineDeclaration', () => {
    it('returns undefined when vowen.json is absent', t => {
      const repoRoot = createTmpRepo(t)
      assert.equal(readReleaseLineDeclaration(repoRoot), undefined)
    })

    it('returns undefined when release or releaseLine is not a plain object', t => {
      const repoRoot = createTmpRepo(t)
      writeVowenJson(repoRoot, { release: 'invalid' })
      assert.equal(readReleaseLineDeclaration(repoRoot), undefined)

      writeVowenJson(repoRoot, { release: { releaseLine: ['v1.0.0'] } })
      assert.equal(readReleaseLineDeclaration(repoRoot), undefined)

      writeVowenJson(repoRoot, {})
      assert.equal(readReleaseLineDeclaration(repoRoot), undefined)
    })

    it('ignores blank or non-string fields and returns undefined if none remain', t => {
      const repoRoot = createTmpRepo(t)
      writeVowenJson(repoRoot, {
        release: {
          releaseLine: {
            boundaryTag: '   ',
            branch: 42,
            tagPattern: '',
          },
        },
      })
      assert.equal(readReleaseLineDeclaration(repoRoot), undefined)
    })

    it('trims valid fields from release.releaseLine', t => {
      const repoRoot = createTmpRepo(t)
      writeVowenJson(repoRoot, {
        release: {
          releaseLine: {
            boundaryTag: ' v1.2.3 ',
            branch: ' origin/v1.x ',
            tagPattern: ' v1.* ',
          },
        },
      })
      assert.deepEqual(readReleaseLineDeclaration(repoRoot), {
        boundaryTag: 'v1.2.3',
        branch: 'origin/v1.x',
        tagPattern: 'v1.*',
      })
    })
  })

  describe('git primitive helpers', () => {
    it('resolveCommitSha returns trimmed sha or undefined', async () => {
      const okGit = stubGit(() => ({ ok: true, stdout: '  abc1234\n' }))
      assert.equal(await resolveCommitSha(okGit.git, 'v1.0.0'), 'abc1234')
      assert.deepEqual(okGit.calls[0], [
        'rev-parse',
        '--verify',
        '--quiet',
        'v1.0.0^{commit}',
      ])

      const emptyGit = stubGit(() => ({ ok: true, stdout: '   \n' }))
      assert.equal(await resolveCommitSha(emptyGit.git, 'v1.0.0'), undefined)

      const failGit = stubGit(() => ({ ok: false, stdout: 'abc1234' }))
      assert.equal(await resolveCommitSha(failGit.git, 'v1.0.0'), undefined)
    })

    it('countTagLines counts non-blank lines across LF and CRLF', () => {
      assert.equal(countTagLines(''), 0)
      assert.equal(countTagLines('\n  \r\n'), 0)
      assert.equal(countTagLines('v1.0.0\r\n\nv1.1.0\n  v1.2.0  \n'), 3)
    })

    it('countTags returns tag count on success and 0 on failure', async () => {
      const okGit = stubGit(() => ({
        ok: true,
        stdout: 'refs/tags/v1.0.0\nrefs/tags/v1.1.0\n',
      }))
      assert.equal(await countTags(okGit.git), 2)
      assert.deepEqual(okGit.calls[0], [
        'for-each-ref',
        '--format=%(refname)',
        'refs/tags',
      ])

      const failGit = stubGit(() => ({ ok: false, stdout: 'refs/tags/v1.0.0' }))
      assert.equal(await countTags(failGit.git), 0)
    })

    it('countTagsMatchingPattern returns matching count or 0 on failure', async () => {
      const okGit = stubGit(() => ({ ok: true, stdout: 'v1.0.0\n' }))
      assert.equal(await countTagsMatchingPattern(okGit.git, 'v1.*'), 1)
      assert.deepEqual(okGit.calls[0], ['tag', '--list', 'v1.*'])

      const failGit = stubGit(() => ({ ok: false, stdout: 'v1.0.0' }))
      assert.equal(await countTagsMatchingPattern(failGit.git, 'v1.*'), 0)
    })

    it('isAncestorCommit delegates to merge-base --is-ancestor', async () => {
      const { calls, git } = stubGit(args => ({
        ok: args[2] === 'good-sha',
        stdout: '',
      }))
      assert.equal(await isAncestorCommit(git, 'good-sha', 'origin/main'), true)
      assert.equal(await isAncestorCommit(git, 'bad-sha', 'origin/main'), false)
      assert.deepEqual(calls[0], [
        'merge-base',
        '--is-ancestor',
        'good-sha',
        'origin/main',
      ])
    })
  })

  describe('boundary resolvers', () => {
    it('resolveDeclaredTagBoundary returns declared-tag or throws ReleaseBoundaryError', async () => {
      const { git: okGit } = stubGit(() => ({ ok: true, stdout: 'sha123\n' }))
      assert.deepEqual(await resolveDeclaredTagBoundary(okGit, 'v1.0.0'), {
        commit: 'sha123',
        kind: 'declared-tag',
        tag: 'v1.0.0',
      })

      const { git: failGit } = stubGit(() => ({ ok: false, stdout: '' }))
      await assert.rejects(
        () => resolveDeclaredTagBoundary(failGit, 'v9.9.9'),
        err =>
          err instanceof ReleaseBoundaryError && err.message.includes('v9.9.9'),
      )
    })

    it('resolveAncestorTagBoundary returns undefined when describe fails or returns blank', async () => {
      const { git: failGit } = stubGit(() => ({ ok: false, stdout: '' }))
      assert.equal(
        await resolveAncestorTagBoundary(failGit, 'origin/main', undefined),
        undefined,
      )

      const { git: blankGit } = stubGit(() => ({ ok: true, stdout: '  \n' }))
      assert.equal(
        await resolveAncestorTagBoundary(blankGit, 'origin/main', undefined),
        undefined,
      )
    })

    it('resolveAncestorTagBoundary returns undefined when tag commit cannot resolve or is not an ancestor', async () => {
      const { git: noCommitGit } = stubGit(args => {
        if (args[0] === 'describe') {
          return { ok: true, stdout: 'v1.0.0\n' }
        }
        return { ok: false, stdout: '' }
      })
      assert.equal(
        await resolveAncestorTagBoundary(noCommitGit, 'origin/main', undefined),
        undefined,
      )

      const { git: notAncestorGit } = stubGit(args => {
        if (args[0] === 'describe') {
          return { ok: true, stdout: 'v1.0.0\n' }
        }
        if (args[0] === 'rev-parse') {
          return { ok: true, stdout: 'sha1\n' }
        }
        return { ok: false, stdout: '' }
      })
      assert.equal(
        await resolveAncestorTagBoundary(
          notAncestorGit,
          'origin/main',
          undefined,
        ),
        undefined,
      )
    })

    it('resolveAncestorTagBoundary resolves with and without tagPattern', async () => {
      const plain = stubGit(args => {
        if (args[0] === 'describe') {
          return { ok: true, stdout: 'v1.2.0\n' }
        }
        if (args[0] === 'rev-parse') {
          return { ok: true, stdout: 'sha2\n' }
        }
        return { ok: true, stdout: '' }
      })
      const plainBoundary = await resolveAncestorTagBoundary(
        plain.git,
        'origin/main',
        undefined,
      )
      assert.deepEqual(plainBoundary, {
        commit: 'sha2',
        kind: 'ancestor-tag',
        of: 'origin/main',
        tag: 'v1.2.0',
      })
      assert.equal('tagPattern' in plainBoundary!, false)
      assert.deepEqual(plain.calls[0], [
        'describe',
        '--tags',
        '--abbrev=0',
        'origin/main',
      ])

      const patterned = stubGit(args => {
        if (args[0] === 'describe') {
          return { ok: true, stdout: 'v1.2.0\n' }
        }
        if (args[0] === 'rev-parse') {
          return { ok: true, stdout: 'sha2\n' }
        }
        return { ok: true, stdout: '' }
      })
      const patternedBoundary = await resolveAncestorTagBoundary(
        patterned.git,
        'origin/v1',
        'v1.*',
      )
      assert.deepEqual(patternedBoundary, {
        commit: 'sha2',
        kind: 'ancestor-tag',
        of: 'origin/v1',
        tag: 'v1.2.0',
        tagPattern: 'v1.*',
      })
      assert.deepEqual(patterned.calls[0], [
        'describe',
        '--tags',
        '--abbrev=0',
        '--match',
        'v1.*',
        'origin/v1',
      ])
    })

    it('resolveTaglessBoundary handles pattern, no-tags, and non-ancestor tags', async () => {
      const { git: patternGit } = stubGit(() => ({
        ok: true,
        stdout: 'v1.0.0\nv1.1.0\n',
      }))
      assert.deepEqual(
        await resolveTaglessBoundary(patternGit, 'origin/main', 'v1.*'),
        {
          kind: 'no-ancestor-tag',
          ref: 'origin/main',
          tagCount: 2,
          tagPattern: 'v1.*',
        },
      )

      const { git: emptyGit } = stubGit(() => ({ ok: true, stdout: '' }))
      assert.deepEqual(
        await resolveTaglessBoundary(emptyGit, 'origin/main', undefined),
        { kind: 'no-tags' },
      )

      const { git: hasTagsGit } = stubGit(() => ({
        ok: true,
        stdout: 'refs/tags/v0.1.0\n',
      }))
      assert.deepEqual(
        await resolveTaglessBoundary(hasTagsGit, 'origin/main', undefined),
        {
          kind: 'no-ancestor-tag',
          ref: 'origin/main',
          tagCount: 1,
        },
      )
    })

    it('resolveReleaseBoundary follows declaration precedence and validates declared branch', async () => {
      const { git: declaredTagGit } = stubGit(() => ({
        ok: true,
        stdout: 'declared-sha\n',
      }))
      assert.deepEqual(
        await resolveReleaseBoundary(declaredTagGit, 'origin/main', {
          declaration: {
            boundaryTag: 'v1.0.0',
            branch: 'origin/v1',
            tagPattern: 'v*',
          },
        }),
        {
          commit: 'declared-sha',
          kind: 'declared-tag',
          tag: 'v1.0.0',
        },
      )

      const { git: badBranchGit } = stubGit(() => ({ ok: false, stdout: '' }))
      await assert.rejects(
        () =>
          resolveReleaseBoundary(badBranchGit, 'origin/main', {
            declaration: { branch: 'origin/missing' },
          }),
        err =>
          err instanceof ReleaseBoundaryError &&
          err.message.includes('origin/missing'),
      )

      const branchRes = stubGit(args => {
        if (args[0] === 'rev-parse') {
          return { ok: true, stdout: 'branch-sha\n' }
        }
        if (args[0] === 'describe') {
          return { ok: false, stdout: '' }
        }
        if (args[0] === 'tag') {
          return { ok: true, stdout: 'v1.0.0\n' }
        }
        return { ok: true, stdout: '' }
      })
      assert.deepEqual(
        await resolveReleaseBoundary(branchRes.git, 'origin/main', {
          declaration: { branch: 'origin/v1', tagPattern: 'v1.*' },
        }),
        {
          kind: 'no-ancestor-tag',
          ref: 'origin/v1',
          tagCount: 1,
          tagPattern: 'v1.*',
        },
      )

      const defaultRes = stubGit(args => {
        if (args[0] === 'describe') {
          return { ok: true, stdout: 'v2.0.0\n' }
        }
        if (args[0] === 'rev-parse') {
          return { ok: true, stdout: 'sha200\n' }
        }
        return { ok: true, stdout: '' }
      })
      assert.deepEqual(
        await resolveReleaseBoundary(defaultRes.git, 'origin/main'),
        {
          commit: 'sha200',
          kind: 'ancestor-tag',
          of: 'origin/main',
          tag: 'v2.0.0',
        },
      )
    })
  })

  describe('collectUnreleasedShas and partitionByUnreleasedShas', () => {
    it('collects trimmed SHAs and throws ReleaseBoundaryError when rev-list fails', async () => {
      const okRes = stubGit(() => ({
        ok: true,
        stdout: '  aaa111  \r\n\nbbb222\n',
      }))
      const shas = await collectUnreleasedShas(
        okRes.git,
        'origin/main',
        'base123',
      )
      assert.deepEqual([...shas], ['aaa111', 'bbb222'])
      assert.deepEqual(okRes.calls[0], ['rev-list', 'origin/main', '^base123'])

      const failRes = stubGit(() => ({ ok: false, stdout: '' }))
      await assert.rejects(
        () => collectUnreleasedShas(failRes.git, 'origin/main', 'base123'),
        err =>
          err instanceof ReleaseBoundaryError &&
          err.message.includes('origin/main ^base123'),
      )
    })

    it('partitions findings into reported and frozen', () => {
      const f1 = { id: 1, sha: 'aaa' }
      const f2 = { id: 2, sha: 'bbb' }
      const f3 = { id: 3, sha: 'ccc' }
      const result = partitionByUnreleasedShas(
        [f1, f2, f3],
        new Set(['aaa', 'ccc']),
      )
      assert.deepEqual(result.reported, [f1, f3])
      assert.deepEqual(result.frozen, [f2])
    })
  })

  describe('describeReleaseBoundary', () => {
    it('describes every ReleaseBoundary variant', () => {
      assert.equal(
        describeReleaseBoundary({
          commit: '123',
          kind: 'declared-tag',
          tag: 'v1.0.0',
        }),
        'v1.0.0 (declared in release.releaseLine.boundaryTag)',
      )
      assert.equal(
        describeReleaseBoundary({
          commit: '123',
          kind: 'ancestor-tag',
          of: 'origin/main',
          tag: 'v1.1.0',
        }),
        'v1.1.0 (newest tag reachable from origin/main)',
      )
      assert.equal(
        describeReleaseBoundary({
          commit: '123',
          kind: 'ancestor-tag',
          of: 'origin/v1',
          tag: 'v1.1.0',
          tagPattern: 'v1.*',
        }),
        'v1.1.0 (newest tag matching `v1.*` reachable from origin/v1)',
      )
      assert.equal(
        describeReleaseBoundary({ kind: 'no-tags' }),
        'none — the repository carries no tags, so nothing is released yet',
      )
      assert.equal(
        describeReleaseBoundary({
          kind: 'no-ancestor-tag',
          ref: 'origin/main',
          tagCount: 4,
        }),
        "none — 4 tag(s) exist but none is in origin/main's history",
      )
      assert.equal(
        describeReleaseBoundary({
          kind: 'no-ancestor-tag',
          ref: 'origin/v1',
          tagCount: 2,
          tagPattern: 'v1.*',
        }),
        "none — 2 tag(s) match the declared release.releaseLine.tagPattern `v1.*` but none is in origin/v1's history",
      )
    })
  })
})
