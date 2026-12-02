import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type {
  CiFixGithubIdentity,
  CiFixGithubRequest,
  CiFixGithubResponse,
  CiFixGithubStoreConfig,
  CiFixGithubTransport,
  CiFixStoreOperation,
  CiFixStoreResult,
  CiFixStoredSnapshot,
} from '../../../../../../../.vowen/scripts/ci/fix/task/store/types.mts'

describe('ci/fix/task/store/types', () => {
  it('loads as a type-only module at runtime', async () => {
    const mod =
      await import('../../../../../../../.vowen/scripts/ci/fix/task/store/types.mts')
    assert.equal(typeof mod, 'object')
    assert.deepEqual(Object.keys(mod), [])
  })

  it('defines compatible store contract shapes', async () => {
    const stored: CiFixStoredSnapshot = {
      blobSha: 'a'.repeat(40),
      snapshot: {
        schemaVersion: 1,
        revision: 1,
        control: {
          mode: 'stopped',
          epoch: 1,
          policyRevision: 'ci-fix-observation-v1',
          actor: 'store-init',
          updatedAtMs: 1_700_000_000_000,
        },
        tasks: [],
        reservations: [],
        outbox: [],
        operations: [],
      },
    }
    const operation: CiFixStoreOperation = {
      operationId: 'op-1',
      requestDigest: 'b'.repeat(64),
    }
    const config: CiFixGithubStoreConfig = {
      repository: 'octocat/hello-world',
      repositoryId: 42,
      branch: 'vowen-ci-fix-state',
      path: 'ci-fix/snapshot.json',
      controllerAppId: 100,
      controllerInstallationId: 200,
    }
    const identity: CiFixGithubIdentity = {
      repository: config.repository,
      repositoryId: config.repositoryId,
      appId: config.controllerAppId,
      installationId: config.controllerInstallationId,
    }
    const request: CiFixGithubRequest = {
      method: 'GET',
      endpoint: `/repos/${config.repository}/contents/${config.path}`,
    }
    const response: CiFixGithubResponse = {
      status: 200,
      data: { ok: true },
    }
    const transport: CiFixGithubTransport = {
      identity: async () => identity,
      request: async () => response,
    }
    const results: CiFixStoreResult[] = [
      { status: 'committed', value: stored, reconciled: false },
      { status: 'conflict' },
      { status: 'unknown' },
      { status: 'rejected', reason: 'stale' },
    ]

    assert.equal(operation.operationId, 'op-1')
    assert.equal(request.method, 'GET')
    assert.deepEqual(await transport.identity(), identity)
    assert.deepEqual(await transport.request(request), response)
    assert.equal(results.length, 4)
  })
})
