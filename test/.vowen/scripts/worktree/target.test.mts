import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type { WorktreeCommand } from '../../../../.vowen/scripts/worktree/safety.mts'
import { resolveLocalTargetRef } from '../../../../.vowen/scripts/worktree/target.mts'

const SHA40 = '1234567890abcdef1234567890abcdef12345678'
const SHA64 = '1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef'

test('resolveLocalTargetRef resolves explicit refs/heads/ and plain branch names', async () => {
  const calls: string[][] = []
  const run: WorktreeCommand = async (args, cwd) => {
    calls.push([cwd, ...args])
    if (args[0] === 'check-ref-format') {
      return { code: 0, stderr: '', stdout: `${args[2]}\n` }
    }
    if (args[0] === 'rev-parse') {
      const sha = args[3] === 'refs/heads/sha256^{commit}' ? SHA64 : SHA40
      return { code: 0, stderr: '', stdout: `${sha}\n` }
    }
    return { code: 1, stderr: '', stdout: '' }
  }

  const fromRef = await resolveLocalTargetRef('/repo', '  refs/heads/feat  ', {
    run,
  })
  assert.deepEqual(fromRef, {
    branch: 'feat',
    ref: 'refs/heads/feat',
    sha: SHA40,
  })

  const fromSha256 = await resolveLocalTargetRef('/repo', 'sha256', { run })
  assert.deepEqual(fromSha256, {
    branch: 'sha256',
    ref: 'refs/heads/sha256',
    sha: SHA64,
  })
})

test('resolveLocalTargetRef discovers default branch from origin/HEAD or fallbacks', async () => {
  const seenCandidates: string[] = []
  const runUpstream: WorktreeCommand = async args => {
    if (args[0] === 'symbolic-ref') {
      return { code: 0, stderr: '', stdout: 'origin/develop\n' }
    }
    if (args[0] === 'rev-parse' && args[3] === 'refs/heads/develop^{commit}') {
      return { code: 0, stderr: '', stdout: `${SHA40}\n` }
    }
    if (args[0] === 'check-ref-format') {
      return { code: 0, stderr: '', stdout: 'develop\n' }
    }
    return { code: 1, stderr: '', stdout: '' }
  }
  assert.deepEqual(
    await resolveLocalTargetRef('/repo', '   ', { run: runUpstream }),
    {
      branch: 'develop',
      ref: 'refs/heads/develop',
      sha: SHA40,
    },
  )

  const runFallback: WorktreeCommand = async args => {
    if (args[0] === 'symbolic-ref') {
      return { code: 1, stderr: 'missing', stdout: '' }
    }
    if (args[0] === 'rev-parse') {
      seenCandidates.push(args[3] ?? '')
      if (args[3] === 'refs/heads/master^{commit}') {
        return { code: 0, stderr: '', stdout: `${SHA40}\n` }
      }
      return { code: 0, stderr: '', stdout: '   ' }
    }
    if (args[0] === 'check-ref-format') {
      return { code: 0, stderr: '', stdout: 'master\n' }
    }
    return { code: 1, stderr: '', stdout: '' }
  }
  assert.deepEqual(
    await resolveLocalTargetRef('/repo', undefined, { run: runFallback }),
    {
      branch: 'master',
      ref: 'refs/heads/master',
      sha: SHA40,
    },
  )
  assert.deepEqual(seenCandidates, [
    'refs/heads/main^{commit}',
    'refs/heads/master^{commit}',
    'refs/heads/master^{commit}',
  ])
})

test('resolveLocalTargetRef returns undefined for invalid refs, formats, or SHAs', async t => {
  const emptyDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-target-empty-'))
  t.after(() => rmSync(emptyDir, { recursive: true, force: true }))

  // Exercise default createWorktreeCommand path against an empty non-git dir.
  assert.equal(await resolveLocalTargetRef(emptyDir), undefined)

  // Non-branch refs/ prefix is rejected.
  assert.equal(
    await resolveLocalTargetRef('/repo', 'refs/tags/v1', {
      run: async () => ({ code: 0, stderr: '', stdout: '' }),
    }),
    undefined,
  )

  // check-ref-format failure or mismatched normalized output.
  assert.equal(
    await resolveLocalTargetRef('/repo', 'bad-ref', {
      run: async args =>
        args[0] === 'check-ref-format'
          ? { code: 1, stderr: 'bad', stdout: '' }
          : { code: 0, stderr: '', stdout: `${SHA40}\n` },
    }),
    undefined,
  )
  assert.equal(
    await resolveLocalTargetRef('/repo', 'branch', {
      run: async args =>
        args[0] === 'check-ref-format'
          ? { code: 0, stderr: '', stdout: 'other\n' }
          : { code: 0, stderr: '', stdout: `${SHA40}\n` },
    }),
    undefined,
  )

  // rev-parse non-zero exit or non-hex / short SHA.
  assert.equal(
    await resolveLocalTargetRef('/repo', 'branch', {
      run: async args =>
        args[0] === 'check-ref-format'
          ? { code: 0, stderr: '', stdout: 'branch\n' }
          : { code: 1, stderr: 'missing', stdout: '' },
    }),
    undefined,
  )
  assert.equal(
    await resolveLocalTargetRef('/repo', 'branch', {
      run: async args =>
        args[0] === 'check-ref-format'
          ? { code: 0, stderr: '', stdout: 'branch\n' }
          : { code: 0, stderr: '', stdout: 'not-a-sha\n' },
    }),
    undefined,
  )
})
