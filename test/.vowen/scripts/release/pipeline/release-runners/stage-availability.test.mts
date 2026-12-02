import assert from 'node:assert/strict'
import test from 'node:test'

import { checkStageAvailability } from '../../../../../../.vowen/scripts/release/pipeline/release-runners/stage-availability.mts'

test('checkStageAvailability skips checks in dry-run mode', async () => {
  const outcome = await checkStageAvailability({
    cwd: '/tmp/repo',
    dryRun: true,
    targets: [{ name: '@vowen/pkg', version: '1.0.0' }],
  })
  assert.deepEqual(outcome, {
    detail: '[dry-run] skipped registry stage availability check',
    status: 'passed',
  })
})

test('checkStageAvailability handles empty targets without invoking registry or stage listing', async () => {
  const outcome = await checkStageAvailability({
    cwd: '/tmp/repo',
    dryRun: false,
    targets: [],
  })
  assert.deepEqual(outcome, {
    detail: 'Published versions need no staged availability check',
    status: 'passed',
  })
})

test('checkStageAvailability blocks when checking published versions fails', async () => {
  const outcome = await checkStageAvailability({
    cwd: '/tmp/repo',
    deps: {
      registryLive: async () => {
        throw new Error('registry unreachable')
      },
    },
    dryRun: false,
    targets: [{ name: '@vowen/pkg', version: '1.0.0' }],
  })
  assert.equal(outcome.status, 'blocked')
  assert.match(outcome.detail, /Cannot inspect published versions\./)
  assert.match(outcome.detail, /registry unreachable/)
})

test('checkStageAvailability passes immediately when all targets are already published', async () => {
  let listCalled = false
  const checked: Array<[string, string]> = []
  const outcome = await checkStageAvailability({
    cwd: '/tmp/repo',
    deps: {
      listStaged: async () => {
        listCalled = true
        return []
      },
      registryLive: async (name, version) => {
        checked.push([name, version])
        return true
      },
    },
    dryRun: false,
    targets: [
      { name: '@vowen/a', version: '1.0.0' },
      { name: '@vowen/b', version: '1.0.0' },
    ],
  })
  assert.equal(listCalled, false)
  assert.deepEqual(checked, [
    ['@vowen/a', '1.0.0'],
    ['@vowen/b', '1.0.0'],
  ])
  assert.deepEqual(outcome, {
    detail: 'Published versions need no staged availability check',
    status: 'passed',
  })
})

test('checkStageAvailability blocks when listing staged packages fails', async () => {
  const outcome = await checkStageAvailability({
    cwd: '/tmp/repo',
    deps: {
      listStaged: async () => {
        throw new Error('auth required')
      },
      registryLive: async () => false,
    },
    dryRun: false,
    targets: [{ name: '@vowen/pkg', version: '1.0.0' }],
  })
  assert.equal(outcome.status, 'blocked')
  assert.match(outcome.detail, /Cannot inspect staged uploads\./)
  assert.match(outcome.detail, /auth required/)
})

test('checkStageAvailability blocks on matching staged entries and passes when none match', async () => {
  const blocked = await checkStageAvailability({
    cwd: '/tmp/repo',
    deps: {
      listStaged: async () => [
        { id: 's1', name: '@vowen/a', version: '1.0.0' },
        { id: 's2', name: '@vowen/a', version: '0.9.0' },
        { id: 's3', name: '@vowen/b', version: '1.0.0' },
        { id: 's4', name: '@vowen/c', version: '1.0.0' },
      ],
      registryLive: async name => name === '@vowen/b',
    },
    dryRun: false,
    targets: [
      { name: '@vowen/a', version: '1.0.0' },
      { name: '@vowen/b', version: '1.0.0' },
      { name: '@vowen/c', version: '1.0.0' },
    ],
  })
  assert.equal(blocked.status, 'blocked')
  assert.match(
    blocked.detail,
    /Matching npm stage already exists: @vowen\/a@1\.0\.0, @vowen\/c@1\.0\.0\./,
  )

  const passed = await checkStageAvailability({
    cwd: '/tmp/repo',
    deps: {
      listStaged: async () => [
        { id: 's1', name: '@vowen/a', version: '0.9.0' },
        { id: 's2', name: '@vowen/other', version: '1.0.0' },
      ],
      registryLive: async () => false,
    },
    dryRun: false,
    targets: [{ name: '@vowen/a', version: '1.0.0' }],
  })
  assert.deepEqual(passed, {
    detail: 'No matching npm stages exist',
    status: 'passed',
  })
})
