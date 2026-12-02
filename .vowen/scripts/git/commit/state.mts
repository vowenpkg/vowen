import { openVowenState } from '../../state/db.mts'
import type { DeliveryPrRoute } from '../../github/pr/run.mts'

export interface DeliveryRecord {
  id: string
  repoRoot: string
  commonDir: string
  message: string
  paths: string[]
  initialHead: string
  candidate?: string | undefined
  committedSha?: string | undefined
  committedTree?: string | undefined
  landedSha?: string | undefined
  preparedLandingBase?: string | undefined
  protectionsRestored?: boolean | undefined
  pushAttempts?: number | undefined
  verification: 'unknown' | 'passed'
  qualityFollowup?:
    | {
        sha: string
        status: 'awaiting-delivery' | 'pending'
        trigger: 'push'
        checks: readonly ['lint', 'types', 'tests']
      }
    | undefined
  cleanup: 'pending'
  route: DeliveryPrRoute
  phase: string
  timings: Record<string, number>
  error?: string | undefined
  url?: string | undefined
  delivered: boolean
}

export function readDeliveryRecord(id: string): DeliveryRecord {
  const row = openVowenState()
    .prepare('SELECT record_json FROM local_delivery WHERE id = ?')
    .get(id)
  if (!row || typeof row['record_json'] !== 'string') {
    throw new Error(
      'Delivery record not found. Fix: use the ID returned by git:commit.',
    )
  }
  const record = JSON.parse(row['record_json']) as DeliveryRecord
  if (
    !record ||
    record.id !== id ||
    !Array.isArray(record.paths) ||
    !record.repoRoot ||
    !record.route ||
    !record.timings
  ) {
    throw new Error(
      'Invalid delivery record. Fix: inspect the recorded delivery before retrying.',
    )
  }
  return record
}

export function writeDeliveryRecord(record: DeliveryRecord): void {
  openVowenState()
    .prepare(
      'INSERT INTO local_delivery (id, record_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET record_json = excluded.record_json, updated_at = excluded.updated_at',
    )
    .run(record.id, JSON.stringify(record), Date.now())
}
