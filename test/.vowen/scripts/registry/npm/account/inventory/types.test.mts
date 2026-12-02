import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type {
  CollectedInventoryPage,
  InventoryCollectorConfig,
  InventoryCursor,
  InventoryProjection,
  InventoryRequest,
  InventoryResponse,
  NpmInventoryResult,
} from '../../../../../../../.vowen/scripts/registry/npm/account/inventory/types.mts'

describe('registry/npm/account/inventory/types', () => {
  it('loads as a type-only module at runtime', async () => {
    const mod =
      await import('../../../../../../../.vowen/scripts/registry/npm/account/inventory/types.mts')
    assert.equal(typeof mod, 'object')
    assert.deepEqual(Object.keys(mod), [])
  })

  it('defines compatible inventory collector contract shapes', async () => {
    const request: InventoryRequest = {
      account: 'octocat',
      pageId: 'profile',
    }
    const response: InventoryResponse = {
      authenticatedAccount: 'octocat',
      complete: true,
      context: { tfaEnabled: true },
      principal: 'octocat',
      recognized: true,
      state: 'ok',
      status: 200,
    }
    const projection: InventoryProjection = {
      complete: true,
      context: { tfaEnabled: true },
      diagnostics: [],
      recognized: true,
    }
    const page: CollectedInventoryPage = {
      ...projection,
      account: 'octocat',
      id: 'profile',
      principal: 'octocat',
      status: 200,
      url: 'https://www.npmjs.com/settings/octocat/profile',
    }
    const cursor: InventoryCursor = {
      account: 'octocat',
      entries: [page],
      pending: [],
      startedAt: 1_700_000_000_000,
    }
    const result: NpmInventoryResult = {
      ...cursor,
      collectedAt: '2026-01-01T00:00:00.000Z',
      findings: [],
      posture: undefined,
      state: 'complete',
    }
    const config: InventoryCollectorConfig = {
      cancelled: () => false,
      cursor,
      identity: async () => 'octocat',
      maxDurationMs: 5000,
      maxPages: 10,
      now: () => 1_700_000_001_000,
      progress: async () => {},
      transport: async () => response,
    }

    assert.equal((await config.transport(request)).state, 'ok')
    assert.equal(await config.identity(), 'octocat')
    assert.equal(result.state, 'complete')
    assert.equal(config.now(), 1_700_000_001_000)
  })
})
