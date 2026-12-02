import { isDeepStrictEqual } from 'node:util'

import { validateSettingsContext } from '../../account-context-schema.mts'
import {
  OMITTED,
  redactContext,
  REDACTED,
  SETTINGS_PAGES,
} from '../inventory.mts'
import type { AccountInventory } from './read.mts'

export interface InventorySnapshotPage {
  context?: Record<string, unknown> | undefined
  id: string
  status: number
  validation: ReturnType<typeof validateSettingsContext>
}

export interface InventorySnapshot {
  account: string
  collectedAt: string
  pages: InventorySnapshotPage[]
  profileId: string
  version: 1
}

export interface InventoryPageChange {
  id: string
  state: 'changed' | 'unchanged' | 'unavailable'
}

function snapshotRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(
      'Invalid npm snapshot object. Use a version 1 inventory snapshot.',
    )
  }
  return value as Record<string, unknown>
}

export function parseInventorySnapshot(value: unknown): InventorySnapshot {
  const record = snapshotRecord(value)
  const { account, collectedAt, pages, profileId, version } = record
  if (
    version !== 1 ||
    typeof account !== 'string' ||
    !/^[a-z0-9][a-z0-9._-]*$/i.test(account) ||
    typeof collectedAt !== 'string' ||
    !Number.isFinite(Date.parse(collectedAt)) ||
    new Date(collectedAt).toISOString() !== collectedAt ||
    typeof profileId !== 'string' ||
    !/^[a-f0-9]{64}$/.test(profileId) ||
    !Array.isArray(pages)
  ) {
    throw new TypeError(
      'Invalid npm snapshot metadata. Use a version 1 inventory snapshot.',
    )
  }
  const ids = new Set<string>()
  const cleanPages = pages.map(page => parseSnapshotPage(page, ids))
  return {
    __proto__: null,
    account,
    collectedAt,
    pages: cleanPages.toSorted((left, right) =>
      left.id.localeCompare(right.id),
    ),
    profileId,
    version,
  } as InventorySnapshot
}

function snapshotPageIdValid(id: string): boolean {
  return SETTINGS_PAGES.some(page =>
    page.scope === 'user'
      ? id === page.id
      : id.startsWith(`${page.id}:`) &&
        /^[a-z0-9][a-z0-9._-]*$/i.test(id.slice(page.id.length + 1)),
  )
}

function parseSnapshotPage(
  value: unknown,
  ids: Set<string>,
): InventorySnapshotPage {
  const entry = snapshotRecord(value)
  const { id, status } = entry
  if (
    typeof id !== 'string' ||
    !snapshotPageIdValid(id) ||
    ids.has(id) ||
    typeof status !== 'number' ||
    !Number.isInteger(status) ||
    status < 0 ||
    status > 599
  ) {
    throw new TypeError(
      'Invalid npm snapshot page. Use unique settings page IDs and HTTP statuses.',
    )
  }
  ids.add(id)
  const context =
    entry['context'] === undefined
      ? undefined
      : snapshotRecord(redactContext(entry['context']))
  return {
    __proto__: null,
    context,
    id,
    status,
    validation: validateSettingsContext(id, context),
  } as InventorySnapshotPage
}

export function createInventorySnapshot(
  inventory: AccountInventory,
): InventorySnapshot {
  return parseInventorySnapshot({
    __proto__: null,
    account: inventory.account,
    collectedAt: inventory.collectedAt,
    pages: inventory.entries.map(entry => ({
      __proto__: null,
      context: entry.error ? undefined : entry.context,
      id: entry.id,
      status: entry.status,
    })),
    profileId: inventory.profileId,
    version: 1,
  })
}

function snapshotPageAvailable(
  page: InventorySnapshotPage | undefined,
): page is InventorySnapshotPage {
  return (
    page !== undefined &&
    page.status >= 200 &&
    page.status < 300 &&
    page.context !== undefined &&
    page.validation.ok &&
    !page.validation.unmodelled
  )
}

function snapshotComparisonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(entry =>
      entry === REDACTED || entry === OMITTED
        ? undefined
        : snapshotComparisonValue(entry),
    )
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, entry]) => entry !== REDACTED && entry !== OMITTED)
        .map(([key, entry]) => [key, snapshotComparisonValue(entry)]),
    )
  }
  return value
}

export function compareInventorySnapshots(
  beforeValue: unknown,
  afterValue: unknown,
): InventoryPageChange[] {
  const before = parseInventorySnapshot(beforeValue)
  const after = parseInventorySnapshot(afterValue)
  if (
    before.account !== after.account ||
    before.profileId !== after.profileId
  ) {
    throw new Error(
      'npm snapshot identities differ. Collect both snapshots with the same account and browser profile.',
    )
  }
  const previous = new Map(before.pages.map(page => [page.id, page]))
  const current = new Map(after.pages.map(page => [page.id, page]))
  return [...new Set([...previous.keys(), ...current.keys()])]
    .toSorted()
    .map(id => {
      const left = previous.get(id)
      const right = current.get(id)
      return {
        __proto__: null,
        id,
        state:
          !snapshotPageAvailable(left) || !snapshotPageAvailable(right)
            ? 'unavailable'
            : isDeepStrictEqual(
                  snapshotComparisonValue(left.context),
                  snapshotComparisonValue(right.context),
                )
              ? 'unchanged'
              : 'changed',
      } as InventoryPageChange
    })
}
