import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type {
  TaskPlacement,
  TaskPlacementConfig,
  TierEffort,
  TierModel,
  TierPhase,
  TierRoute,
  TierSensitivity,
} from '../../../../../.vowen/scripts/lib/delegating-execution/types.mts'

describe('delegating-execution/types', () => {
  it('loads as a type-only module at runtime', async () => {
    const mod =
      await import('../../../../../.vowen/scripts/lib/delegating-execution/types.mts')
    assert.equal(typeof mod, 'object')
    assert.deepEqual(Object.keys(mod), [])
  })

  it('defines compatible tier and placement contract shapes', () => {
    const efforts: TierEffort[] = ['low', 'medium', 'high', 'xhigh']
    const model: TierModel = 'claude-sonnet-4-6'
    const phases: TierPhase[] = ['execute', 'followup', 'plan', 'review']
    const sensitivities: TierSensitivity[] = ['benign', 'security']
    const placements: TaskPlacement[] = ['current-owner', 'separate-agent']

    const boundedRoute: TierRoute = {
      effort: efforts[1],
      model,
    }
    const adaptiveRoute: TierRoute = {
      effort: undefined,
      model: 'claude-fable-5',
    }
    const emptyPlacement: TaskPlacementConfig = {}
    const fullPlacement: TaskPlacementConfig = {
      delegate: true,
      independentReview: false,
      independentWork: undefined,
    }

    assert.equal(efforts.length, 4)
    assert.equal(phases.length, 4)
    assert.equal(sensitivities.length, 2)
    assert.equal(placements.length, 2)
    assert.equal(boundedRoute.effort, 'medium')
    assert.equal(adaptiveRoute.effort, undefined)
    assert.equal(emptyPlacement.delegate, undefined)
    assert.equal(fullPlacement.delegate, true)
    assert.equal(fullPlacement.independentReview, false)
  })
})
