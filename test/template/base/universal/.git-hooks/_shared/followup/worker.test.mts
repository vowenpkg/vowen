import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  git,
  gitPath,
  changedFiles,
} from '../../../../../../../template/base/universal/.git-hooks/_shared/followup/git.mts'
import {
  currentOutcome,
  queueJob,
  readJob,
  runJob,
  outcomes,
} from '../../../../../../../template/base/universal/.git-hooks/_shared/followup/worker.mts'

for (const mode of ['clean', 'dirty', 'failed', 'unchanged', 'advanced']) {
  test(`background follow-up preserves ${mode} checkout`, async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-followup-'))
    try {
      git(root, ['init', '-b', 'main'])
      git(root, ['config', 'user.name', 'Test'])
      git(root, ['config', 'user.email', 'test@example.invalid'])
      git(root, ['config', 'commit.gpgsign', 'false'])
      writeFileSync(path.join(root, 'source.js'), 'original\n')
      git(root, ['add', '.'])
      git(root, ['commit', '-m', 'source'])
      const job = queueJob(root)!
      assert.ok(job)
      assert.equal(queueJob(root), undefined)
      if (mode === 'dirty') {
        writeFileSync(path.join(root, 'source.js'), 'staged\n')
        git(root, ['add', '.'])
        writeFileSync(path.join(root, 'source.js'), 'unstaged\n')
      }
      const index = git(root, ['write-tree'])
      const execution = runJob(job, async checkout => {
        assert.equal(
          readFileSync(path.join(checkout, 'source.js'), 'utf8'),
          'original\n',
        )
        if (mode === 'failed') {
          throw new Error('Lint failed')
        }
        if (mode !== 'unchanged') {
          writeFileSync(path.join(checkout, 'source.js'), 'formatted\n')
        }
        if (mode === 'advanced') {
          git(root, ['commit', '--allow-empty', '-m', 'next'])
        }
        return []
      })
      if (mode === 'failed') {
        await assert.rejects(execution, /Lint failed/)
      } else {
        await execution
      }
      const result = outcomes(root)[0]!
      assert.equal(
        result.state,
        {
          clean: 'applied',
          dirty: 'ready',
          failed: 'failed',
          unchanged: 'unchanged',
          advanced: 'ready',
        }[mode],
      )
      if (mode === 'clean') {
        assert.deepEqual(changedFiles(root, 'HEAD'), ['source.js'])
        assert.equal(queueJob(root), undefined)
        assert.equal(currentOutcome(root)?.state, 'applied')
      } else {
        assert.equal(git(root, ['write-tree']), index)
        assert.equal(
          currentOutcome(root)?.state,
          mode === 'advanced' ? undefined : result.state,
        )
      }
      assert.deepEqual(readJob(job.directory), job)
      if (mode === 'dirty') {
        assert.equal(
          readFileSync(path.join(root, 'source.js'), 'utf8'),
          'unstaged\n',
        )
      }
    } finally {
      for (const result of outcomes(root)) {
        if (result.worktree) {
          rmSync(path.dirname(result.worktree), {
            recursive: true,
            force: true,
          })
        }
      }
      rmSync(root, { recursive: true, force: true })
    }
  })
}

test('queueJob, outcomes, currentOutcome, and non-Error failures handle edge cases', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-followup-edges-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  git(root, ['init', '-b', 'main'])
  git(root, ['config', 'user.name', 'Test'])
  git(root, ['config', 'user.email', 'test@example.invalid'])
  git(root, ['config', 'commit.gpgsign', 'false'])
  writeFileSync(path.join(root, 'source.js'), 'const a = 1\n')
  git(root, ['add', '.'])
  git(root, ['commit', '-m', 'init'])

  assert.deepEqual(outcomes(root), [])
  assert.equal(currentOutcome(root), undefined)

  const prevWorker = process.env['QUALITY_FOLLOWUP_WORKER']
  t.after(() => {
    if (prevWorker === undefined) {
      delete process.env['QUALITY_FOLLOWUP_WORKER']
    } else {
      process.env['QUALITY_FOLLOWUP_WORKER'] = prevWorker
    }
  })
  process.env['QUALITY_FOLLOWUP_WORKER'] = '1'
  assert.equal(queueJob(root), undefined)
  delete process.env['QUALITY_FOLLOWUP_WORKER']

  const mergeHead = gitPath(root, 'MERGE_HEAD')
  writeFileSync(mergeHead, `${git(root, ['rev-parse', 'HEAD']).trim()}\n`)
  assert.equal(queueJob(root), undefined)
  rmSync(mergeHead)

  git(root, ['checkout', '--detach', 'HEAD'])
  assert.equal(queueJob(root), undefined)
  git(root, ['checkout', 'main'])

  const followupDir = gitPath(root, 'quality-followup')
  mkdirSync(path.join(followupDir, 'incomplete-entry'), { recursive: true })
  assert.deepEqual(outcomes(root), [])

  if (process.getuid?.() !== 0) {
    chmodSync(followupDir, 0o555)
    try {
      assert.throws(() => queueJob(root), /EACCES|EPERM/)
    } finally {
      chmodSync(followupDir, 0o755)
    }
  }

  const job = queueJob(root)!
  assert.ok(job)
  await assert.rejects(
    runJob(job, async () => {
      throw 'string-failure'
    }),
    value => value === 'string-failure',
  )
  const failed = currentOutcome(root)!
  assert.equal(failed.state, 'failed')
  assert.equal(failed.message, 'string-failure')
  if (failed.worktree) {
    rmSync(path.dirname(failed.worktree), { recursive: true, force: true })
  }
})
