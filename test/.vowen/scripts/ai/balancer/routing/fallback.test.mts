import assert from 'node:assert/strict'
import test from 'node:test'

import { deterministicRoutingOrder } from '../../../../../../.vowen/scripts/ai/balancer/routing/fallback.mts'
import type {
  HarnessId,
  RoutingCandidate,
} from '../../../../../../.vowen/scripts/ai/balancer/routing/types.mts'

function makeCandidate(
  id: string,
  catalogPriority: number,
  harnessId: HarnessId = 'opencode',
): RoutingCandidate {
  return {
    harness: {
      hybrid: harnessId === 'opencode',
      id: harnessId,
      probe: harnessId,
    },
    id,
    model: {
      allowedHarnesses: [harnessId],
      catalogPriority,
      id: id.split(':')[1] ?? id,
      provider: harnessId === 'codex' ? 'openai' : 'fireworks-ai',
      requiredCapabilities: [],
      suitable: 'general tasks',
      unsuitable: 'unsupported work',
    },
  }
}

test('deterministicRoutingOrder sorts by catalogPriority then id without mutating input', () => {
  assert.deepEqual(deterministicRoutingOrder([]), [])

  const single = [makeCandidate('opencode:m1', 0)]
  assert.deepEqual(
    deterministicRoutingOrder(single).map(c => c.id),
    ['opencode:m1'],
  )

  const candidates = [
    makeCandidate('opencode:z-model', 1),
    makeCandidate('codex:b-model', 0, 'codex'),
    makeCandidate('opencode:a-model', 1),
    makeCandidate('opencode:first', 0),
  ]
  const snapshot = candidates.map(c => c.id)

  const ordered = deterministicRoutingOrder(candidates)
  assert.deepEqual(
    ordered.map(c => c.id),
    ['codex:b-model', 'opencode:first', 'opencode:a-model', 'opencode:z-model'],
  )
  assert.deepEqual(
    candidates.map(c => c.id),
    snapshot,
  )
})
