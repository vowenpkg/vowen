import assert from 'node:assert/strict'
import test from 'node:test'

import type { BrowseTask } from '../../../../../.vowen/scripts/browser/browse/task.mts'
import {
  browseHandoffContinued,
  verifyNpmBrowseIdentity,
} from '../../../../../.vowen/scripts/registry/npm/npm-browse-identity.mts'

interface FakeTaskConfig {
  evalResults: Array<Record<string, unknown>>
  handoffResult?: unknown
}

function createFakeTask(config: FakeTaskConfig) {
  const evalCalls: Array<{ expression: string; arg?: unknown }> = []
  const handoffCalls: string[] = []
  let evalIndex = 0
  const task: BrowseTask = {
    tabId: 7,
    async call<T = unknown>(_tool: string, args: Record<string, unknown> = {}) {
      evalCalls.push({
        expression: String(args['expression'] ?? ''),
        arg: args['arg'],
      })
      const result = config.evalResults[evalIndex] ?? {}
      evalIndex += 1
      return result as T
    },
    async close() {},
    async handoff(reason: string) {
      handoffCalls.push(reason)
      return config.handoffResult
    },
    async navigate() {
      return {}
    },
  }
  return { evalCalls, handoffCalls, task }
}

test('browseHandoffContinued checks outcome === continued', () => {
  assert.equal(browseHandoffContinued({ outcome: 'continued' }), true)
  assert.equal(browseHandoffContinued({ outcome: 'cancelled' }), false)
  assert.equal(browseHandoffContinued(null), false)
})

test('verifyNpmBrowseIdentity rejects missing or invalid expected account names', async () => {
  const { evalCalls, task } = createFakeTask({ evalResults: [] })
  for (const invalid of ['', 'bad user', '.hidden', 'a'.repeat(215)]) {
    await assert.rejects(
      () => verifyNpmBrowseIdentity(task, invalid),
      /Expected npm account is missing or invalid/u,
    )
  }
  assert.equal(evalCalls.length, 0)
})

test('verifyNpmBrowseIdentity verifies clear session and retries once when menu is preparing', async () => {
  const { evalCalls, handoffCalls, task } = createFakeTask({
    evalResults: [
      { state: 'clear' },
      { state: 'preparing' },
      { state: 'verified', account: 'alice_1' },
    ],
  })

  await verifyNpmBrowseIdentity(task, 'alice_1')
  assert.equal(handoffCalls.length, 0)
  assert.equal(evalCalls.length, 3)
  assert.deepEqual(evalCalls[1]?.arg, { account: 'alice_1' })
  assert.deepEqual(evalCalls[2]?.arg, { account: 'alice_1' })
})

test('verifyNpmBrowseIdentity handles human verification challenge handoff', async () => {
  const failed = createFakeTask({
    evalResults: [{ state: 'challenge' }],
    handoffResult: { outcome: 'cancelled' },
  })
  await assert.rejects(
    () => verifyNpmBrowseIdentity(failed.task, 'alice'),
    /npm browser verification handoff did not complete/u,
  )
  assert.equal(failed.handoffCalls.length, 1)

  const passed = createFakeTask({
    evalResults: [
      { state: 'challenge' },
      { state: 'verified', account: 'alice' },
    ],
    handoffResult: { outcome: 'continued' },
  })
  await verifyNpmBrowseIdentity(passed.task, 'alice')
  assert.equal(passed.handoffCalls.length, 1)
  assert.equal(passed.evalCalls.length, 2)
})

test('verifyNpmBrowseIdentity fails on non-verified final identity state', async () => {
  const { task } = createFakeTask({
    evalResults: [{ state: 'clear' }, { state: 'mismatch', account: 'bob' }],
  })
  await assert.rejects(
    () => verifyNpmBrowseIdentity(task, 'alice'),
    /npm browser identity verification failed \(mismatch\)/u,
  )
})
