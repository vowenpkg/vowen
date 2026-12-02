import assert from 'node:assert/strict'
import test from 'node:test'

import {
  collectNpmInventory,
  inventoryFindings,
} from '../../../../../../../.vowen/scripts/registry/npm/account/inventory/collect.mts'
import type {
  InventoryCursor,
  InventoryRequest,
  InventoryResponse,
} from '../../../../../../../.vowen/scripts/registry/npm/account/inventory/types.mts'

function validProfileContext(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    auditLogEnabled: true,
    stagedPublishingEnabled: true,
    isAddingNewTotpDeprecated: false,
    tfaDevices: { mode: 'auth-and-writes', webauthn: [{ id: 'k1' }] },
    memberships: { objects: [], total: 0 },
    ...overrides,
  }
}

function validStagedContext(): Record<string, unknown> {
  return {
    auditLogEnabled: true,
    stagedPublishingEnabled: true,
    stagedVersions: { objects: [], total: 0 },
  }
}

test('inventoryFindings reports TOTP-only recovery risk and disabled audit log', () => {
  assert.deepEqual(
    inventoryFindings({
      auditLogEnabled: true,
      orgRoles: [],
      stagedPublishingEnabled: true,
      totpEnrollmentClosed: false,
      twoFactorMode: 'auth-and-writes',
      webauthnDeviceCount: 1,
    }),
    [],
  )

  const findings = inventoryFindings({
    auditLogEnabled: false,
    orgRoles: [],
    stagedPublishingEnabled: false,
    totpEnrollmentClosed: true,
    twoFactorMode: 'auth-and-writes',
    webauthnDeviceCount: 0,
  })
  assert.equal(findings.length, 2)
  assert.match(findings[0]!, /TOTP-only/)
  assert.match(findings[1]!, /audit log is off/)
})

test('collectNpmInventory collects user pages, expands valid orgs, skips invalid/duplicate orgs, and emits checkpoints', async () => {
  let time = 1_700_000_000_000
  const checkpoints: InventoryCursor[] = []
  const requests: InventoryRequest[] = []

  const result = await collectNpmInventory({
    identity: async () => 'alice',
    now: () => {
      time += 10
      return time
    },
    progress: cursor => {
      checkpoints.push(cursor)
    },
    transport: async req => {
      requests.push(req)
      if (req.pageId === 'profile') {
        return {
          state: 'ok',
          status: 200,
          principal: 'alice',
          context: validProfileContext({
            auditLogEnabled: false,
            isAddingNewTotpDeprecated: true,
            tfaDevices: { mode: 'auth-and-writes', webauthn: [] },
            memberships: {
              objects: [
                { org: { name: 'acme' }, role: 'owner' },
                { org: { name: 'acme' }, role: 'developer' },
                { org: { name: 'self' }, role: 'owner' },
                { org: { name: 'beta' }, role: 'maintainer' },
              ],
              total: 4,
            },
          }),
        }
      }
      if (req.pageId === 'staged-packages') {
        return {
          state: 'ok',
          status: 200,
          principal: 'alice',
          context: validStagedContext(),
        }
      }
      return {
        state: 'ok',
        status: 200,
        principal: 'alice',
        context: { auditLogEnabled: true },
      }
    },
  })

  assert.deepEqual(
    requests.map(({ pageId, account }) => ({ pageId, account })),
    [
      { pageId: 'profile', account: 'alice' },
      { pageId: 'staged-packages', account: 'alice' },
      { pageId: 'billing', account: 'alice' },
      { pageId: 'org-teams', account: 'acme' },
      { pageId: 'org-teams', account: 'beta' },
    ],
  )
  // billing and org-teams have unsupported-page-schema -> complete is false -> state stays partial
  assert.equal(result.state, 'partial')
  assert.equal(result.account, 'alice')
  assert.deepEqual(
    result.entries.map(entry => entry.id),
    [
      'profile',
      'staged-packages',
      'billing',
      'org-teams:acme',
      'org-teams:beta',
    ],
  )
  assert.equal(
    result.entries[3]!.url,
    'https://www.npmjs.com/settings/acme/teams',
  )
  assert.equal(result.pending.length, 0)
  assert.equal(result.findings.length, 2)
  assert.equal(result.posture?.orgRoles.length, 4)
  assert.equal(checkpoints.length, 10)
})

test('collectNpmInventory reaches complete state when all collected pages are complete and bound', async () => {
  const result = await collectNpmInventory({
    identity: async () => 'alice',
    now: () => 1_700_000_000_000,
    cursor: {
      account: 'alice',
      startedAt: 1_700_000_000_000,
      entries: [],
      pending: [
        { pageId: 'profile', account: 'alice' },
        { pageId: 'staged-packages', account: 'alice' },
      ],
    },
    transport: async req => ({
      state: 'ok',
      status: 200,
      principal: 'alice',
      context:
        req.pageId === 'profile' ? validProfileContext() : validStagedContext(),
    }),
  })

  assert.equal(result.state, 'complete')
  assert.equal(result.entries.length, 2)
  assert.deepEqual(result.findings, [])
  assert.equal(result.posture?.twoFactorMode, 'auth-and-writes')
})

test('collectNpmInventory returns auth and clears entries when identity is missing, invalid, or mismatches cursor', async () => {
  const noIdentity = await collectNpmInventory({
    identity: async () => undefined,
    now: () => 1_700_000_000_000,
    transport: async () => {
      throw new Error('should not be called')
    },
  })
  assert.equal(noIdentity.state, 'auth')
  assert.deepEqual(noIdentity.entries, [])
  assert.deepEqual(noIdentity.pending, [])
  assert.equal(noIdentity.posture, undefined)

  const selfIdentity = await collectNpmInventory({
    identity: async () => 'self',
    now: () => 1_700_000_000_000,
    transport: async () => {
      throw new Error('should not be called')
    },
  })
  assert.equal(selfIdentity.state, 'auth')

  const mismatchedCursor = await collectNpmInventory({
    identity: async () => 'alice',
    now: () => 1_700_000_000_000,
    cursor: {
      account: 'bob',
      startedAt: 1_700_000_000_000,
      entries: [],
      pending: [{ pageId: 'profile', account: 'bob' }],
    },
    transport: async () => {
      throw new Error('should not be called')
    },
  })
  assert.equal(mismatchedCursor.state, 'auth')
  assert.deepEqual(mismatchedCursor.entries, [])
  assert.deepEqual(mismatchedCursor.pending, [])
})

test('collectNpmInventory validates request authorization against page scope, principal, and org memberships', async () => {
  const disallowedCases: InventoryCursor[] = [
    {
      account: 'alice',
      startedAt: 1_700_000_000_000,
      entries: [],
      pending: [{ pageId: 'unknown-page', account: 'alice' }],
    },
    {
      account: 'alice',
      startedAt: 1_700_000_000_000,
      entries: [],
      pending: [{ pageId: 'profile', account: 'self' }],
    },
    {
      account: 'alice',
      startedAt: 1_700_000_000_000,
      entries: [],
      pending: [{ pageId: 'profile', account: 'bob' }],
    },
    {
      account: 'alice',
      startedAt: 1_700_000_000_000,
      entries: [],
      pending: [{ pageId: 'org-teams', account: 'acme' }],
    },
    {
      account: 'alice',
      startedAt: 1_700_000_000_000,
      entries: [
        {
          id: 'profile',
          account: 'alice',
          principal: 'alice',
          status: 200,
          url: 'https://www.npmjs.com/settings/alice/profile',
          recognized: true,
          complete: true,
          diagnostics: [],
          context: validProfileContext({
            memberships: {
              objects: [{ org: { name: 'other-org' }, role: 'owner' }],
              total: 1,
            },
          }),
        },
      ],
      pending: [{ pageId: 'org-teams', account: 'acme' }],
    },
  ]

  for (const cursor of disallowedCases) {
    const result = await collectNpmInventory({
      identity: async () => 'alice',
      now: () => 1_700_000_000_000,
      cursor,
      transport: async () => {
        throw new Error('disallowed request should not reach transport')
      },
    })
    assert.equal(result.state, 'error')
  }

  // Allowed org request via cursor also avoids re-queuing already visited orgs
  const visitedResult = await collectNpmInventory({
    identity: async () => 'alice',
    now: () => 1_700_000_000_000,
    cursor: {
      account: 'alice',
      startedAt: 1_700_000_000_000,
      entries: [
        {
          id: 'org-teams:acme',
          account: 'acme',
          principal: 'alice',
          status: 200,
          url: 'https://www.npmjs.com/settings/acme/teams',
          recognized: false,
          complete: false,
          diagnostics: ['unsupported-page-schema'],
          context: {},
        },
      ],
      pending: [{ pageId: 'profile', account: 'alice' }],
    },
    transport: async () => ({
      state: 'ok',
      status: 200,
      principal: 'alice',
      context: validProfileContext({
        memberships: {
          objects: [{ org: { name: 'acme' }, role: 'owner' }],
          total: 1,
        },
      }),
    }),
  })
  assert.equal(visitedResult.state, 'partial')
  assert.deepEqual(
    visitedResult.entries.map(entry => entry.id),
    ['org-teams:acme', 'profile'],
  )
  assert.equal(visitedResult.pending.length, 0)
})

test('collectNpmInventory replaces existing entry with same id and handles incomplete/unbound responses', async () => {
  const result = await collectNpmInventory({
    identity: async () => 'alice',
    now: () => 1_700_000_000_000,
    cursor: {
      account: 'alice',
      startedAt: 1_700_000_000_000,
      entries: [
        {
          id: 'profile',
          account: 'alice',
          principal: 'alice',
          status: 200,
          url: 'https://www.npmjs.com/settings/alice/profile',
          recognized: true,
          complete: true,
          diagnostics: [],
          context: validProfileContext(),
        },
      ],
      pending: [
        { pageId: 'profile', account: 'alice' },
        { pageId: 'staged-packages', account: 'alice' },
      ],
    },
    transport: async req => {
      if (req.pageId === 'profile') {
        return {
          state: 'ok',
          status: 200,
          principal: undefined,
          complete: false,
          context: validProfileContext(),
        }
      }
      return {
        state: 'ok',
        status: 200,
        principal: 'alice',
        recognized: false,
        context: validStagedContext(),
      }
    },
  })

  assert.equal(result.state, 'partial')
  assert.equal(result.entries.length, 2)
  const profileEntry = result.entries.find(entry => entry.id === 'profile')!
  assert.equal(profileEntry.complete, false)
  assert.ok(profileEntry.diagnostics.includes('source-projection-incomplete'))
  assert.ok(profileEntry.diagnostics.includes('identity-unbound'))
  assert.equal(result.posture, undefined)

  const stagedEntry = result.entries.find(
    entry => entry.id === 'staged-packages',
  )!
  assert.equal(stagedEntry.recognized, false)
  assert.equal(stagedEntry.complete, false)
  assert.ok(stagedEntry.diagnostics.includes('source-projection-incomplete'))
})

test('collectNpmInventory maps response states, mismatched principals, and bad HTTP statuses', async () => {
  const cases: Array<{
    response: InventoryResponse
    expectedState: string
  }> = [
    {
      response: { state: 'ok', status: 200, principal: 'bob', context: {} },
      expectedState: 'auth',
    },
    {
      response: { state: 'auth', status: 401, principal: 'alice' },
      expectedState: 'auth',
    },
    {
      response: { state: 'challenge', status: 403, principal: 'alice' },
      expectedState: 'challenge',
    },
    {
      response: { state: 'rate-limited', status: 429, principal: 'alice' },
      expectedState: 'rate-limited',
    },
    {
      response: { state: 'error', status: 500, principal: 'alice' },
      expectedState: 'error',
    },
    {
      response: { state: 'ok', status: 199, principal: 'alice', context: {} },
      expectedState: 'error',
    },
    {
      response: { state: 'ok', status: 300, principal: 'alice', context: {} },
      expectedState: 'error',
    },
    {
      response: { state: 'ok', status: 200.5, principal: 'alice', context: {} },
      expectedState: 'error',
    },
  ]

  for (const item of cases) {
    const result = await collectNpmInventory({
      identity: async () => 'alice',
      now: () => 1_700_000_000_000,
      cursor: {
        account: 'alice',
        startedAt: 1_700_000_000_000,
        entries: [],
        pending: [{ pageId: 'profile', account: 'alice' }],
      },
      transport: async () => item.response,
    })
    assert.equal(result.state, item.expectedState)
  }
})

test('collectNpmInventory handles mid-run identity change, bounds, cancellation, and thrown errors', async () => {
  // Mid-run identity change
  let identityCalls = 0
  const changedIdentity = await collectNpmInventory({
    identity: async () => {
      identityCalls += 1
      return identityCalls === 1 ? 'alice' : 'bob'
    },
    now: () => 1_700_000_000_000,
    cursor: {
      account: 'alice',
      startedAt: 1_700_000_000_000,
      entries: [],
      pending: [{ pageId: 'profile', account: 'alice' }],
    },
    transport: async () => ({
      state: 'ok',
      status: 200,
      principal: 'alice',
      context: validProfileContext(),
    }),
  })
  assert.equal(changedIdentity.state, 'auth')
  assert.deepEqual(changedIdentity.entries, [])

  // maxPages limit leaves remaining pending items and partial state
  const limitedPages = await collectNpmInventory({
    identity: async () => 'alice',
    now: () => 1_700_000_000_000,
    maxPages: 1,
    transport: async () => ({
      state: 'ok',
      status: 200,
      principal: 'alice',
      context: validProfileContext(),
    }),
  })
  assert.equal(limitedPages.state, 'partial')
  assert.equal(limitedPages.entries.length, 1)
  assert.equal(limitedPages.pending.length, 2)

  // maxDurationMs exceeded exits loop with partial state
  let nowCall = 0
  const expiredDuration = await collectNpmInventory({
    identity: async () => 'alice',
    maxDurationMs: 50,
    now: () => {
      nowCall += 1
      return nowCall === 1 ? 1000 : 2000
    },
    transport: async () => {
      throw new Error('should not be called after duration expires')
    },
  })
  assert.equal(expiredDuration.state, 'partial')
  assert.equal(expiredDuration.entries.length, 0)

  // Empty cursor stays partial (entries.length === 0)
  const emptyCursor = await collectNpmInventory({
    identity: async () => 'alice',
    now: () => 1_700_000_000_000,
    cursor: {
      account: 'alice',
      startedAt: 1_700_000_000_000,
      entries: [],
      pending: [],
    },
    transport: async () => {
      throw new Error('should not be called')
    },
  })
  assert.equal(emptyCursor.state, 'partial')

  // Cancelled before page fetch
  const cancelledBefore = await collectNpmInventory({
    identity: async () => 'alice',
    now: () => 1_700_000_000_000,
    cancelled: () => true,
    transport: async () => {
      throw new Error('should not be called when cancelled')
    },
  })
  assert.equal(cancelledBefore.state, 'cancelled')
  assert.deepEqual(cancelledBefore.entries, [])
  assert.deepEqual(cancelledBefore.pending, [])

  // Cancelled during transport
  let isCancelled = false
  const cancelledDuringTransport = await collectNpmInventory({
    identity: async () => 'alice',
    now: () => 1_700_000_000_000,
    cancelled: () => isCancelled,
    transport: async () => {
      isCancelled = true
      return {
        state: 'ok',
        status: 200,
        principal: 'alice',
        context: validProfileContext(),
      }
    },
  })
  assert.equal(cancelledDuringTransport.state, 'cancelled')
  assert.deepEqual(cancelledDuringTransport.entries, [])

  // Thrown error sets state to error
  const errored = await collectNpmInventory({
    identity: async () => 'alice',
    now: () => 1_700_000_000_000,
    transport: async () => {
      throw new Error('network down')
    },
  })
  assert.equal(errored.state, 'error')
})
