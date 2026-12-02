import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DURABLE_REF_PREFIXES,
  durableBackupBranch,
  isDurableBackupPush,
  isDurableBackupRef,
} from '../../../../../../../template/base/universal/.git-hooks/_shared/push/durable-ref.mts'

test('DURABLE_REF_PREFIXES exposes expected backup namespaces', () => {
  assert.deepEqual(DURABLE_REF_PREFIXES, [
    'refs/heads/wip/',
    'refs/heads/worktree/',
  ])
})

test('isDurableBackupRef requires full prefix and non-empty suffix', () => {
  assert.equal(isDurableBackupRef('refs/heads/wip/session-1'), true)
  assert.equal(isDurableBackupRef('refs/heads/worktree/agent-a'), true)

  assert.equal(isDurableBackupRef('refs/heads/wip/'), false)
  assert.equal(isDurableBackupRef('refs/heads/worktree/'), false)
  assert.equal(isDurableBackupRef('refs/heads/wip'), false)
  assert.equal(isDurableBackupRef('refs/heads/wip-something'), false)
  assert.equal(isDurableBackupRef('wip/session-1'), false)
  assert.equal(isDurableBackupRef('refs/heads/main'), false)
  assert.equal(isDurableBackupRef(''), false)
})

test('isDurableBackupPush requires non-empty list of only durable refs', () => {
  assert.equal(isDurableBackupPush([]), false)
  assert.equal(isDurableBackupPush(['refs/heads/wip/one']), true)
  assert.equal(
    isDurableBackupPush(['refs/heads/wip/one', 'refs/heads/worktree/two']),
    true,
  )
  assert.equal(
    isDurableBackupPush(['refs/heads/wip/one', 'refs/heads/main']),
    false,
  )
  assert.equal(isDurableBackupPush(['refs/heads/main']), false)
})

test('durableBackupBranch normalizes labels under wip/ prefix', () => {
  assert.equal(durableBackupBranch('My Feature / Fix'), 'wip/my-feature-fix')
  assert.equal(durableBackupBranch('---Hello_World.1---'), 'wip/hello_world.1')
  assert.equal(durableBackupBranch('///'), 'wip/session')
  assert.equal(durableBackupBranch(''), 'wip/session')
})
