import crypto from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { safeDeleteSync } from '@fleet/lib-stable/fs/safe'
import type { NpmStageUploadEvidence } from '../../../../registry/npm/shared.mts'
import {
  isNpmStageFollowupContext,
  isNpmStageFollowupStageEvidence,
  isNpmStageReleaseArtifactIdentity,
  NPM_STAGE_FOLLOWUP_ARTIFACT,
} from './identity.mts'
import type {
  NpmStageFollowupArtifact,
  NpmStageFollowupStageEvidence,
  NpmStageReleaseArtifactIdentity,
} from './identity.mts'

export function followupPath(cwd: string, filename: string): string {
  return path.join(cwd, '.cache', 'keel', 'npm-publish', filename)
}

export function writeNpmStageFollowupArtifact(config: {
  cwd: string
  repository: string
  defaultBranch: string
  publishRunId: number
  publishRunAttempt: number
  taskName: string
  sourceSha: string
  stages: readonly NpmStageFollowupStageEvidence[]
}): NpmStageFollowupArtifact {
  if (!isNpmStageFollowupContext(config) || config.stages.length === 0) {
    throw new Error('Invalid npm stage artifact identity.')
  }
  const stages = config.stages.map(stage => {
    if (!isNpmStageFollowupStageEvidence(stage)) {
      throw new Error('Invalid exact npm stage upload evidence.')
    }
    return stage
  })
  const artifact: NpmStageFollowupArtifact = {
    schemaVersion: 1,
    status: 'uploaded',
    repository: config.repository,
    defaultBranch: config.defaultBranch,
    publishRunId: config.publishRunId,
    publishRunAttempt: config.publishRunAttempt,
    taskName: config.taskName,
    sourceSha: config.sourceSha,
    stages,
  }
  parseNpmStageFollowupArtifact(artifact)
  writeJson(config.cwd, NPM_STAGE_FOLLOWUP_ARTIFACT, artifact)
  return artifact
}

function writeJson(cwd: string, filename: string, value: unknown): void {
  const file = followupPath(cwd, filename)
  const directory = path.dirname(file)
  mkdirSync(directory, { recursive: true })
  const temporary = path.join(
    directory,
    `stage-followup.${crypto.randomUUID()}.tmp`,
  )
  try {
    writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, {
      mode: 0o600,
      flag: 'wx',
    })
    renameSync(temporary, file)
  } finally {
    safeDeleteSync(temporary)
  }
}

export function readNpmStageFollowupArtifact(
  cwd: string,
): NpmStageFollowupArtifact {
  const file = followupPath(cwd, NPM_STAGE_FOLLOWUP_ARTIFACT)
  const value: unknown = JSON.parse(readFileSync(file, 'utf8'))
  return parseNpmStageFollowupArtifact(value)
}

export function parseNpmStageFollowupArtifact(
  value: unknown,
): NpmStageFollowupArtifact {
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value) ||
    (value as Record<string, unknown>)['schemaVersion'] !== 1 ||
    (value as Record<string, unknown>)['status'] !== 'uploaded' ||
    !Array.isArray((value as Record<string, unknown>)['stages'])
  ) {
    throw new Error('Staged upload evidence artifact is malformed.')
  }
  if (!isNpmStageFollowupContext(value)) {
    throw new Error('Staged upload evidence artifact identity is invalid.')
  }
  const artifact = value as NpmStageFollowupArtifact
  if (artifact.stages.length === 0) {
    throw new Error('Staged upload evidence is empty.')
  }
  const stageIds = new Set<string>()
  const packageNames = new Set<string>()
  for (const stage of artifact.stages) {
    if (!isNpmStageFollowupStageEvidence(stage)) {
      throw new Error('Staged upload evidence is invalid.')
    }
    if (
      stageIds.has(stage.stageId.toLowerCase()) ||
      packageNames.has(stage.name)
    ) {
      throw new Error(
        'Staged upload evidence contains a duplicate stage or package.',
      )
    }
    stageIds.add(stage.stageId.toLowerCase())
    packageNames.add(stage.name)
  }
  return artifact
}

export function createNpmStageEvidenceRecorder(config: {
  cwd: string
  dryRun: boolean
  env: NodeJS.ProcessEnv
  sourceSha: string | undefined
  releaseArtifact?: NpmStageReleaseArtifactIdentity | undefined
}): ((stage: NpmStageUploadEvidence) => void) | undefined {
  if (config.dryRun || config.env['GITHUB_ACTIONS'] !== 'true') {
    return undefined
  }
  let releaseArtifact: NpmStageReleaseArtifactIdentity | undefined
  if (Object.hasOwn(config, 'releaseArtifact')) {
    if (!isNpmStageReleaseArtifactIdentity(config.releaseArtifact)) {
      throw new Error('Invalid selected npm release artifact identity.')
    }
    releaseArtifact = {
      artifactId: config.releaseArtifact.artifactId,
      runId: config.releaseArtifact.runId,
      runAttempt: config.releaseArtifact.runAttempt,
      qualificationRunAttempt: config.releaseArtifact.qualificationRunAttempt,
    }
  }
  const context = {
    repository: config.env['GITHUB_REPOSITORY'],
    defaultBranch: config.env['DEFAULT_BRANCH'],
    publishRunId: Number(config.env['GITHUB_RUN_ID']),
    publishRunAttempt: Number(config.env['GITHUB_RUN_ATTEMPT']),
    taskName: config.env['PUBLISH_TASK_NAME'],
    sourceSha: config.sourceSha,
  }
  if (
    !isNpmStageFollowupContext(context) ||
    config.env['GITHUB_REF'] !== `refs/heads/${context.defaultBranch}`
  ) {
    throw new Error(
      'Invalid npm upload context. Where: publish workflow before upload. Saw incomplete release identity; wanted repository, default branch, task, run, attempt, and signed source. Fix: dispatch the configured publish workflow from its default branch.',
    )
  }
  if (existsSync(followupPath(config.cwd, NPM_STAGE_FOLLOWUP_ARTIFACT))) {
    throw new Error(
      'Staged upload evidence already exists. Where: publish workflow before upload. Saw a prior upload; wanted a fresh reservation. Fix: continue the recorded stage without another upload.',
    )
  }
  const stages: NpmStageFollowupStageEvidence[] = []
  return stage => {
    const recordedStage =
      releaseArtifact === undefined ? stage : { ...stage, releaseArtifact }
    const next = [...stages, recordedStage]
    writeNpmStageFollowupArtifact({
      ...context,
      cwd: config.cwd,
      stages: next,
    })
    stages.push(recordedStage)
  }
}
