import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { verifyBrowserJevCompletion } from '../../../../../../../.vowen/scripts/ai/browser/agent/jev/completion-verification.mts'
import type {
  BrowserJevNode,
  BrowserJevObservation,
} from '../../../../../../../.vowen/scripts/ai/browser/agent/jev/types.mts'

function makeNode(overrides: Partial<BrowserJevNode> = {}): BrowserJevNode {
  return {
    enabled: true,
    frameId: 'frame-main',
    geometry: { height: 24, width: 100, x: 10, y: 20 },
    id: 'node-1',
    name: 'Accept',
    occluded: false,
    options: [],
    role: 'checkbox',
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
      nestedScrolling: true,
      popups: true,
      shadowRoots: true,
      uploads: true,
    },
    capturedAtMs: 1000,
    documentId: 'doc-1',
    durationMs: 5,
    excludedNodes: 0,
    freshnessToken: 'fresh-1',
    nodes,
    sessionId: 'session-1',
    sessionRevision: 1,
    surface: 'page',
    unsupported: [],
  }
}

describe('ai/browser/agent/jev/completion-verification', () => {
  it('returns false when expectation asserts no completion fields', () => {
    const before = makeObservation([makeNode()])
    const after = makeObservation([makeNode({ selected: true })])
    assert.equal(
      verifyBrowserJevCompletion(before, after, {
        name: 'Accept',
        role: 'checkbox',
      }),
      false,
    )
  })

  it('returns false unless exactly one usable matching node exists before and after', () => {
    const usable = makeNode({ selected: false })
    const disabled = makeNode({ enabled: false, id: 'n-dis', selected: false })
    const occluded = makeNode({ id: 'n-occ', occluded: true, selected: false })
    const differentName = makeNode({
      id: 'n-name',
      name: 'Other',
      selected: false,
    })
    const differentRole = makeNode({
      id: 'n-role',
      role: 'button',
      selected: false,
    })
    const afterUsable = makeNode({ selected: true })

    assert.equal(
      verifyBrowserJevCompletion(
        makeObservation([disabled, occluded, differentName, differentRole]),
        makeObservation([afterUsable]),
        { name: 'Accept', role: 'checkbox', selected: true },
      ),
      false,
    )

    assert.equal(
      verifyBrowserJevCompletion(
        makeObservation([usable, makeNode({ id: 'node-2', selected: false })]),
        makeObservation([afterUsable]),
        { name: 'Accept', role: 'checkbox', selected: true },
      ),
      false,
    )

    assert.equal(
      verifyBrowserJevCompletion(
        makeObservation([usable]),
        makeObservation([disabled]),
        { name: 'Accept', role: 'checkbox', selected: true },
      ),
      false,
    )

    assert.equal(
      verifyBrowserJevCompletion(
        makeObservation([usable]),
        makeObservation([
          afterUsable,
          makeNode({ id: 'node-2', selected: true }),
        ]),
        { name: 'Accept', role: 'checkbox', selected: true },
      ),
      false,
    )
  })

  it('verifies selected, text, and value transitions and rejects unchanged or mismatched targets', () => {
    assert.equal(
      verifyBrowserJevCompletion(
        makeObservation([makeNode({ selected: false })]),
        makeObservation([makeNode({ selected: true })]),
        { name: 'Accept', role: 'checkbox', selected: true },
      ),
      true,
    )

    assert.equal(
      verifyBrowserJevCompletion(
        makeObservation([makeNode({ selected: true })]),
        makeObservation([makeNode({ selected: true })]),
        { name: 'Accept', role: 'checkbox', selected: true },
      ),
      false,
    )

    assert.equal(
      verifyBrowserJevCompletion(
        makeObservation([makeNode({ selected: false })]),
        makeObservation([makeNode({ selected: false })]),
        { name: 'Accept', role: 'checkbox', selected: true },
      ),
      false,
    )

    assert.equal(
      verifyBrowserJevCompletion(
        makeObservation([makeNode({ role: 'status', text: 'Idle' })]),
        makeObservation([makeNode({ role: 'status', text: 'Saved' })]),
        { name: 'Accept', role: 'status', text: 'Saved' },
      ),
      true,
    )

    assert.equal(
      verifyBrowserJevCompletion(
        makeObservation([makeNode({ role: 'status', text: 'Saved' })]),
        makeObservation([makeNode({ role: 'status', text: 'Saved' })]),
        { name: 'Accept', role: 'status', text: 'Saved' },
      ),
      false,
    )

    assert.equal(
      verifyBrowserJevCompletion(
        makeObservation([makeNode({ role: 'textbox', value: '' })]),
        makeObservation([makeNode({ role: 'textbox', value: 'alice' })]),
        { name: 'Accept', role: 'textbox', value: 'alice' },
      ),
      true,
    )

    assert.equal(
      verifyBrowserJevCompletion(
        makeObservation([makeNode({ role: 'textbox', value: 'alice' })]),
        makeObservation([makeNode({ role: 'textbox', value: 'alice' })]),
        { name: 'Accept', role: 'textbox', value: 'alice' },
      ),
      false,
    )

    assert.equal(
      verifyBrowserJevCompletion(
        makeObservation([makeNode({ role: 'textbox', value: 'old' })]),
        makeObservation([makeNode({ role: 'textbox', value: 'wrong' })]),
        { name: 'Accept', role: 'textbox', value: 'expected' },
      ),
      false,
    )

    assert.equal(
      verifyBrowserJevCompletion(
        makeObservation([
          makeNode({ role: 'textbox', selected: true, text: 'a', value: 'v1' }),
        ]),
        makeObservation([
          makeNode({ role: 'textbox', selected: true, text: 'a', value: 'v2' }),
        ]),
        {
          name: 'Accept',
          role: 'textbox',
          selected: true,
          text: 'a',
          value: 'v2',
        },
      ),
      true,
    )
  })
})
