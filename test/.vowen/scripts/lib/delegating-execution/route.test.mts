import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { describe, it } from 'node:test'

import type {
  TierPhase,
  TierSensitivity,
} from '../../../../../.vowen/scripts/lib/delegating-execution/types.mts'

const AI_DIR_URL = new URL('../../../../../.vowen/scripts/ai/', import.meta.url)
  .href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('../../ai/') && specifier.endsWith('.mjs')) {
      const target = `${specifier.slice('../../ai/'.length, -'.mjs'.length)}.mts`
      return {
        shortCircuit: true,
        url: new URL(target, AI_DIR_URL).href,
      }
    }
    return nextResolve(specifier, context)
  },
})

const { AI_TIER } = await import('../../../../../.vowen/scripts/ai/tier.mts')
const {
  MECHANICAL_PHASES,
  MECHANICAL_ROUTE,
  PHASES,
  SENSITIVITIES,
  SUB_FLOOR_MECHANICAL_ROUTE,
  TIER_TABLE,
  placementForTask,
  routeTierForTask,
} =
  await import('../../../../../.vowen/scripts/lib/delegating-execution/route.mts')

describe('delegating-execution/route', () => {
  it('exposes canonical phases, sensitivities, mechanical constants, and tier table', () => {
    assert.deepEqual([...PHASES], ['execute', 'followup', 'plan', 'review'])
    assert.deepEqual([...SENSITIVITIES], ['benign', 'security'])
    assert.deepEqual([...MECHANICAL_PHASES], ['execute', 'followup'])
    assert.deepEqual(MECHANICAL_ROUTE, {
      effort: AI_TIER.haiku.effort,
      model: AI_TIER.haiku.model,
    })
    assert.deepEqual(SUB_FLOOR_MECHANICAL_ROUTE, {
      effort: AI_TIER.nano.effort,
      model: AI_TIER.nano.model,
    })

    const executor = {
      effort: AI_TIER.sonnet.effort,
      model: AI_TIER.sonnet.model,
    }
    const benignBrain = { effort: undefined, model: AI_TIER.fable.model }
    const securityBrain = {
      effort: AI_TIER.opus.effort,
      model: AI_TIER.opus.model,
    }

    assert.deepEqual(TIER_TABLE, {
      execute: { benign: executor, security: executor },
      followup: { benign: executor, security: executor },
      plan: { benign: benignBrain, security: securityBrain },
      review: { benign: benignBrain, security: securityBrain },
    })
  })

  it('routes all phase and sensitivity pairs via routeTierForTask', () => {
    for (const phase of PHASES) {
      for (const sensitivity of SENSITIVITIES) {
        assert.deepEqual(
          routeTierForTask({ phase, sensitivity }),
          TIER_TABLE[phase][sensitivity],
        )
      }
    }
  })

  it('routes mechanical execute/followup to MECHANICAL_ROUTE and ignores mechanical on plan/review', () => {
    assert.deepEqual(
      routeTierForTask({
        mechanical: true,
        phase: 'execute',
        sensitivity: 'benign',
      }),
      MECHANICAL_ROUTE,
    )
    assert.deepEqual(
      routeTierForTask({
        mechanical: true,
        phase: 'followup',
        sensitivity: 'security',
      }),
      MECHANICAL_ROUTE,
    )
    assert.deepEqual(
      routeTierForTask({
        mechanical: true,
        phase: 'execute',
        sensitivity: 'benign',
        subFloor: true,
      }),
      SUB_FLOOR_MECHANICAL_ROUTE,
    )
    assert.deepEqual(
      routeTierForTask({
        mechanical: true,
        phase: 'followup',
        sensitivity: 'security',
        subFloor: true,
      }),
      SUB_FLOOR_MECHANICAL_ROUTE,
    )
    assert.deepEqual(
      routeTierForTask({
        mechanical: true,
        phase: 'plan',
        sensitivity: 'benign',
        subFloor: true,
      }),
      TIER_TABLE.plan.benign,
    )
    assert.deepEqual(
      routeTierForTask({
        mechanical: true,
        phase: 'review',
        sensitivity: 'security',
      }),
      TIER_TABLE.review.security,
    )
  })

  it('honors valid requestedRoute overrides and rejects Fable with defined effort', () => {
    const customRoute = { effort: 'high' as const, model: AI_TIER.sonnet.model }
    assert.deepEqual(
      routeTierForTask({
        phase: 'execute',
        requestedRoute: customRoute,
        sensitivity: 'benign',
      }),
      customRoute,
    )

    const adaptiveFable = { effort: undefined, model: AI_TIER.fable.model }
    assert.deepEqual(
      routeTierForTask({
        phase: 'plan',
        requestedRoute: adaptiveFable,
        sensitivity: 'benign',
      }),
      adaptiveFable,
    )

    assert.throws(
      () =>
        routeTierForTask({
          phase: 'plan',
          requestedRoute: { effort: 'xhigh', model: AI_TIER.fable.model },
          sensitivity: 'benign',
        }),
      /Fable does not accept an effort/,
    )
  })

  it('throws descriptive errors for unknown phase or sensitivity', () => {
    assert.throws(
      () =>
        routeTierForTask({
          phase: 'deploy' as TierPhase,
          sensitivity: 'benign',
        }),
      /unknown phase/,
    )

    assert.throws(
      () =>
        routeTierForTask({
          phase: 'plan',
          sensitivity: 'critical' as TierSensitivity,
        }),
      /unknown sensitivity/,
    )
  })

  it('computes placementForTask for current-owner and separate-agent cases', () => {
    assert.equal(placementForTask(), 'current-owner')
    assert.equal(placementForTask({}), 'current-owner')
    assert.equal(
      placementForTask({
        delegate: false,
        independentReview: false,
        independentWork: false,
      }),
      'current-owner',
    )
    assert.equal(placementForTask({ delegate: true }), 'separate-agent')
    assert.equal(placementForTask({ independentWork: true }), 'separate-agent')
    assert.equal(
      placementForTask({ independentReview: true }),
      'separate-agent',
    )
  })
})
