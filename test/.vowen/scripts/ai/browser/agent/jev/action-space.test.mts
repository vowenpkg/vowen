import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  browserJevActionSpace,
  browserJevOperationNeedsTarget,
} from '../../../../../../../.vowen/scripts/ai/browser/agent/jev/action-space.mts'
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
    name: 'Node',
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
      nestedScrolling: true,
      popups: true,
      shadowRoots: true,
      uploads: true,
    },
    capturedAtMs: 1000,
    documentId: 'doc-1',
    durationMs: 12,
    excludedNodes: 0,
    freshnessToken: 'fresh-1',
    nodes,
    sessionId: 'session-1',
    sessionRevision: 1,
    surface: 'page',
    unsupported: [],
  }
}

describe('ai/browser/agent/jev/action-space', () => {
  it('filters occluded and disabled nodes and exposes terminal operations when empty', () => {
    const space = browserJevActionSpace(
      makeObservation([
        makeNode({ id: 'disabled-btn', enabled: false, role: 'button' }),
        makeNode({ id: 'occluded-btn', occluded: true, role: 'button' }),
      ]),
    )

    assert.deepEqual(space.operations, ['WAIT', 'DONE', 'BLOCKED'])
    assert.equal(Object.getPrototypeOf(space.targets), null)
    assert.deepEqual(Object.keys(space.targets), [])
    assert.equal(Object.isFrozen(space), true)
    assert.equal(Object.isFrozen(space.operations), true)
    assert.equal(Object.isFrozen(space.targets), true)
  })

  it('maps compatible nodes to each operation with role case-insensitivity and state guards', () => {
    const btn = makeNode({ id: 'btn', role: 'BUTTON' })
    const link = makeNode({ id: 'lnk', role: 'Link' })
    const menuitem = makeNode({ id: 'mi', role: 'menuitem' })
    const tab = makeNode({ id: 'tab', role: 'tab' })
    const searchbox = makeNode({ id: 'sb', role: 'SearchBox' })
    const textbox = makeNode({ id: 'tb', role: 'textbox' })
    const emptyCombobox = makeNode({
      id: 'cb-empty',
      options: [],
      role: 'ComboBox',
    })
    const populatedCombobox = makeNode({
      id: 'cb-opts',
      options: ['A', 'B'],
      role: 'combobox',
    })
    const uncheckedBox = makeNode({
      id: 'chk-unset',
      role: 'CheckBox',
      selected: undefined,
    })
    const falseBox = makeNode({
      id: 'chk-false',
      role: 'checkbox',
      selected: false,
    })
    const checkedBox = makeNode({
      id: 'chk-true',
      role: 'checkbox',
      selected: true,
    })
    const scrollRegion = makeNode({
      id: 'scr',
      role: 'region',
      scrollable: true,
    })

    const space = browserJevActionSpace(
      makeObservation([
        btn,
        link,
        menuitem,
        tab,
        searchbox,
        textbox,
        emptyCombobox,
        populatedCombobox,
        uncheckedBox,
        falseBox,
        checkedBox,
        scrollRegion,
      ]),
    )

    assert.deepEqual(space.operations, [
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
    assert.deepEqual(space.targets.CLICK, [btn, link, menuitem, tab])
    assert.deepEqual(space.targets.TYPE_TEXT, [
      searchbox,
      textbox,
      emptyCombobox,
      populatedCombobox,
    ])
    assert.deepEqual(space.targets.SELECT, [populatedCombobox])
    assert.deepEqual(space.targets.CHECK, [uncheckedBox, falseBox])
    assert.deepEqual(space.targets.UNCHECK, [checkedBox])
    assert.deepEqual(space.targets.SCROLL, [scrollRegion])
    assert.equal(Object.isFrozen(space.targets.CLICK), true)
    assert.equal(space.targets.WAIT, undefined)
    assert.equal(space.targets.DONE, undefined)
    assert.equal(space.targets.BLOCKED, undefined)
  })

  it('distinguishes operations that require a target from terminal/wait operations', () => {
    for (const op of [
      'CLICK',
      'TYPE_TEXT',
      'SELECT',
      'CHECK',
      'UNCHECK',
      'SCROLL',
    ] as const) {
      assert.equal(browserJevOperationNeedsTarget(op), true)
    }
    for (const op of ['WAIT', 'DONE', 'BLOCKED'] as const) {
      assert.equal(browserJevOperationNeedsTarget(op), false)
    }
  })
})
