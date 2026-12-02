import { getDeveloperIdTeamId } from '../../registry/apple/identity.mts'
import { rootPath } from '../../registry/shared.mts'
import { npmReleaseRecordStore } from '../../release/record/npm.mts'
import type { ReleaseRecordSnapshot } from '../../release/record/github.mts'
import {
  assertReleaseIdentity,
  parseReleaseRecord,
} from '../../release/record/model.mts'
import type { ReleaseIdentity } from '../../release/record/model.mts'
import { parseReleaseArtifactProducer } from '../../release/record/producer.mts'
import { readNpmReleaseArtifactWorkflow } from '../publish/artifact/config.mts'
import { prepareNpmReleaseArtifact } from '../publish/artifact/prepare.mts'
import type { PreparedNpmReleaseArtifact } from '../publish/artifact/prepare.mts'
import { validateNpmArtifactReceiptExpectation } from '../publish/artifact/receipt.mts'
import type { NpmArtifactSelectionExpectation } from '../publish/artifact/select.mts'
import { readNpmReleaseArtifact } from '../publish/artifact/verify.mts'
import type { ScanCiConfig } from './staged.mts'

export interface PrepareNpmScanArtifactFallbackOptions {
  cwd?: string | undefined
  appleTeamId?: string | undefined
  readWorkflow?: typeof readNpmReleaseArtifactWorkflow | undefined
  readRecord?:
    | ((
        identity: ReleaseIdentity,
      ) => Promise<ReleaseRecordSnapshot | undefined>)
    | undefined
  readArtifact?: typeof readNpmReleaseArtifact | undefined
  prepare?: typeof prepareNpmReleaseArtifact | undefined
}

function scanReleaseIdentity(config: ScanCiConfig): ReleaseIdentity {
  return {
    registry: 'npm',
    name: config.packageName,
    version: config.packageVersion,
    sourceSha: config.sourceSha,
  }
}

function positiveSafeNumber(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) > 0
}

function scanSelection(
  config: ScanCiConfig,
  workflowPath: string,
  appleTeamId: string,
  producer: unknown,
): NpmArtifactSelectionExpectation & {
  artifactId: number
  runAttempt: number
} {
  const parsed = parseReleaseArtifactProducer(producer)
  if (
    parsed === undefined ||
    parsed.workflowPath !== workflowPath ||
    !positiveSafeNumber(parsed.runId) ||
    !positiveSafeNumber(parsed.qualificationRunAttempt) ||
    !positiveSafeNumber(parsed.artifactId) ||
    !positiveSafeNumber(parsed.runAttempt)
  ) {
    throw new Error(
      'Recorded signed npm artifact is incomplete or uses another workflow.',
    )
  }
  const selected = {
    __proto__: null,
    repository: config.repository,
    sourceSha: config.sourceSha,
    workflowPath,
    runId: parsed.runId,
    qualificationRunAttempt: parsed.qualificationRunAttempt,
    artifactId: parsed.artifactId,
    runAttempt: parsed.runAttempt,
    packageName: config.packageName,
    packageVersion: config.packageVersion,
    appleTeamId,
  }
  validateNpmArtifactReceiptExpectation(selected)
  return selected
}

function assertSameScanSelection(
  actual: NpmArtifactSelectionExpectation,
  expected: NpmArtifactSelectionExpectation & {
    artifactId: number
    runAttempt: number
  },
): void {
  if (
    actual.repository !== expected.repository ||
    actual.sourceSha !== expected.sourceSha ||
    actual.workflowPath !== expected.workflowPath ||
    actual.runId !== expected.runId ||
    actual.qualificationRunAttempt !== expected.qualificationRunAttempt ||
    actual.packageName !== expected.packageName ||
    actual.packageVersion !== expected.packageVersion ||
    actual.appleTeamId !== expected.appleTeamId
  ) {
    throw new Error('Recorded signed npm artifact identity changed.')
  }
}

async function readScanReleaseRecord(
  identity: ReleaseIdentity,
): Promise<ReleaseRecordSnapshot | undefined> {
  return await (await npmReleaseRecordStore()).read(identity)
}

export async function prepareNpmScanArtifactFallback(
  config: ScanCiConfig,
  options?: PrepareNpmScanArtifactFallbackOptions | undefined,
): Promise<PreparedNpmReleaseArtifact | undefined> {
  const normalizedOptions = { __proto__: null, ...options }
  const workflowPath = (
    normalizedOptions.readWorkflow ?? readNpmReleaseArtifactWorkflow
  )(normalizedOptions.cwd ?? rootPath)
  if (workflowPath === undefined) {
    return undefined
  }

  const identity = scanReleaseIdentity(config)
  const snapshot = await (
    normalizedOptions.readRecord ?? readScanReleaseRecord
  )(identity)
  if (!snapshot) {
    throw new Error(
      'Recorded signed npm artifact is required for scan fallback.',
    )
  }
  const record = parseReleaseRecord(snapshot.record)
  assertReleaseIdentity(record, identity)
  if (
    record.integrity !== `sha1-${config.stageSha1}` ||
    (record.stageId !== undefined && record.stageId !== config.stageId)
  ) {
    throw new Error(
      'Recorded signed npm artifact does not match the staged package identity.',
    )
  }

  const appleTeamId = normalizedOptions.appleTeamId ?? getDeveloperIdTeamId()
  const selected = scanSelection(
    config,
    workflowPath,
    appleTeamId,
    record.artifactProducer,
  )
  const readArtifact = normalizedOptions.readArtifact ?? readNpmReleaseArtifact
  const prepare = normalizedOptions.prepare ?? prepareNpmReleaseArtifact
  return await prepare(
    {
      repository: selected.repository,
      sourceSha: selected.sourceSha,
      workflowPath: selected.workflowPath,
      runId: selected.runId,
      qualificationRunAttempt: selected.qualificationRunAttempt,
      packageName: selected.packageName,
      packageVersion: selected.packageVersion,
      appleTeamId: selected.appleTeamId,
    },
    {
      selectArtifact: async selectionExpected => {
        assertSameScanSelection(selectionExpected, selected)
        const artifact = await readArtifact(selected)
        return { __proto__: null, selected, artifact }
      },
    },
  )
}
