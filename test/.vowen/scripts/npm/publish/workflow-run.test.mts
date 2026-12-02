import assert from 'node:assert/strict'
import test from 'node:test'

import { watchNpmWorkflowRun } from '../../../../../.vowen/scripts/npm/publish/workflow-run.mts'
import type { runCapture } from '../../../../../.vowen/scripts/registry/shared.mts'

const RUN_ID = 101
const TITLE = 'Vowen publish'
const HEAD_SHA = 'a'.repeat(40)

test('watchNpmWorkflowRun retries transient failures and completes on success', async () => {
  const waits: number[] = []
  let calls = 0

  const result = await watchNpmWorkflowRun({
    cwd: '/tmp/unused',
    runId: RUN_ID,
    title: TITLE,
    capture: (async (_cmd, args) => {
      calls += 1
      assert.deepEqual(args, [
        'run',
        'view',
        String(RUN_ID),
        '--json',
        'databaseId,name,event,status,conclusion,headSha',
      ])
      if (calls === 1) {
        return { code: 1, stdout: '', stderr: 'transient error' }
      }
      if (calls === 2) {
        return {
          code: 0,
          stdout: JSON.stringify({
            databaseId: RUN_ID,
            name: TITLE,
            event: 'workflow_dispatch',
            status: 'in_progress',
            conclusion: null,
            headSha: HEAD_SHA,
          }),
          stderr: '',
        }
      }
      return {
        code: 0,
        stdout: JSON.stringify({
          databaseId: RUN_ID,
          name: TITLE,
          event: 'workflow_dispatch',
          status: 'completed',
          conclusion: 'success',
          headSha: HEAD_SHA,
        }),
        stderr: '',
      }
    }) as typeof runCapture,
    wait: async ms => {
      waits.push(ms)
    },
  })

  assert.deepEqual(waits, [5000, 5000])
  assert.deepEqual(result, { headSha: HEAD_SHA, runId: RUN_ID })
})

test('watchNpmWorkflowRun supports retryCompletedRun hook and rejects identity/conclusion mismatches', async () => {
  let retryCalls = 0
  const waits: number[] = []
  const retriedResult = await watchNpmWorkflowRun({
    cwd: '/tmp/unused',
    runId: RUN_ID,
    title: TITLE,
    retryCompletedRun: async (config, run) => {
      retryCalls += 1
      assert.deepEqual(config, {
        cwd: '/tmp/unused',
        runId: RUN_ID,
        title: TITLE,
      })
      assert.equal(run['databaseId'], RUN_ID)
      return retryCalls === 1
    },
    capture: (async () => ({
      code: 0,
      stdout: JSON.stringify({
        databaseId: RUN_ID,
        name: TITLE,
        event: 'workflow_dispatch',
        status: 'completed',
        conclusion: 'success',
        headSha: HEAD_SHA,
      }),
      stderr: '',
    })) as typeof runCapture,
    wait: async ms => {
      waits.push(ms)
    },
  })

  assert.equal(retryCalls, 2)
  assert.deepEqual(waits, [])
  assert.deepEqual(retriedResult, { headSha: HEAD_SHA, runId: RUN_ID })

  for (const badRun of [
    null,
    { databaseId: 999, name: TITLE, event: 'workflow_dispatch' },
    { databaseId: RUN_ID, name: 'Other', event: 'workflow_dispatch' },
    { databaseId: RUN_ID, name: TITLE, event: 'push' },
  ]) {
    await assert.rejects(
      () =>
        watchNpmWorkflowRun({
          cwd: '/tmp/unused',
          runId: RUN_ID,
          title: TITLE,
          capture: (async () => ({
            code: 0,
            stdout: JSON.stringify(badRun),
            stderr: '',
          })) as typeof runCapture,
          wait: async () => {},
        }),
      /npm workflow run identity does not match its journal\./,
    )
  }

  for (const failedRun of [
    { conclusion: 'failure', headSha: HEAD_SHA },
    { conclusion: 'success', headSha: 123 },
    { conclusion: 'success', headSha: 'not-a-sha' },
  ]) {
    await assert.rejects(
      () =>
        watchNpmWorkflowRun({
          cwd: '/tmp/unused',
          runId: RUN_ID,
          title: TITLE,
          capture: (async () => ({
            code: 0,
            stdout: JSON.stringify({
              databaseId: RUN_ID,
              name: TITLE,
              event: 'workflow_dispatch',
              status: 'completed',
              ...failedRun,
            }),
            stderr: '',
          })) as typeof runCapture,
          wait: async () => {},
        }),
      /npm workflow 101 did not complete successfully\./,
    )
  }
})

test('watchNpmWorkflowRun times out after 720 attempts', async () => {
  let waits = 0
  await assert.rejects(
    () =>
      watchNpmWorkflowRun({
        cwd: '/tmp/unused',
        runId: RUN_ID,
        title: TITLE,
        capture: (async () => ({
          code: 0,
          stdout: JSON.stringify({
            databaseId: RUN_ID,
            name: TITLE,
            event: 'workflow_dispatch',
            status: 'queued',
            conclusion: null,
            headSha: HEAD_SHA,
          }),
          stderr: '',
        })) as typeof runCapture,
        wait: async () => {
          waits += 1
        },
      }),
    /Timed out waiting for npm workflow 101\./,
  )
  assert.equal(waits, 720)
})
