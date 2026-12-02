import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { BrowseTask } from '../../../../.vowen/scripts/browser/browse/task.mts'
import { verifyNpmBrowseIdentity } from '../../../../.vowen/scripts/registry/npm/npm-browse-identity.mts'
import { createStateMachine } from '../../../../.vowen/scripts/state-machine.mts'

describe('browse-task-state & duplicate handoff prevention', () => {
  it('createStateMachine enforces explicit transitions', () => {
    const m = createStateMachine<'open' | 'awaiting' | 'closed'>('open', {
      open: ['awaiting', 'closed'],
      awaiting: ['closed'],
      closed: [],
    })
    assert.equal(m.current(), 'open')
    assert.equal(m.transition('closed'), true)
    assert.equal(m.transition('awaiting'), false)
    assert.throws(() => m.assertTransition('awaiting', 'test'))
  })

  it('verifyNpmBrowseIdentity never issues a second handoff when handoffCount > 0', async () => {
    let handoffCalls = 0
    const task: BrowseTask = {
      tabId: 1,
      state: () => 'handoff-completed',
      handoffCount: () => 1,
      async call<T>(tool: string, args?: Record<string, unknown>) {
        if (tool === 'eval') {
          const expr = String(args?.['expression'] ?? '')
          if (expr.includes('location.pathname.startsWith')) {
            return { state: 'challenge' } as T
          }
          return { state: 'verified', account: 'jdalton' } as T
        }
        return {} as T
      },
      async close() {},
      async handoff() {
        handoffCalls += 1
        return { outcome: 'continued' }
      },
      async navigate() {
        return {}
      },
    }
    await verifyNpmBrowseIdentity(task, 'jdalton')
    assert.equal(handoffCalls, 0)
  })
})
