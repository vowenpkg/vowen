import assert from 'node:assert/strict'
import test from 'node:test'

import {
  BROWSER_JEV_OPERATIONS,
  type BrowserJevCapabilities,
  type BrowserJevGeometry,
  type BrowserJevMode,
  type BrowserJevNode,
  type BrowserJevObservation,
  type BrowserJevOperation,
  type BrowserJevPolicy,
  type BrowserJevPreparedAction,
  type BrowserJevRawNode,
  type BrowserJevRawObservation,
  type BrowserJevSelection,
} from '../../../../../../../.vowen/scripts/ai/browser/agent/jev/types.mts'

test('BROWSER_JEV_OPERATIONS lists every supported operation', () => {
  assert.deepEqual(BROWSER_JEV_OPERATIONS, [
    'CLICK',
    'TYPE_TEXT',
    'SELECT',
    'CHECK',
    'UNCHECK',
    'SCROLL',
    'WAIT',
    'DONE',
    'BLOCKED',
  ])
})

test('exported JEV types describe observations, policies, selections, and actions', () => {
  const mode: BrowserJevMode = 'advisory'
  const operation: BrowserJevOperation = BROWSER_JEV_OPERATIONS[0]
  const capabilities: BrowserJevCapabilities = {
    frames: true,
    keyboardWidgets: false,
    nestedScrolling: true,
    popups: false,
    shadowRoots: true,
    uploads: false,
  }
  const geometry: BrowserJevGeometry = { height: 24, width: 100, x: 10, y: 20 }
  const rawNode: BrowserJevRawNode = {
    enabled: true,
    fieldType: 'text',
    frameId: 'main',
    geometry,
    hidden: false,
    id: 'n1',
    name: 'Continue',
    occluded: false,
    options: [],
    role: 'button',
    scrollable: false,
    selected: false,
    sensitive: false,
    text: 'Continue',
    value: '',
  }
  const rawObservation: BrowserJevRawObservation = {
    activeTaskTab: true,
    capabilities,
    capturedAtMs: 1000,
    documentId: 'doc-1',
    durationMs: 12,
    freshnessToken: 'fresh-1',
    nodes: [rawNode],
    sessionId: 'sess-1',
    sessionRevision: 1,
    surface: 'page',
    unsupported: [],
  }
  const node: BrowserJevNode = {
    enabled: true,
    frameId: 'main',
    geometry,
    id: 'n1',
    name: 'Continue',
    occluded: false,
    options: [],
    role: 'button',
    scrollable: false,
  }
  const observation: BrowserJevObservation = {
    ...rawObservation,
    excludedNodes: 0,
    nodes: [node],
  }
  const policy: BrowserJevPolicy = {
    confidenceThreshold: 0.8,
    marginThreshold: 0.2,
    maxElements: 50,
    maxObservationBytes: 32_768,
    maxObservationAgeMs: 5000,
    maxObservationMs: 1000,
    maxStringCharacters: 200,
    maxTextCharacters: 120,
    mode,
  }
  const selection: BrowserJevSelection = {
    confidence: 0.95,
    distribution: { CLICK: 0.95 },
    margin: 0.9,
    operation,
    reason: 'clear target',
    status: 'advice',
    targetId: node.id,
    targetDistribution: { n1: 0.95 },
  }
  const action: BrowserJevPreparedAction = {
    documentId: observation.documentId,
    freshnessToken: observation.freshnessToken,
    operation,
    sessionId: observation.sessionId,
    sessionRevision: observation.sessionRevision,
    targetFrameId: node.frameId,
    targetId: node.id,
  }

  assert.equal(policy.mode, 'advisory')
  assert.equal(selection.operation, 'CLICK')
  assert.equal(action.targetId, 'n1')
})
