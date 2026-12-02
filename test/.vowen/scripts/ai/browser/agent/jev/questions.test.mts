import assert from 'node:assert/strict'
import test from 'node:test'

import { browserJevActionSpace } from '../../../../../../../.vowen/scripts/ai/browser/agent/jev/action-space.mts'
import {
  browserJevJudgmentRequest,
  browserJevOperationLabel,
  browserJevTargetLabel,
} from '../../../../../../../.vowen/scripts/ai/browser/agent/jev/questions.mts'
import type {
  BrowserJevNode,
  BrowserJevObservation,
} from '../../../../../../../.vowen/scripts/ai/browser/agent/jev/types.mts'

function makeNode(overrides: Partial<BrowserJevNode> = {}): BrowserJevNode {
  return {
    enabled: true,
    frameId: 'frame_main',
    geometry: { height: 24, width: 100, x: 0, y: 0 },
    id: 'node_1',
    name: 'Action',
    occluded: false,
    options: [],
    role: 'button',
    scrollable: false,
    ...overrides,
  }
}

function makeObservation(
  nodes: readonly BrowserJevNode[],
): BrowserJevObservation {
  return {
    activeTaskTab: true,
    capabilities: {
      frames: true,
      keyboardWidgets: true,
      nestedScrolling: false,
      popups: false,
      shadowRoots: false,
      uploads: false,
    },
    capturedAtMs: 1000,
    documentId: 'doc_1',
    durationMs: 25,
    excludedNodes: 0,
    freshnessToken: 'fresh_1',
    nodes,
    sessionId: 'sess_1',
    sessionRevision: 1,
    surface: 'page',
    unsupported: [],
  }
}

test('label helpers format operation and target keys', () => {
  assert.equal(browserJevOperationLabel(0), 'operation_0')
  assert.equal(browserJevOperationLabel(4), 'operation_4')
  assert.equal(browserJevTargetLabel(0), 'target_0')
  assert.equal(browserJevTargetLabel(2), 'target_2')
})

test('browserJevJudgmentRequest omits target questions when only single-target or targetless operations exist', () => {
  const observation = makeObservation([
    makeNode({ id: 'btn_only', name: 'Continue', role: 'button' }),
  ])
  const actionSpace = browserJevActionSpace(observation)
  assert.deepEqual(actionSpace.operations, ['CLICK', 'WAIT', 'DONE', 'BLOCKED'])

  const longTask = `Complete checkout ${'x'.repeat(260)}`
  const request = browserJevJudgmentRequest(longTask, observation, actionSpace)

  assert.equal(request.profile, 'explicit-v1')
  assert.equal(request.provenance, 'explicit')
  assert.equal(request.revision, 'doc_1:fresh_1')
  assert.equal(Object.isFrozen(request), true)
  assert.equal(Object.isFrozen(request.state), true)

  const state = request.state as { task: string; documentId: string }
  assert.equal(state.documentId, 'doc_1')
  assert.equal(state.task.length, 240)

  assert.deepEqual(Object.keys(request.questions), ['operation'])
  assert.deepEqual(
    { ...request.questions['operation']?.criteria },
    {
      operation_0: 'a safe click action advances the stated task',
      operation_1:
        'the page is changing and needs a bounded pause before observation',
      operation_2:
        'the requested result is already visible and independently verifiable',
      operation_3: 'no safe compatible action can advance the task',
    },
  )
})

test('browserJevJudgmentRequest adds target questions for operations with multiple targets', () => {
  const observation = makeObservation([
    makeNode({ id: 'btn_1', name: 'Save', role: 'button' }),
    makeNode({ id: 'btn_2', name: 'Cancel', role: 'button' }),
    makeNode({ id: 'inp_1', name: 'Email', role: 'textbox' }),
    makeNode({ id: 'inp_2', name: 'Notes', role: 'textbox' }),
    makeNode({
      id: 'chk_1',
      name: 'Agree',
      role: 'checkbox',
      selected: false,
    }),
    makeNode({
      id: 'chk_2',
      name: 'Subscribe',
      role: 'checkbox',
      selected: false,
    }),
  ])
  const actionSpace = browserJevActionSpace(observation)
  const request = browserJevJudgmentRequest(
    'Save the form',
    observation,
    actionSpace,
  )

  assert.deepEqual(Object.keys(request.questions), [
    'operation',
    'target_click',
    'target_type_text',
    'target_check',
  ])
  assert.deepEqual(
    { ...request.questions['target_click']?.criteria },
    {
      target_0:
        'button; accessible name "Save"; frame frame_main; observed node "btn_1"',
      target_1:
        'button; accessible name "Cancel"; frame frame_main; observed node "btn_2"',
    },
  )
})

test('browserJevJudgmentRequest rejects requests containing secrets and missing target arrays', () => {
  const observation = makeObservation([])
  const actionSpace = browserJevActionSpace(observation)
  const syntheticSecret = ['sktsec_', 'Z9y8X7w6V5u4T3s2R1q0P9o8'].join('')

  assert.throws(
    () =>
      browserJevJudgmentRequest(
        `Submit ${syntheticSecret}`,
        observation,
        actionSpace,
      ),
    /Browser JEV request contains a secret\./,
  )

  assert.throws(
    () =>
      browserJevJudgmentRequest('Click missing target', observation, {
        operations: ['CLICK', 'DONE'],
        targets: {},
      }),
    /fewer than two labels/i,
  )
})
