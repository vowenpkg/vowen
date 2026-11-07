/*
 * @file Session touched-path union shared by peer-path guards.
 */

import { readLedgerPaths } from './peer-paths-ledger.mts'
import { readTouchedPaths } from './peer-paths-transcript.mts'

/**
 * The session's touched-path set: transcript-derived authorship UNION the
 * same-turn ledger.
 */
export function readSessionTouchedPaths(
  transcriptPath: string | undefined,
): Set<string> {
  const touched = readTouchedPaths(transcriptPath)
  for (const p of readLedgerPaths(transcriptPath)) {
    touched.add(p)
  }
  return touched
}
