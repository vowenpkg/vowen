import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  assertProviderAllowed,
  BLOCKED_PROVIDER_MESSAGE,
  filterAllowedModelIds,
  isBlockedProviderReference,
} from '../../../../../.vowen/scripts/ai/balancer/provider-policy.mts'

describe('provider-policy', () => {
  it('detects blocked vendor references across providers, models, and URLs', () => {
    const blocked = [
      'kimi',
      'Kimi',
      'kimicode',
      'kimicoding',
      'kimiforcoding',
      'kimi-k2',
      'kimi2',
      'kimi-k2.5',
      'moonshot',
      'moonshotai',
      'moonshot/kimi-k2',
      'https://api.moonshot.cn/v1',
      'provider:moonshotai/kimi-k2-thinking',
    ]
    for (const value of blocked) {
      assert.equal(
        isBlockedProviderReference(value),
        true,
        `expected blocked: ${value}`,
      )
    }
  })

  it('allows non-matching strings and non-string values', () => {
    const allowed: unknown[] = [
      'anthropic',
      'openai',
      'fireworks-ai',
      'claude-sonnet-4-5',
      'kimberly',
      'skim',
      'akimi',
      'moonshotx',
      'supermoonshot',
      '',
      undefined,
      null,
      123,
      true,
      { provider: 'kimi' },
    ]
    for (const value of allowed) {
      assert.equal(
        isBlockedProviderReference(value),
        false,
        `expected allowed: ${String(value)}`,
      )
    }
  })

  it('filters blocked model IDs while preserving allowed ones', () => {
    assert.deepEqual(filterAllowedModelIds([]), [])
    assert.deepEqual(
      filterAllowedModelIds([
        'claude-sonnet-4-5',
        'moonshot/kimi-k2',
        'gpt-5',
        'kimicoding-pro',
        'deepseek-r1',
      ]),
      ['claude-sonnet-4-5', 'gpt-5', 'deepseek-r1'],
    )
  })

  it('throws the policy message when any reference is blocked and succeeds otherwise', () => {
    assert.doesNotThrow(() => assertProviderAllowed())
    assert.doesNotThrow(() =>
      assertProviderAllowed('anthropic', 'claude-sonnet-4-5', undefined, 42),
    )

    assert.throws(
      () => assertProviderAllowed('kimi'),
      (err: unknown) =>
        err instanceof Error && err.message === BLOCKED_PROVIDER_MESSAGE,
    )
    assert.throws(
      () =>
        assertProviderAllowed(
          'anthropic',
          undefined,
          'https://api.moonshot.ai/v1',
        ),
      (err: unknown) =>
        err instanceof Error && err.message === BLOCKED_PROVIDER_MESSAGE,
    )
  })
})
