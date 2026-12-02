import assert from 'node:assert/strict'
import test from 'node:test'

import {
  prepareManualBrowserJevAction,
  revalidateManualBrowserJevAction,
} from '../../../../../../../.vowen/scripts/ai/browser/agent/jev/execution-guards.mts'
import type {
  BrowserJevNode,
  BrowserJevObservation,
  BrowserJevPreparedAction,
  BrowserJevSelection,
} from '../../../../../../../.vowen/scripts/ai/browser/agent/jev/types.mts'

function makeNode(overrides: Partial<BrowserJevNode> = {}): BrowserJevNode {
  return {
    enabled: true,
    frameId: 'frame_main',
    geometry: { height: 24, width: 100, x: 0, y: 0 },
    id: 'btn_1',
    name: 'Save',
    occluded: false,
    options: [],
    role: 'button',
    scrollable: false,
    ...overrides,
  }
}

function makeObservation(
  overrides: Partial<BrowserJevObservation> = {},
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
    nodes: [
      makeNode(),
      makeNode({ id: 'inp_1', name: 'Email', role: 'textbox' }),
    ],
    sessionId: 'sess_1',
    sessionRevision: 3,
    surface: 'page',
    unsupported: [],
    ...overrides,
  }
}

function makeSelection(
  overrides: Partial<BrowserJevSelection> = {},
): BrowserJevSelection {
  return {
    confidence: 0.95,
    distribution: { CLICK: 0.95, WAIT: 0.05 },
    margin: 0.9,
    operation: 'CLICK',
    reason: 'manual-action-ready',
    status: 'advice',
    targetId: 'btn_1',
    ...overrides,
  }
}

test('prepareManualBrowserJevAction enforces readiness, target shape, text rules, and local target presence', () => {
  const observation = makeObservation()

  assert.throws(
    () =>
      prepareManualBrowserJevAction(
        makeSelection({ status: 'manual-review' }),
        observation,
      ),
    /Browser JEV action is not ready\./,
  )
  assert.throws(
    () =>
      prepareManualBrowserJevAction(
        makeSelection({ operation: undefined }),
        observation,
      ),
    /Browser JEV action is not ready\./,
  )
  assert.throws(
    () =>
      prepareManualBrowserJevAction(
        makeSelection({ operation: 'CLICK', targetId: undefined }),
        observation,
      ),
    /Browser JEV action is incomplete\./,
  )
  assert.throws(
    () =>
      prepareManualBrowserJevAction(
        makeSelection({ operation: 'WAIT', targetId: 'btn_1' }),
        observation,
      ),
    /Browser JEV action is incomplete\./,
  )
  assert.throws(
    () =>
      prepareManualBrowserJevAction(
        makeSelection({ operation: 'TYPE_TEXT', targetId: 'inp_1' }),
        observation,
      ),
    /Browser JEV action text is invalid\./,
  )
  assert.throws(
    () =>
      prepareManualBrowserJevAction(
        makeSelection({ operation: 'CLICK', targetId: 'btn_1' }),
        observation,
        { text: 'unexpected' },
      ),
    /Browser JEV action text is invalid\./,
  )
  assert.throws(
    () =>
      prepareManualBrowserJevAction(
        makeSelection({ operation: 'CLICK', targetId: 'missing_node' }),
        observation,
      ),
    /Browser JEV target is missing\./,
  )
})

test('prepareManualBrowserJevAction returns frozen prepared actions for targetless, click, and type operations', () => {
  const observation = makeObservation()

  const waitAction = prepareManualBrowserJevAction(
    makeSelection({ operation: 'WAIT', targetId: undefined }),
    observation,
  )
  assert.equal(Object.isFrozen(waitAction), true)
  assert.deepEqual(waitAction, {
    documentId: 'doc_1',
    freshnessToken: 'fresh_1',
    operation: 'WAIT',
    sessionId: 'sess_1',
    sessionRevision: 3,
  })

  const clickAction = prepareManualBrowserJevAction(
    makeSelection(),
    observation,
  )
  assert.deepEqual(clickAction, {
    documentId: 'doc_1',
    freshnessToken: 'fresh_1',
    operation: 'CLICK',
    sessionId: 'sess_1',
    sessionRevision: 3,
    targetFrameId: 'frame_main',
    targetId: 'btn_1',
  })

  const typeAction = prepareManualBrowserJevAction(
    makeSelection({ operation: 'TYPE_TEXT', targetId: 'inp_1' }),
    observation,
    { text: 'alice@example.com' },
  )
  assert.deepEqual(typeAction, {
    documentId: 'doc_1',
    freshnessToken: 'fresh_1',
    operation: 'TYPE_TEXT',
    sessionId: 'sess_1',
    sessionRevision: 3,
    targetFrameId: 'frame_main',
    targetId: 'inp_1',
    text: 'alice@example.com',
  })
})

test('revalidateManualBrowserJevAction verifies metadata, targetless constraints, and target geometry/frame state', () => {
  const observation = makeObservation()
  const clickAction = prepareManualBrowserJevAction(
    makeSelection(),
    observation,
  )
  const waitAction = prepareManualBrowserJevAction(
    makeSelection({ operation: 'WAIT', targetId: undefined }),
    observation,
  )

  assert.equal(revalidateManualBrowserJevAction(clickAction, observation), true)
  assert.equal(revalidateManualBrowserJevAction(waitAction, observation), true)

  const malformedWait: BrowserJevPreparedAction = {
    ...waitAction,
    targetId: 'btn_1',
  }
  assert.equal(
    revalidateManualBrowserJevAction(malformedWait, observation),
    false,
  )

  assert.equal(
    revalidateManualBrowserJevAction(
      clickAction,
      makeObservation({ sessionId: 'sess_other' }),
    ),
    false,
  )
  assert.equal(
    revalidateManualBrowserJevAction(
      clickAction,
      makeObservation({ sessionRevision: 4 }),
    ),
    false,
  )
  assert.equal(
    revalidateManualBrowserJevAction(
      clickAction,
      makeObservation({ documentId: 'doc_2' }),
    ),
    false,
  )
  assert.equal(
    revalidateManualBrowserJevAction(
      clickAction,
      makeObservation({ freshnessToken: 'fresh_2' }),
    ),
    false,
  )

  assert.equal(
    revalidateManualBrowserJevAction(
      clickAction,
      makeObservation({ nodes: [] }),
    ),
    false,
  )
  assert.equal(
    revalidateManualBrowserJevAction(
      clickAction,
      makeObservation({ nodes: [makeNode({ frameId: 'frame_other' })] }),
    ),
    false,
  )
  assert.equal(
    revalidateManualBrowserJevAction(
      clickAction,
      makeObservation({
        nodes: [makeNode({ geometry: { height: 0, width: 100, x: 0, y: 0 } })],
      }),
    ),
    false,
  )
  assert.equal(
    revalidateManualBrowserJevAction(
      clickAction,
      makeObservation({
        nodes: [makeNode({ geometry: { height: 24, width: 0, x: 0, y: 0 } })],
      }),
    ),
    false,
  )
  assert.equal(
    revalidateManualBrowserJevAction(
      clickAction,
      makeObservation({ nodes: [makeNode({ occluded: true })] }),
    ),
    false,
  )
})
