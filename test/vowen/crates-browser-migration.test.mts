import assert from 'node:assert/strict'
import test from 'node:test'

import {
  configureTrustedPublisherInPage,
  cratesPage,
  handoffForCratesSignIn,
} from '../../.vowen/scripts/registry/cargo/browser/browse.mts'
import type { BrowseTask } from '../../.vowen/scripts/browser/browse/task.mts'
import { bootstrapCratesIoBrowserAuth } from '../../.vowen/scripts/registry/cargo/auth.mts'

function fakeTask(call: BrowseTask['call'], handoff = 'completed'): BrowseTask {
  return {
    tabId: 11,
    call,
    close: async () => {},
    navigate: async () => {},
    handoff: async () => ({ outcome: handoff }),
  }
}

test('Crates page inspection returns page context without interactive or secret values', async () => {
  const task = fakeTask(async (_tool, args) => {
    assert.equal(_tool, 'eval')
    assert.equal(typeof args?.['expression'], 'string')
    return {
      origin: 'https://crates.io',
      tokenPage: true,
      challenge: 'token',
    }
  })
  assert.deepEqual(await cratesPage(task), {
    origin: 'https://crates.io',
    tokenPage: true,
    challenge: 'token',
  })
})

test('Crates sign-in delegates verification to the task handoff', async () => {
  let reason = ''
  const task = {
    ...fakeTask(async () => ({})),
    handoff: async (message: string) => {
      reason = message
      return { outcome: 'continued' }
    },
  } as BrowseTask
  assert.equal(await handoffForCratesSignIn(task, 5000), 'continued')
  assert.match(reason, /Never share a one-time code/u)
})

test('Crates auth maps Browse timeout and cancellation outcomes', async () => {
  const timeoutTask = fakeTask(
    async () => ({
      origin: 'https://crates.io',
      tokenPage: false,
      challenge: 'human',
    }),
    'timeout',
  )
  assert.deepEqual(
    await bootstrapCratesIoBrowserAuth(timeoutTask, ['vowen-core'], {
      timeoutMs: 5000,
    }),
    {
      message: 'crates.io token setup timed out. Retry the browser bootstrap.',
      status: 'timeout',
    },
  )
  const cancelledTask = fakeTask(
    async () => ({
      origin: 'https://crates.io',
      tokenPage: false,
      challenge: 'human',
    }),
    'closed',
  )
  assert.deepEqual(
    await bootstrapCratesIoBrowserAuth(cancelledTask, ['vowen-core'], {
      timeoutMs: 5000,
    }),
    {
      message:
        'crates.io token setup was cancelled. Retry the browser bootstrap.',
      status: 'closed',
    },
  )
})

test('trusted publisher config uses exact crate binding and rereads after applying', async () => {
  let payload: Record<string, unknown> | undefined
  let expression = ''
  const task = fakeTask(async (_tool, args) => {
    payload = args?.['arg'] as Record<string, unknown>
    expression = String(args?.['expression'])
    assert.equal(args?.['selector'], 'body')
    return { state: 'configured' }
  })
  const input = {
    crate: 'vowen-core',
    environmentName: 'publish:cargo',
    repositoryName: 'vowen',
    repositoryOwner: 'example-org',
    workflowFilename: 'publish-cargo.yml',
  }
  assert.equal(await configureTrustedPublisherInPage(task, input), true)
  assert.deepEqual(payload, input)
  assert.match(expression, /const before=await list\(\)/u)
  assert.match(expression, /const after=await list\(\)/u)
  assert.match(expression, /async \(_element, input\)/u)
})

test('trusted publisher config rejects unsafe crate and workflow values before page evaluation', async () => {
  let calls = 0
  const task = fakeTask(async () => {
    calls += 1
    return { state: 'configured' }
  })
  assert.equal(
    await configureTrustedPublisherInPage(task, {
      crate: 'crate/../other',
      environmentName: 'publish:cargo',
      repositoryName: 'repo',
      repositoryOwner: 'example-org',
      workflowFilename: '../publish.yml',
    }),
    false,
  )
  assert.equal(calls, 0)
})
