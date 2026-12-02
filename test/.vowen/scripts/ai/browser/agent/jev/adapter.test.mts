import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { prepareBrowserJevAdapter } from '../../../../../../../.vowen/scripts/ai/browser/agent/jev/adapter.mts'
import type { BrowserJevEvaluateJudgment } from '../../../../../../../.vowen/scripts/ai/browser/agent/jev/adapter.mts'

describe('ai/browser/agent/jev/adapter', () => {
  it('blocks when policy is disabled, egress is unconsented, or signal is aborted', () => {
    assert.deepEqual(prepareBrowserJevAdapter(), {
      ok: false,
      reason: 'policy-disabled',
    })
    assert.deepEqual(prepareBrowserJevAdapter({ enabled: false }), {
      ok: false,
      reason: 'policy-disabled',
    })
    assert.deepEqual(
      prepareBrowserJevAdapter({
        enabled: true,
        externalTransmissionAccepted: false,
      }),
      {
        ok: false,
        reason: 'egress-not-consented',
      },
    )

    const controller = new AbortController()
    controller.abort('stop')
    assert.deepEqual(
      prepareBrowserJevAdapter({
        enabled: true,
        externalTransmissionAccepted: true,
        signal: controller.signal,
      }),
      {
        ok: false,
        reason: 'cancelled',
      },
    )
  })

  it('returns the provided evaluateJudgment when enabled, consented, and not aborted', () => {
    const controller = new AbortController()
    const customEvaluate: BrowserJevEvaluateJudgment = async () => ({
      __proto__: null,
      code: 'unconfigured',
      ok: false,
      status: 'unconfigured',
    })

    const adapter = prepareBrowserJevAdapter({
      enabled: true,
      evaluateJudgment: customEvaluate,
      externalTransmissionAccepted: true,
      signal: controller.signal,
    })

    assert.equal(adapter.ok, true)
    if (adapter.ok) {
      assert.equal(adapter.evaluateJudgment, customEvaluate)
    }
  })

  it('creates a loopback judgment client when evaluateJudgment is omitted', async () => {
    let readCapabilityCalled = false
    const adapter = prepareBrowserJevAdapter({
      enabled: true,
      externalTransmissionAccepted: true,
      readCapability: async () => {
        readCapabilityCalled = true
        return undefined
      },
    })

    assert.equal(adapter.ok, true)
    if (adapter.ok) {
      const result = await adapter.evaluateJudgment({
        profile: 'explicit-v1',
        provenance: 'explicit',
        questions: {},
        revision: 'doc:1',
        state: {},
      })
      assert.equal(readCapabilityCalled, true)
      assert.deepEqual(result, {
        __proto__: null,
        code: 'unconfigured',
        ok: false,
        status: 'unconfigured',
      })
    }
  })
})
