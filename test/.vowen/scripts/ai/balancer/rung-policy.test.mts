import assert from 'node:assert/strict'
import test from 'node:test'

import {
  COPILOT_PAID_ENV,
  PROVIDER_COPILOT,
} from '../../../../../.vowen/scripts/ai/balancer/copilot/rungs.mts'
import {
  PROVIDER_OPENCODE_GO,
  PROVIDER_OPENCODE_ZEN,
} from '../../../../../.vowen/scripts/ai/balancer/opencode-rungs.mts'
import { BLOCKED_PROVIDER_MESSAGE } from '../../../../../.vowen/scripts/ai/balancer/provider-policy.mts'
import {
  admitsFreeRung,
  declaredPurpose,
  filterLadderForPurpose,
  isFreeRung,
  noPaidRungError,
  PAID_PROVIDERS,
  primaryRungVerdict,
  PURPOSE_ENV,
} from '../../../../../.vowen/scripts/ai/balancer/rung-policy.mts'
import {
  PROVIDER_ANTHROPIC,
  PROVIDER_FIREWORKS,
  PROVIDER_ODAI,
  PROVIDER_OPENAI,
  PROVIDER_SYNTHETIC,
} from '../../../../../.vowen/scripts/spend/offload.mts'

test('PAID_PROVIDERS and PURPOSE_ENV match expected policy constants', () => {
  assert.equal(PURPOSE_ENV, 'AI_BALANCER_PURPOSE')
  assert.deepEqual(
    [...PAID_PROVIDERS],
    [
      PROVIDER_ANTHROPIC,
      PROVIDER_FIREWORKS,
      PROVIDER_ODAI,
      PROVIDER_OPENAI,
      PROVIDER_SYNTHETIC,
      PROVIDER_OPENCODE_ZEN,
      PROVIDER_OPENCODE_GO,
    ],
  )
})

test('declaredPurpose reads explicit env and defaults process.env safely', t => {
  assert.equal(
    declaredPurpose({ [PURPOSE_ENV]: 'config-repair' }),
    'config-repair',
  )
  assert.equal(declaredPurpose({ [PURPOSE_ENV]: 'general' }), 'general')
  assert.equal(declaredPurpose({ [PURPOSE_ENV]: 'config-repiar' }), 'general')
  assert.equal(declaredPurpose({}), 'general')

  const previous = process.env[PURPOSE_ENV]
  t.after(() => {
    if (previous === undefined) {
      delete process.env[PURPOSE_ENV]
    } else {
      process.env[PURPOSE_ENV] = previous
    }
  })

  delete process.env[PURPOSE_ENV]
  assert.equal(declaredPurpose(), 'general')
  process.env[PURPOSE_ENV] = 'config-repair'
  assert.equal(declaredPurpose(), 'config-repair')
})

test('isFreeRung classifies training models, copilot env gate, and paid vs unknown providers', t => {
  const previousCopilotPaid = process.env[COPILOT_PAID_ENV]
  t.after(() => {
    if (previousCopilotPaid === undefined) {
      delete process.env[COPILOT_PAID_ENV]
    } else {
      process.env[COPILOT_PAID_ENV] = previousCopilotPaid
    }
  })

  assert.equal(
    isFreeRung({ primary: PROVIDER_OPENCODE_ZEN, wireModel: 'big-pickle' }),
    true,
  )
  assert.equal(
    isFreeRung({
      primary: PROVIDER_FIREWORKS,
      wireModel: 'deepseek-v4-flash-free',
    }),
    true,
  )

  delete process.env[COPILOT_PAID_ENV]
  assert.equal(
    isFreeRung({ primary: PROVIDER_COPILOT, wireModel: 'gpt-4.1' }),
    true,
  )
  process.env[COPILOT_PAID_ENV] = '0'
  assert.equal(
    isFreeRung({ primary: PROVIDER_COPILOT, wireModel: 'gpt-4.1' }),
    true,
  )
  process.env[COPILOT_PAID_ENV] = '1'
  assert.equal(
    isFreeRung({ primary: PROVIDER_COPILOT, wireModel: 'gpt-4.1' }),
    false,
  )

  assert.equal(
    isFreeRung({ primary: 'unrecognized-remote', wireModel: 'gpt-4.1' }),
    true,
  )
  assert.equal(
    isFreeRung({
      primary: PROVIDER_ANTHROPIC,
      wireModel: 'claude-sonnet-4-5',
    }),
    false,
  )
  assert.equal(
    isFreeRung({ primary: PROVIDER_ODAI, wireModel: 'local-model' }),
    false,
  )
})

test('admitsFreeRung and filterLadderForPurpose enforce purpose-based rung filtering', t => {
  assert.equal(admitsFreeRung('config-repair'), true)
  assert.equal(admitsFreeRung('general'), false)

  const previousPurpose = process.env[PURPOSE_ENV]
  const previousCopilotPaid = process.env[COPILOT_PAID_ENV]
  t.after(() => {
    if (previousPurpose === undefined) {
      delete process.env[PURPOSE_ENV]
    } else {
      process.env[PURPOSE_ENV] = previousPurpose
    }
    if (previousCopilotPaid === undefined) {
      delete process.env[COPILOT_PAID_ENV]
    } else {
      process.env[COPILOT_PAID_ENV] = previousCopilotPaid
    }
  })
  delete process.env[PURPOSE_ENV]
  delete process.env[COPILOT_PAID_ENV]

  const ladder = [
    { primary: 'moonshot', wireModel: 'some-model' },
    { primary: PROVIDER_FIREWORKS, wireModel: 'kimi-k2' },
    { primary: PROVIDER_OPENCODE_ZEN, wireModel: 'big-pickle' },
    { primary: PROVIDER_FIREWORKS, wireModel: 'deepseek-v4-flash-0731' },
    { primary: PROVIDER_COPILOT, wireModel: 'gpt-4.1' },
    { primary: PROVIDER_ANTHROPIC, wireModel: 'claude-sonnet-4-5' },
  ]

  assert.deepEqual(filterLadderForPurpose(ladder), [
    { primary: PROVIDER_FIREWORKS, wireModel: 'deepseek-v4-flash-0731' },
    { primary: PROVIDER_ANTHROPIC, wireModel: 'claude-sonnet-4-5' },
  ])

  assert.deepEqual(filterLadderForPurpose(ladder, 'config-repair'), [
    { primary: PROVIDER_FIREWORKS, wireModel: 'deepseek-v4-flash-0731' },
    { primary: PROVIDER_ANTHROPIC, wireModel: 'claude-sonnet-4-5' },
    { primary: PROVIDER_OPENCODE_ZEN, wireModel: 'big-pickle' },
    { primary: PROVIDER_COPILOT, wireModel: 'gpt-4.1' },
  ])
})

test('primaryRungVerdict evaluates blocked, paid, config-repair, and denied free seats', t => {
  const previousPurpose = process.env[PURPOSE_ENV]
  const previousCopilotPaid = process.env[COPILOT_PAID_ENV]
  t.after(() => {
    if (previousPurpose === undefined) {
      delete process.env[PURPOSE_ENV]
    } else {
      process.env[PURPOSE_ENV] = previousPurpose
    }
    if (previousCopilotPaid === undefined) {
      delete process.env[COPILOT_PAID_ENV]
    } else {
      process.env[COPILOT_PAID_ENV] = previousCopilotPaid
    }
  })
  delete process.env[PURPOSE_ENV]
  delete process.env[COPILOT_PAID_ENV]

  assert.deepEqual(primaryRungVerdict('moonshot', 'm1'), {
    admitted: false,
    primary: 'moonshot',
    reason: BLOCKED_PROVIDER_MESSAGE,
    wireModel: 'm1',
  })
  assert.deepEqual(primaryRungVerdict(PROVIDER_FIREWORKS, 'kimi-k2'), {
    admitted: false,
    primary: PROVIDER_FIREWORKS,
    reason: BLOCKED_PROVIDER_MESSAGE,
    wireModel: 'kimi-k2',
  })

  assert.deepEqual(primaryRungVerdict(PROVIDER_OPENAI, 'gpt-6-luna'), {
    admitted: true,
    primary: PROVIDER_OPENAI,
    reason: 'openai is a paid seat',
    wireModel: 'gpt-6-luna',
  })

  assert.deepEqual(
    primaryRungVerdict(PROVIDER_OPENCODE_ZEN, 'big-pickle', {
      purpose: 'config-repair',
    }),
    {
      admitted: true,
      primary: PROVIDER_OPENCODE_ZEN,
      reason: 'purpose config-repair admits the free seat opencode',
      wireModel: 'big-pickle',
    },
  )

  const deniedCopilot = primaryRungVerdict(PROVIDER_COPILOT, 'gpt-4.1', {
    purpose: 'general',
  })
  assert.equal(deniedCopilot.admitted, false)
  assert.match(
    deniedCopilot.reason,
    /^AI_BALANCER_COPILOT_PAID=1 must confirm a paid Copilot seat\. /,
  )

  const deniedFree = primaryRungVerdict(PROVIDER_OPENCODE_ZEN, 'big-pickle')
  assert.equal(deniedFree.admitted, false)
  assert.equal(
    deniedFree.reason,
    'opencode serving big-pickle is a free seat, and purpose general may not reach it. Falling back to the Anthropic floor, which the client already holds a paid credential for.',
  )
})

test('noPaidRungError formats tried providers list and empty fallback', () => {
  const withProviders = noPaidRungError(['fireworks-ai', 'openai'])
  assert.match(withProviders, /each of fireworks-ai -> openai;/)
  assert.match(withProviders, /AI_BALANCER_PURPOSE=config-repair\./)

  const withoutProviders = noPaidRungError([])
  assert.match(withoutProviders, /each of none;/)
})
