import assert from 'node:assert/strict'
import test from 'node:test'

import type { AdminPushTransactionPorts } from '../../../../../../.vowen/scripts/github/admin/push/transaction/run.mts'
import { measureAdminPushPorts } from '../../../../../../.vowen/scripts/github/admin/push/timings.mts'

const DESTINATION = {
  host: 'github.com',
  owner: 'example-org',
  pushUrl: 'https://github.com/example-org/example-repo.git',
  repo: 'example-repo',
}

const SAMPLE_REPO = {
  admin: true,
  branch: 'main',
  host: 'github.com',
  owner: 'example-org',
  properties: {},
  repo: 'example-repo',
  visibility: 'private' as const,
}

function createStubPorts(): {
  calls: string[]
  ports: AdminPushTransactionPorts
} {
  const calls: string[] = []
  const ports: AdminPushTransactionPorts = {
    acquireLock() {
      calls.push('acquireLock')
      return {
        release() {
          calls.push('releaseLock')
        },
      }
    },
    deleteRecovery(key) {
      calls.push(`deleteRecovery:${key}`)
    },
    newOperationId() {
      calls.push('newOperationId')
      return 'op-1'
    },
    patchProperties(properties) {
      calls.push(`patchProperties:${JSON.stringify(properties)}`)
    },
    push(config) {
      calls.push(`push:${config.branch}:${config.sourceSha}`)
      return { code: 0, stderr: '', stdout: 'ok' }
    },
    readHead() {
      calls.push('readHead')
      return 'a'.repeat(40)
    },
    readBranch() {
      calls.push('readBranch')
      return 'main'
    },
    async prepareRepository() {
      calls.push('prepareRepository')
      return SAMPLE_REPO
    },
    readRemoteSha(destination, branch) {
      calls.push(`readRemoteSha:${destination.repo}:${branch}`)
      return 'b'.repeat(40)
    },
    async readPreparationRemoteSha(destination, branch) {
      calls.push(`readPreparationRemoteSha:${destination.repo}:${branch}`)
      return 'c'.repeat(40)
    },
    readRepository() {
      calls.push('readRepository')
      return SAMPLE_REPO
    },
    async verifyPullRequestProtection(repository) {
      calls.push(`verifyPullRequestProtection:${repository.branch}`)
    },
    readRecovery(key) {
      calls.push(`readRecovery:${key}`)
      return undefined
    },
    saveRecovery(record) {
      calls.push(`saveRecovery:${record.operationId}`)
    },
    resolveMergeDelivery() {
      calls.push('resolveMergeDelivery')
      return { outcome: 'not-delivered' }
    },
    persistMergeFollowup(_record, mergeSha) {
      calls.push(`persistMergeFollowup:${mergeSha}`)
    },
    verifyPushHead(sourceSha) {
      calls.push(`verifyPushHead:${sourceSha}`)
    },
  }
  return { calls, ports }
}

test('measureAdminPushPorts records durations for all wrapped ports and preserves pass-through ports', async () => {
  const { calls, ports } = createStubPorts()
  const timings: Record<string, number> = {}
  const measured = measureAdminPushPorts(ports, timings)

  assert.equal(await measured.prepareRepository(), SAMPLE_REPO)
  assert.equal(measured.readRepository(), SAMPLE_REPO)
  await measured.verifyPullRequestProtection(SAMPLE_REPO)
  assert.equal(
    await measured.readPreparationRemoteSha(DESTINATION, 'main'),
    'c'.repeat(40),
  )
  assert.equal(measured.readRemoteSha(DESTINATION, 'main'), 'b'.repeat(40))
  measured.verifyPushHead('a'.repeat(40))
  measured.patchProperties({ flag: 'true' })
  assert.deepEqual(
    measured.push({
      branch: 'main',
      destination: DESTINATION,
      expectedRemoteSha: 'b'.repeat(40),
      forceWithLease: true,
      repoRoot: '/tmp/repo',
      sourceSha: 'a'.repeat(40),
    }),
    { code: 0, stderr: '', stdout: 'ok' },
  )

  const lock = measured.acquireLock()
  lock.release()
  assert.equal(measured.newOperationId(), 'op-1')
  assert.equal(measured.readHead(), 'a'.repeat(40))
  assert.equal(measured.readBranch(), 'main')
  assert.equal(measured.readRecovery('k1'), undefined)
  measured.deleteRecovery('k1')

  const expectedTimingKeys = [
    'repository+ruleset-list',
    'repository',
    'ruleset',
    'remote',
    'recovery-remote',
    'snapshot',
    'properties',
    'transfer',
  ]
  assert.deepEqual(Object.keys(timings), expectedTimingKeys)
  for (const key of expectedTimingKeys) {
    assert.equal(typeof timings[key], 'number')
    assert.ok(timings[key]! >= 0)
  }
  assert.ok(calls.includes('acquireLock'))
  assert.ok(calls.includes('releaseLock'))
  assert.ok(calls.includes('deleteRecovery:k1'))
})

test('measureAdminPushPorts accumulates repeated timings and records duration when operations throw or reject', async () => {
  const { ports } = createStubPorts()
  let throwOnSync = false
  let rejectOnAsync = false
  const flakyPorts: AdminPushTransactionPorts = {
    ...ports,
    readRepository() {
      if (throwOnSync) {
        throw new Error('sync boom')
      }
      return SAMPLE_REPO
    },
    async verifyPullRequestProtection() {
      if (rejectOnAsync) {
        throw new Error('async boom')
      }
    },
  }

  const timings: Record<string, number> = {}
  const measured = measureAdminPushPorts(flakyPorts, timings)

  measured.readRepository()
  const afterFirstSync = timings['repository']!
  throwOnSync = true
  assert.throws(() => measured.readRepository(), /sync boom/)
  assert.ok(timings['repository']! >= afterFirstSync)

  await measured.verifyPullRequestProtection(SAMPLE_REPO)
  const afterFirstAsync = timings['ruleset']!
  rejectOnAsync = true
  await assert.rejects(
    () => measured.verifyPullRequestProtection(SAMPLE_REPO),
    /async boom/,
  )
  assert.ok(timings['ruleset']! >= afterFirstAsync)
})
