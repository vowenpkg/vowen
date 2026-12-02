import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  toneEnabled,
  toneModeFor,
} from '../../../../../.vowen/scripts/prose/tone/config.mts'
import type { ToneConfig } from '../../../../../.vowen/scripts/prose/tone/types.mts'

describe('prose tone config', () => {
  it('returns off when external transmission is not accepted or scope is not user', () => {
    const notAccepted: ToneConfig = {
      externalTransmissionAccepted: false,
      externalTransmissionScope: 'user',
      surfaces: { 'agent-reply': 'advisory' },
    }
    assert.equal(toneModeFor(notAccepted, 'agent-reply'), 'off')
    assert.equal(toneEnabled(notAccepted, 'agent-reply'), false)

    const wrongScope: ToneConfig = {
      externalTransmissionAccepted: true,
      surfaces: { documentation: 'manual' },
    }
    assert.equal(toneModeFor(wrongScope, 'documentation'), 'off')
    assert.equal(toneEnabled(wrongScope, 'documentation'), false)
  })

  it('resolves configured surface modes and defaults missing surfaces to off', () => {
    const config: ToneConfig = {
      externalTransmissionAccepted: true,
      externalTransmissionScope: 'user',
      surfaces: {
        'agent-reply': 'advisory',
        documentation: 'manual',
        'github-issue-body': 'shadow',
      },
    }
    assert.equal(toneModeFor(config, 'agent-reply'), 'advisory')
    assert.equal(toneEnabled(config, 'agent-reply'), true)
    assert.equal(toneModeFor(config, 'documentation'), 'manual')
    assert.equal(toneEnabled(config, 'documentation'), true)
    assert.equal(toneModeFor(config, 'github-issue-body'), 'shadow')
    assert.equal(toneEnabled(config, 'github-issue-body'), true)
    assert.equal(toneModeFor(config, 'github-pr-body'), 'off')
    assert.equal(toneEnabled(config, 'github-pr-body'), false)
  })
})
