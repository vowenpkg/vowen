import assert from 'node:assert/strict'
import test from 'node:test'

import {
  type BackupGitResult,
  type PreRewriteBackup,
  backupBranchForCommit,
  backupRecoveryHint,
  createPreRewriteBackup,
  hasOriginRemote,
  localBackupFailedMessage,
  localOnlyWarning,
  pushFailedMessage,
  unreadableTipMessage,
} from '../../../../.vowen/scripts/consolidate-commits/backup.mts'

const OK_ISO = '2026-01-15T12:34:56Z'
const EXPECTED_BRANCH = 'backup-20260115-073456'
const TIP_SHA = 'abcdef1234567890fedcba9876543210abcdef12'
const OTHER_SHA = '1111112222223333444455556666777788889999'

function ok(stdout = ''): BackupGitResult {
  return { status: 0, stderr: '', stdout }
}

function fail(status = 1, stderr = '', stdout = ''): BackupGitResult {
  return { status, stderr, stdout }
}

test('backupBranchForCommit derives canonical name and returns undefined on git or date failure', () => {
  const calls: string[][] = []
  const branch = backupBranchForCommit(args => {
    calls.push([...args])
    return ok(OK_ISO)
  }, TIP_SHA)
  assert.equal(branch, EXPECTED_BRANCH)
  assert.deepEqual(calls, [['show', '-s', '--format=%cI', TIP_SHA]])

  assert.equal(
    backupBranchForCommit(() => fail(128, 'bad object'), TIP_SHA),
    undefined,
  )
  assert.equal(
    backupBranchForCommit(() => ok(''), TIP_SHA),
    undefined,
  )
  assert.equal(
    backupBranchForCommit(() => ok('not-an-iso-date'), TIP_SHA),
    undefined,
  )
})

test('hasOriginRemote checks exit status of git remote get-url origin', () => {
  const calls: string[][] = []
  assert.equal(
    hasOriginRemote(args => {
      calls.push([...args])
      return ok('https://example.com/repo.git')
    }),
    true,
  )
  assert.deepEqual(calls, [['remote', 'get-url', 'origin']])

  assert.equal(
    hasOriginRemote(() => fail(2, 'No such remote')),
    false,
  )
})

test('message helpers format actionable diagnostics and recovery hints', () => {
  const unreadable = unreadableTipMessage(TIP_SHA)
  assert.match(unreadable, /could not name a backup branch/)
  assert.match(unreadable, /abcdef123456/)

  const pushErr = pushFailedMessage({
    branch: EXPECTED_BRANCH,
    result: fail(1, 'rejected by hook', 'ignored stdout'),
    tip: TIP_SHA,
  })
  assert.match(pushErr, /exit 1: rejected by hook/)
  assert.match(pushErr, /refs\/heads\/backup-20260115-073456/)

  const pushStdoutOnly = pushFailedMessage({
    branch: EXPECTED_BRANCH,
    result: fail(1, '', 'stdout detail'),
    tip: TIP_SHA,
  })
  assert.match(pushStdoutOnly, /exit 1: stdout detail/)

  const pushNoOutput = pushFailedMessage({
    branch: EXPECTED_BRANCH,
    result: fail(128),
    tip: TIP_SHA,
  })
  assert.match(pushNoOutput, /exit 128: \(no output\)/)

  const localFail = localBackupFailedMessage({
    branch: EXPECTED_BRANCH,
    reason: 'ref locked',
    tip: TIP_SHA,
  })
  assert.match(localFail, /Saw:\s+ref locked/)
  assert.match(localFail, /abcdef123456/)

  const warning = localOnlyWarning(EXPECTED_BRANCH)
  assert.match(warning, /LOCAL ONLY/)
  assert.match(warning, /refs\/heads\/backup-20260115-073456/)

  const originBackup: PreRewriteBackup = {
    branch: EXPECTED_BRANCH,
    destination: 'origin',
    ref: `refs/heads/${EXPECTED_BRANCH}`,
    tip: TIP_SHA,
  }
  assert.equal(
    backupRecoveryHint(originBackup),
    `git fetch origin ${EXPECTED_BRANCH} && git reset --hard FETCH_HEAD`,
  )

  const localBackup: PreRewriteBackup = {
    ...originBackup,
    destination: 'local',
  }
  assert.equal(
    backupRecoveryHint(localBackup),
    `git reset --hard ${EXPECTED_BRANCH}`,
  )
})

test('createPreRewriteBackup aborts when tip commit date is unreadable', () => {
  const outcome = createPreRewriteBackup({
    exec: () => fail(1),
    tip: TIP_SHA,
  })
  assert.equal(outcome.ok, false)
  assert.match(outcome.error, /could not name a backup branch/)
})

test('createPreRewriteBackup pushes to origin when origin exists and aborts on push failure', () => {
  const calls: string[][] = []
  const succeeded = createPreRewriteBackup({
    exec: args => {
      calls.push([...args])
      if (args[0] === 'show') {
        return ok(OK_ISO)
      }
      if (args[0] === 'remote') {
        return ok('git@github.com:org/repo.git')
      }
      if (args[0] === 'push') {
        return ok('')
      }
      return fail(1, 'unexpected')
    },
    tip: TIP_SHA,
  })
  assert.deepEqual(succeeded, {
    backup: {
      branch: EXPECTED_BRANCH,
      destination: 'origin',
      ref: `refs/heads/${EXPECTED_BRANCH}`,
      tip: TIP_SHA,
    },
    ok: true,
    warning: undefined,
  })
  assert.deepEqual(calls, [
    ['show', '-s', '--format=%cI', TIP_SHA],
    ['remote', 'get-url', 'origin'],
    [
      'push',
      '--no-verify',
      'origin',
      `${TIP_SHA}:refs/heads/${EXPECTED_BRANCH}`,
    ],
  ])

  const failed = createPreRewriteBackup({
    exec: args => {
      if (args[0] === 'show') {
        return ok(OK_ISO)
      }
      if (args[0] === 'remote') {
        return ok('git@github.com:org/repo.git')
      }
      return fail(1, 'auth failed')
    },
    tip: TIP_SHA,
  })
  assert.equal(failed.ok, false)
  assert.match(failed.error, /pre-rewrite backup push failed/)
  assert.match(failed.error, /auth failed/)
})

test('createPreRewriteBackup falls back to local branch and guards existing conflicting refs', () => {
  const created = createPreRewriteBackup({
    exec: args => {
      if (args[0] === 'show') {
        return ok(OK_ISO)
      }
      if (args[0] === 'remote') {
        return fail(2)
      }
      if (args[0] === 'rev-parse') {
        return fail(1)
      }
      if (args[0] === 'update-ref') {
        return ok('')
      }
      return fail(1)
    },
    tip: TIP_SHA,
  })
  assert.equal(created.ok, true)
  assert.deepEqual(created.backup, {
    branch: EXPECTED_BRANCH,
    destination: 'local',
    ref: `refs/heads/${EXPECTED_BRANCH}`,
    tip: TIP_SHA,
  })
  assert.ok(created.warning)
  assert.match(created.warning, /LOCAL ONLY/)

  // Idempotent when existing local ref already points to the same tip.
  const idempotent = createPreRewriteBackup({
    exec: args => {
      if (args[0] === 'show') {
        return ok(OK_ISO)
      }
      if (args[0] === 'remote') {
        return fail(2)
      }
      if (args[0] === 'rev-parse') {
        return ok(TIP_SHA)
      }
      if (args[0] === 'update-ref') {
        return ok('')
      }
      return fail(1)
    },
    tip: TIP_SHA,
  })
  assert.equal(idempotent.ok, true)

  // Refuses when existing local ref points to a different commit.
  const conflict = createPreRewriteBackup({
    exec: args => {
      if (args[0] === 'show') {
        return ok(OK_ISO)
      }
      if (args[0] === 'remote') {
        return fail(2)
      }
      if (args[0] === 'rev-parse') {
        return ok(OTHER_SHA)
      }
      return fail(1)
    },
    tip: TIP_SHA,
  })
  assert.equal(conflict.ok, false)
  assert.match(conflict.error, /already exists and points at 111111222222/)

  // Fails with stderr or fallback when update-ref fails.
  const updateFailedWithStderr = createPreRewriteBackup({
    exec: args => {
      if (args[0] === 'show') {
        return ok(OK_ISO)
      }
      if (args[0] === 'remote') {
        return fail(2)
      }
      if (args[0] === 'rev-parse') {
        return fail(1)
      }
      return fail(128, 'cannot lock ref')
    },
    tip: TIP_SHA,
  })
  assert.equal(updateFailedWithStderr.ok, false)
  assert.match(
    updateFailedWithStderr.error,
    /git update-ref exited 128: cannot lock ref/,
  )

  const updateFailedNoOutput = createPreRewriteBackup({
    exec: args => {
      if (args[0] === 'show') {
        return ok(OK_ISO)
      }
      if (args[0] === 'remote') {
        return fail(2)
      }
      if (args[0] === 'rev-parse') {
        return fail(1)
      }
      return fail(1, '')
    },
    tip: TIP_SHA,
  })
  assert.equal(updateFailedNoOutput.ok, false)
  assert.match(
    updateFailedNoOutput.error,
    /git update-ref exited 1: \(no output\)/,
  )
})
