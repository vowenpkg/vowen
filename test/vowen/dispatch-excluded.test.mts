import assert from 'node:assert/strict'
import test from 'node:test'

import {
  dispatch,
  type DispatchHookEntry,
} from '../../packages/ai/catalog/hooks/vowen/_shared/dispatch-hook.mts'

test('dispatch merges excluded entries in hook-name order', async () => {
  const calls: string[] = []
  const excluded: DispatchHookEntry[] = [
    {
      name: 'zeta-excluded',
      check: () => {
        calls.push('zeta-excluded')
        return undefined
      },
    },
    {
      name: 'alpha-excluded',
      check: () => {
        calls.push('alpha-excluded')
        return undefined
      },
    },
  ]

  const result = await dispatch('TestExcludedEvent', {}, undefined, excluded)

  assert.deepEqual(calls, ['alpha-excluded', 'zeta-excluded'])
  assert.equal(result.decision, 'allow')
})

test('dispatch honors single-hook selection within excluded entries', async () => {
  const calls: string[] = []
  const excluded: DispatchHookEntry[] = [
    {
      name: 'first-excluded',
      check: () => {
        calls.push('first-excluded')
        return undefined
      },
    },
    {
      name: 'selected-excluded',
      check: () => {
        calls.push('selected-excluded')
        return undefined
      },
    },
  ]

  await dispatch('TestExcludedEvent', {}, 'selected-excluded', excluded)

  assert.deepEqual(calls, ['selected-excluded'])
})
