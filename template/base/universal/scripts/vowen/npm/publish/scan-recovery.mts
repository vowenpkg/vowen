import crypto from 'node:crypto'
import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import type { runCapture } from '../../registry/shared.mts'
import { writeNpmPublishJournal } from './journal.mts'
import type { NpmPublishJournal } from './journal.mts'
import { NPM_SCAN_MAX_RERUNS } from './retry-state.mts'

export function matchesPriorNpmScanRun(
  value: unknown,
  journal: NpmPublishJournal,
): value is Record<string, unknown> {
  return (
    isPlainObject(value) &&
    value['id'] === journal.scanRunId &&
    value['display_title'] === `publish: npm (${journal.scanCoordinatorId})` &&
    value['event'] === 'workflow_dispatch' &&
    typeof value['path'] === 'string' &&
    value['path'].split('@', 1)[0] === '.github/workflows/publish-npm.yml' &&
    isPlainObject(value['repository']) &&
    value['repository']['full_name'] === journal.repository &&
    isPlainObject(value['head_repository']) &&
    value['head_repository']['full_name'] === journal.repository
  )
}

export async function resetFailedNpmScanRun(
  journal: NpmPublishJournal,
  capture: typeof runCapture,
  cwd: string,
): Promise<NpmPublishJournal> {
  if (!journal.scanRunId || journal.approved || journal.published) {
    return journal
  }
  const endpoint = `repos/${journal.repository}/actions/runs/${journal.scanRunId}`
  const result = await capture('gh', ['api', endpoint], cwd)
  if (result.code !== 0) {
    throw new Error('Could not inspect the prior staged-byte scan run.')
  }
  const run: unknown = JSON.parse(result.stdout)
  if (!matchesPriorNpmScanRun(run, journal)) {
    throw new Error(
      'Prior staged-byte scan run identity differs from its journal.',
    )
  }
  if (
    run['status'] !== 'completed' ||
    !['failure', 'startup_failure', 'timed_out'].includes(
      String(run['conclusion']),
    )
  ) {
    return journal
  }
  if (
    journal.scanRerunIntent ||
    (journal.scanRerunCount ?? 0) >= NPM_SCAN_MAX_RERUNS
  ) {
    throw new Error(
      'Scan recovery is pending or exhausted; inspect the existing run before retrying.',
    )
  }
  // A receipt can contain a policy rejection. Its result requires review, never automatic replacement.
  if (await hasPriorNpmScanArtifacts(endpoint, capture, cwd)) {
    return journal
  }
  const next: NpmPublishJournal = {
    ...journal,
    scanBaselineRunIds: [
      ...new Set([...(journal.scanBaselineRunIds ?? []), journal.scanRunId]),
    ],
    scanCoordinatorId: crypto.randomUUID(),
    scanPolicyAlertCount: undefined,
    scanPublishRunId: undefined,
    scanRerunCount: (journal.scanRerunCount ?? 0) + 1,
    scanRunAttempt: undefined,
    scanRunId: undefined,
    scanSpecHash: undefined,
  }
  writeNpmPublishJournal(cwd, next)
  return next
}

export async function hasPriorNpmScanArtifacts(
  endpoint: string,
  capture: typeof runCapture,
  cwd: string,
): Promise<boolean> {
  const artifactsResult = await capture(
    'gh',
    ['api', `${endpoint}/artifacts?per_page=100`],
    cwd,
  )
  if (artifactsResult.code !== 0) {
    throw new Error('Could not inspect prior staged-byte scan artifacts.')
  }
  const artifacts: unknown = JSON.parse(artifactsResult.stdout)
  if (
    !isPlainObject(artifacts) ||
    !Array.isArray(artifacts['artifacts']) ||
    artifacts['total_count'] !== artifacts['artifacts'].length
  ) {
    throw new Error('Prior staged-byte scan artifact listing is incomplete.')
  }
  return artifacts['artifacts'].length > 0
}
