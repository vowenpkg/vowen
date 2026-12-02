import assert from 'node:assert/strict'
import process from 'node:process'
import test, { mock } from 'node:test'

import { resetTrainingPolicyState } from '../../../../../../.vowen/scripts/ai/model/training-policy.mts'
import { PROVIDER_ANTHROPIC } from '../../../../../../.vowen/scripts/spend/offload.mts'
import { PROVIDER_COPILOT } from '../../../../../../.vowen/scripts/ai/balancer/copilot/rungs.mts'

test('readBalancerRequestBody parses JSON objects, ignores non-objects, and records file accesses', async t => {
  const prevPrimary = process.env['AI_BALANCER_PRIMARY_PROVIDER']
  const prevCopilotPaid = process.env['AI_BALANCER_COPILOT_PAID']
  const prevPurpose = process.env['AI_BALANCER_PURPOSE']
  process.env['AI_BALANCER_PRIMARY_PROVIDER'] = PROVIDER_COPILOT
  delete process.env['AI_BALANCER_COPILOT_PAID']
  delete process.env['AI_BALANCER_PURPOSE']
  t.after(() => {
    resetTrainingPolicyState()
    if (prevPrimary === undefined) {
      delete process.env['AI_BALANCER_PRIMARY_PROVIDER']
    } else {
      process.env['AI_BALANCER_PRIMARY_PROVIDER'] = prevPrimary
    }
    if (prevCopilotPaid === undefined) {
      delete process.env['AI_BALANCER_COPILOT_PAID']
    } else {
      process.env['AI_BALANCER_COPILOT_PAID'] = prevCopilotPaid
    }
    if (prevPurpose === undefined) {
      delete process.env['AI_BALANCER_PURPOSE']
    } else {
      process.env['AI_BALANCER_PURPOSE'] = prevPurpose
    }
  })

  const { readBalancerRequestBody, resolveBalancerRequestPrimary } =
    await import('../../../../../../.vowen/scripts/ai/balancer/request/facts.mts')

  assert.deepEqual(
    await readBalancerRequestBody(Buffer.from('not-json', 'utf8')),
    { model: undefined, parsed: undefined },
  )
  assert.deepEqual(await readBalancerRequestBody(Buffer.from('null', 'utf8')), {
    model: undefined,
    parsed: undefined,
  })
  assert.deepEqual(
    await readBalancerRequestBody(Buffer.from('[1,2]', 'utf8')),
    {
      model: undefined,
      parsed: undefined,
    },
  )
  assert.deepEqual(
    await readBalancerRequestBody(Buffer.from('{"model":123}', 'utf8')),
    { model: undefined, parsed: { model: 123 } },
  )

  const withPath = await readBalancerRequestBody(
    Buffer.from(
      JSON.stringify({
        messages: [
          {
            content: 'Read /Users/nonexistent-vowen-test/project/secret.txt',
            role: 'user',
          },
        ],
        model: 'claude-sonnet-4-5',
      }),
      'utf8',
    ),
  )
  assert.equal(withPath.model, 'claude-sonnet-4-5')
  assert.equal(typeof withPath.parsed, 'object')

  // General purpose refuses free primary (github-copilot without paid flag) and logs refusal.
  const stderrMock = mock.method(process.stderr, 'write', () => true)
  t.after(() => stderrMock.mock.restore())

  const refused = resolveBalancerRequestPrimary({
    model: 'claude-sonnet-4-5',
    parsed: {
      messages: [
        {
          content: [
            {
              source: { data: 'abc', media_type: 'image/png', type: 'base64' },
              type: 'image',
            },
          ],
          role: 'user',
        },
      ],
    },
  })
  assert.equal(refused.carriesImage, true)
  assert.equal(refused.family, 'sonnet')
  assert.equal(refused.isAnthropicRequest, true)
  assert.equal(refused.primary, PROVIDER_ANTHROPIC)

  // Undefined model with config-repair purpose admits the pinned primary.
  process.env['AI_BALANCER_PURPOSE'] = 'config-repair'
  const admitted = resolveBalancerRequestPrimary({
    model: undefined,
    parsed: undefined,
  })
  assert.equal(admitted.carriesImage, false)
  assert.equal(admitted.family, undefined)
  assert.equal(admitted.isAnthropicRequest, false)
  assert.equal(admitted.primary, PROVIDER_COPILOT)
})
