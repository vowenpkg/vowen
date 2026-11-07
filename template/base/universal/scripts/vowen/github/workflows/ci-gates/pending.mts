import path from 'node:path'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { openKeelState } from '../../../state/db.mts'

export function persistAdminPushCiReceipt(
  repoRoot: string,
  sha: string,
  branch: string,
): void {
  if (!/^(?:[a-f\d]{40}|[a-f\d]{64})$/iu.test(sha) || !branch) {
    throw new Error('Pending CI receipt requires a full commit ID and branch.')
  }
  const db = openKeelState()
  db.exec(`CREATE TABLE IF NOT EXISTS pending_push_green_queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    repo TEXT NOT NULL,
    sha TEXT NOT NULL,
    branch TEXT NOT NULL,
    delivery TEXT NOT NULL DEFAULT 'delivered',
    protections_restored INTEGER DEFAULT 1,
    verification_policy TEXT NOT NULL DEFAULT 'focused-tests',
    UNIQUE (repo, sha, branch)
  )`)
  const repo = normalizePath(path.resolve(repoRoot))
  db.prepare(`DELETE FROM pending_push_green_queue
    WHERE repo = ? AND branch = ? AND delivery = 'delivered'
      AND protections_restored = 1 AND sha <> ?`).run(repo, branch, sha)
  db.prepare(`INSERT INTO pending_push_green_queue
    (repo, sha, branch, delivery, protections_restored, verification_policy)
    VALUES (?, ?, ?, 'delivered', 1, 'focused-tests')
    ON CONFLICT(repo, sha, branch) DO UPDATE SET
      delivery = 'delivered',
      protections_restored = 1,
      verification_policy = 'focused-tests'`).run(repo, sha, branch)
}
