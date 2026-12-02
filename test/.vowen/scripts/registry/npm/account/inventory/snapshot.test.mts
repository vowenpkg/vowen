import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  OMITTED,
  REDACTED,
} from '../../../../../../../.vowen/scripts/registry/npm/account/inventory.mts'
import type { AccountInventory } from '../../../../../../../.vowen/scripts/registry/npm/account/inventory/read.mts'
import {
  compareInventorySnapshots,
  createInventorySnapshot,
  parseInventorySnapshot,
} from '../../../../../../../.vowen/scripts/registry/npm/account/inventory/snapshot.mts'

const VALID_PROFILE_ID = 'a'.repeat(64)
const VALID_COLLECTED_AT = '2026-01-01T00:00:00.000Z'

function makeSnapshotInput(overrides: Record<string, unknown> = {}) {
  return {
    account: 'octocat',
    collectedAt: VALID_COLLECTED_AT,
    pages: [
      {
        context: {
          auditLogEnabled: true,
          tfaEnabled: true,
        },
        id: 'profile',
        status: 200,
      },
    ],
    profileId: VALID_PROFILE_ID,
    version: 1,
    ...overrides,
  }
}

describe('registry/npm/account/inventory/snapshot', () => {
  describe('parseInventorySnapshot', () => {
    it('parses valid snapshots, sorts pages by id, and validates page schemas', () => {
      const parsed = parseInventorySnapshot(
        makeSnapshotInput({
          pages: [
            {
              context: {
                email: 'user@example.com',
                token: 'npm_123456789012345678901234567890123456',
              },
              id: 'staged-packages',
              status: 200,
            },
            {
              context: undefined,
              id: 'billing',
              status: 404,
            },
            {
              context: { auditLogEnabled: true },
              id: 'org-teams:acme_org.1',
              status: 200,
            },
            {
              context: { tfaEnabled: true },
              id: 'profile',
              status: 200,
            },
          ],
        }),
      )

      assert.equal(Object.getPrototypeOf(parsed), null)
      assert.equal(parsed.account, 'octocat')
      assert.equal(parsed.collectedAt, VALID_COLLECTED_AT)
      assert.equal(parsed.profileId, VALID_PROFILE_ID)
      assert.equal(parsed.version, 1)
      assert.deepEqual(
        parsed.pages.map(page => page.id),
        ['billing', 'org-teams:acme_org.1', 'profile', 'staged-packages'],
      )
      assert.equal(parsed.pages[0]?.context, undefined)
      assert.equal(parsed.pages[3]?.context?.['token'], REDACTED)
      assert.equal(parsed.pages[2]?.validation.ok, true)
      assert.equal(parsed.pages[2]?.validation.unmodelled, false)
    })

    it('rejects non-object snapshots and non-object pages', () => {
      for (const bad of [null, undefined, 'str', 42, []]) {
        assert.throws(() => parseInventorySnapshot(bad), {
          name: 'TypeError',
          message:
            'Invalid npm snapshot object. Use a version 1 inventory snapshot.',
        })
        assert.throws(
          () => parseInventorySnapshot(makeSnapshotInput({ pages: [bad] })),
          {
            name: 'TypeError',
            message:
              'Invalid npm snapshot object. Use a version 1 inventory snapshot.',
          },
        )
      }
    })

    it('rejects invalid snapshot metadata', () => {
      const badMetas = [
        { version: 2 },
        { version: '1' },
        { account: 123 },
        { account: '' },
        { account: '-bad' },
        { account: 'bad/name' },
        { collectedAt: 123 },
        { collectedAt: 'not-a-date' },
        { collectedAt: '2026-01-01T00:00:00Z' },
        { profileId: 123 },
        { profileId: 'a'.repeat(63) },
        { profileId: 'A'.repeat(64) },
        { pages: 'not-an-array' },
      ]
      for (const override of badMetas) {
        assert.throws(
          () => parseInventorySnapshot(makeSnapshotInput(override)),
          {
            name: 'TypeError',
            message:
              'Invalid npm snapshot metadata. Use a version 1 inventory snapshot.',
          },
        )
      }
    })

    it('rejects invalid, unknown, duplicate, or out-of-range snapshot pages', () => {
      const badPages: unknown[][] = [
        [{ id: 123, status: 200 }],
        [{ id: 'unknown-page', status: 200 }],
        [{ id: 'org-teams:', status: 200 }],
        [{ id: 'org-teams:-bad', status: 200 }],
        [{ id: 'profile:extra', status: 200 }],
        [
          { id: 'profile', status: 200 },
          { id: 'profile', status: 200 },
        ],
        [{ id: 'profile', status: '200' }],
        [{ id: 'profile', status: 200.5 }],
        [{ id: 'profile', status: -1 }],
        [{ id: 'profile', status: 600 }],
      ]
      for (const pages of badPages) {
        assert.throws(
          () => parseInventorySnapshot(makeSnapshotInput({ pages })),
          {
            name: 'TypeError',
            message:
              'Invalid npm snapshot page. Use unique settings page IDs and HTTP statuses.',
          },
        )
      }
    })

    it('rejects non-record page contexts after redaction', () => {
      for (const context of ['string', 42, null, ['array']]) {
        assert.throws(
          () =>
            parseInventorySnapshot(
              makeSnapshotInput({
                pages: [{ context, id: 'profile', status: 200 }],
              }),
            ),
          {
            name: 'TypeError',
            message:
              'Invalid npm snapshot object. Use a version 1 inventory snapshot.',
          },
        )
      }
    })
  })

  describe('createInventorySnapshot', () => {
    it('creates a normalized snapshot and drops context when entry has an error', () => {
      const inventory: AccountInventory = {
        account: 'octocat',
        collectedAt: VALID_COLLECTED_AT,
        entries: [
          {
            __proto__: null,
            context: { auditLogEnabled: true, secret: 'should-drop' },
            error: 'HTTP 500',
            id: 'billing',
            status: 500,
            url: 'https://www.npmjs.com/settings/octocat/billing',
          },
          {
            __proto__: null,
            context: { auditLogEnabled: true, tfaEnabled: true },
            id: 'profile',
            status: 200,
            url: 'https://www.npmjs.com/settings/octocat/profile',
          },
        ],
        findings: [],
        posture: undefined,
        profileId: VALID_PROFILE_ID,
      }

      const snapshot = createInventorySnapshot(inventory)
      assert.equal(snapshot.version, 1)
      assert.equal(snapshot.pages.length, 2)
      assert.equal(snapshot.pages[0]?.id, 'billing')
      assert.equal(snapshot.pages[0]?.context, undefined)
      assert.equal(snapshot.pages[1]?.id, 'profile')
      assert.deepEqual(snapshot.pages[1]?.context, {
        __proto__: null,
        auditLogEnabled: true,
        tfaEnabled: true,
      })
    })
  })

  describe('compareInventorySnapshots', () => {
    it('throws when account or profileId differs between snapshots', () => {
      const base = makeSnapshotInput()
      assert.throws(
        () =>
          compareInventorySnapshots(
            base,
            makeSnapshotInput({ account: 'other-user' }),
          ),
        /npm snapshot identities differ/u,
      )
      assert.throws(
        () =>
          compareInventorySnapshots(
            base,
            makeSnapshotInput({ profileId: 'b'.repeat(64) }),
          ),
        /npm snapshot identities differ/u,
      )
    })

    it('reports unchanged, changed, and unavailable states across edge cases', () => {
      const before = makeSnapshotInput({
        pages: [
          {
            context: {
              auditLogEnabled: true,
              items: ['keep', REDACTED, { secret: OMITTED, value: 1 }],
              secretKey: REDACTED,
            },
            id: 'profile',
            status: 200,
          },
          {
            context: { email: 'before@example.com' },
            id: 'billing',
            status: 200,
          },
          {
            context: { email: 'only-before@example.com' },
            id: 'staged-packages',
            status: 200,
          },
          {
            context: { email: 'err@example.com' },
            id: 'org-teams:err-status',
            status: 500,
          },
          {
            context: undefined,
            id: 'org-teams:no-ctx',
            status: 200,
          },
          {
            context: { auditLogEnabled: 'not-a-boolean' },
            id: 'org-teams:bad-schema',
            status: 200,
          },
        ],
      })

      const after = makeSnapshotInput({
        pages: [
          {
            context: {
              auditLogEnabled: true,
              items: ['keep', OMITTED, { value: 1 }],
              otherSecret: OMITTED,
            },
            id: 'profile',
            status: 200,
          },
          {
            context: { email: 'after@example.com' },
            id: 'billing',
            status: 200,
          },
          {
            context: { email: 'only-after@example.com' },
            id: 'org-teams:only-after',
            status: 200,
          },
          {
            context: { email: 'err@example.com' },
            id: 'org-teams:err-status',
            status: 200,
          },
          {
            context: { email: 'now-has-ctx@example.com' },
            id: 'org-teams:no-ctx',
            status: 200,
          },
          {
            context: { auditLogEnabled: true },
            id: 'org-teams:bad-schema',
            status: 200,
          },
        ],
      })

      const changes = compareInventorySnapshots(before, after)
      assert.deepEqual(
        changes.map(entry => ({ id: entry.id, state: entry.state })),
        [
          { id: 'billing', state: 'changed' },
          { id: 'org-teams:bad-schema', state: 'unavailable' },
          { id: 'org-teams:err-status', state: 'unavailable' },
          { id: 'org-teams:no-ctx', state: 'unavailable' },
          { id: 'org-teams:only-after', state: 'unavailable' },
          { id: 'profile', state: 'unchanged' },
          { id: 'staged-packages', state: 'unavailable' },
        ],
      )
    })

    it('marks pages with status < 200 as unavailable', () => {
      const before = makeSnapshotInput({
        pages: [{ context: {}, id: 'billing', status: 199 }],
      })
      const after = makeSnapshotInput({
        pages: [{ context: {}, id: 'billing', status: 200 }],
      })
      assert.deepEqual(
        compareInventorySnapshots(before, after).map(entry => ({
          id: entry.id,
          state: entry.state,
        })),
        [{ id: 'billing', state: 'unavailable' }],
      )
    })
  })
})
