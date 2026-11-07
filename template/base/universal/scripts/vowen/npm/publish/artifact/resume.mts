import process from 'node:process'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'
import { readReservedNpmReleaseSource } from '../../../registry/npm/bump.mts'
import { resolveNpmWorkspaceLayout } from '../../../registry/npm/workspace.mts'
import { rootPath } from '../../../registry/shared.mts'
import { reserveNpmReleaseIdentity } from '../../../release/record/npm.mts'
import {
  ensureTag,
  verifyReservedTag,
} from '../../../release/pipeline/reconcile/run.mts'
import { prepareNpmArtifactProducer } from './producer.mts'
import type { PreparedNpmReleaseArtifact } from './prepare.mts'
import { validateNpmArtifactReceiptExpectation } from './receipt.mts'

export async function prepareReservedNpmArtifact(
  workflowPath: string,
): Promise<PreparedNpmReleaseArtifact> {
  if (getEnvValue('GITHUB_ACTIONS') !== 'true') {
    throw new Error(
      'Signed npm artifact production requires the release workflow.',
    )
  }
  const source = await readReservedNpmReleaseSource()
  const layout = resolveNpmWorkspaceLayout(rootPath)
  if (
    source.files.length !== 0 ||
    layout.kind !== 'single' ||
    !layout.subject ||
    layout.subject.version !== source.version ||
    layout.subject.private
  ) {
    throw new Error(
      'Signed npm artifacts require one unchanged reserved package.',
    )
  }
  const expected = {
    repository: getEnvValue('GITHUB_REPOSITORY') ?? '',
    sourceSha: source.sourceSha,
    workflowPath,
    packageName: layout.subject.name,
    packageVersion: source.version,
    appleTeamId: getEnvValue('APPLE_TEAM_ID') ?? '',
  }
  validateNpmArtifactReceiptExpectation({
    ...expected,
    runId: 1,
    runAttempt: 1,
  })
  await reserveNpmReleaseIdentity({
    registry: 'npm',
    name: expected.packageName,
    version: expected.packageVersion,
    sourceSha: expected.sourceSha,
  })
  if (
    !(await ensureTag(
      { version: source.version },
      { commit: source.sourceSha },
    )) ||
    !(await verifyReservedTag({ version: source.version }, source.sourceSha))
  ) {
    throw new Error('Signed npm artifact source tag could not be verified.')
  }
  return await prepareNpmArtifactProducer(expected, { cwd: rootPath })
}

export async function withVerifiedNpmArtifactBuild<T>(
  prepared: PreparedNpmReleaseArtifact | undefined,
  operation: () => Promise<T>,
): Promise<T> {
  if (!prepared) {
    return await operation()
  }
  const previous = getEnvValue('KEEL_VERIFIED_PUBLISH_BUILD_SHA')
  process.env['KEEL_VERIFIED_PUBLISH_BUILD_SHA'] = prepared.selected.sourceSha
  try {
    return await operation()
  } finally {
    if (previous === undefined) {
      delete process.env['KEEL_VERIFIED_PUBLISH_BUILD_SHA']
    } else {
      process.env['KEEL_VERIFIED_PUBLISH_BUILD_SHA'] = previous
    }
  }
}
