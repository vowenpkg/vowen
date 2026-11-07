#!/usr/bin/env node

import crypto from 'node:crypto'
import { appendFileSync, mkdtempSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { getEnvValue } from '@fleet/lib-stable/env/rewire'
import { safeDeleteSync } from '@fleet/lib-stable/fs/safe'
import { sleep } from '@fleet/lib-stable/promises/timers'
import { spawn } from '@fleet/lib-stable/process/spawn/child'

import {
  downloadGithubDispatchApi,
  requestGithubDispatchApi,
} from '../../registry/github-dispatch.mts'
import { getScriptArgs, getScriptLogger } from '../../process/script-output.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import {
  GITHUB_RELEASE_ASSET_ARTIFACT,
  GITHUB_RELEASE_ASSET_MAX_ARCHIVE_BYTES,
  githubReleaseAssetArchiveTag,
  parseGithubReleaseAssetArchive,
  stageGithubReleaseAssets,
  verifyGithubReleaseAssetMetadata,
  verifyGithubReleaseAssetRun,
  writeGithubReleaseAssetFiles,
} from './asset-protocol.mts'

import type { ScriptMeta } from '../../process/main/run.mts'

const logger = getScriptLogger()
const RELEASE_ASSET_WAIT_MS = 2_700_000

interface GithubReleaseAssetMatch {
  runId: number
  runAttempt: number
  archive: Buffer
}

function releaseAssetRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

async function githubAssetApiJson(endpoint: string): Promise<unknown> {
  return JSON.parse(
    (await requestGithubDispatchApi(endpoint)).toString('utf8'),
  ) as unknown
}

async function githubAssetApiBytes(endpoint: string): Promise<Buffer> {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'release-download-'))
  const destination = path.join(directory, 'artifact.zip')
  try {
    await downloadGithubDispatchApi(
      endpoint,
      destination,
      GITHUB_RELEASE_ASSET_MAX_ARCHIVE_BYTES,
      { timeoutMs: 1_800_000 },
    )
    return readFileSync(destination)
  } finally {
    safeDeleteSync(directory)
  }
}

function releaseAssetDeadlineError(config: {
  repository: string
  workflow: string
  tag: string
  sha: string
}): Error {
  return new Error(
    `GitHub release asset deadline expired. Where: https://github.com/${config.repository}/actions/workflows/${config.workflow}. Saw no unique successful ${GITHUB_RELEASE_ASSET_ARTIFACT} artifact at ${config.sha}; wanted the configured producer before the release deadline. Fix: inspect the producer workflow and rerun the release.`,
  )
}

async function readGithubReleaseAssetMatch(config: {
  rawRun: unknown
  repository: string
  workflow: string
  tag: string
  sha: string
  apiJson: (endpoint: string) => Promise<unknown>
  apiBytes: (endpoint: string) => Promise<Buffer>
}): Promise<
  | { match: GithubReleaseAssetMatch; failedConclusion?: never | undefined }
  | { match?: never | undefined; failedConclusion?: string | undefined }
> {
  const run = verifyGithubReleaseAssetRun(config.rawRun, config)
  if (run.status !== 'completed') {
    return {}
  }
  if (run.conclusion !== 'success') {
    return { failedConclusion: run.conclusion ?? 'no conclusion' }
  }
  const artifactListing = releaseAssetRecord(
    await config.apiJson(
      `repos/${config.repository}/actions/runs/${run.id}/artifacts?per_page=100`,
    ),
  )
  const artifacts = Array.isArray(artifactListing['artifacts'])
    ? artifactListing['artifacts'].filter(
        artifact =>
          releaseAssetRecord(artifact)['name'] ===
          GITHUB_RELEASE_ASSET_ARTIFACT,
      )
    : []
  if (artifacts.length === 0) {
    return {}
  }
  if (artifacts.length !== 1) {
    throw new Error(
      `GitHub release asset verification failed. Where: run ${run.id}. Saw ${artifacts.length} artifacts named ${GITHUB_RELEASE_ASSET_ARTIFACT}; wanted exactly one. Fix: upload the handoff once from the final producer job.`,
    )
  }
  const artifact = releaseAssetRecord(artifacts[0])
  const metadata = verifyGithubReleaseAssetMetadata(artifact, run.id)
  const archive = await config.apiBytes(
    `repos/${config.repository}/actions/artifacts/${metadata.id}/zip`,
  )
  if (archive.length > GITHUB_RELEASE_ASSET_MAX_ARCHIVE_BYTES) {
    throw new Error('GitHub release asset archive exceeds the keel limit.')
  }
  if (
    metadata.digest !==
    `sha256:${crypto.createHash('sha256').update(archive).digest('hex')}`
  ) {
    throw new Error(
      `GitHub release asset verification failed. Where: artifact ${metadata.id}. Saw bytes that do not match the artifact-service digest; wanted the exact finalized archive. Fix: rerun the producer workflow.`,
    )
  }
  const archiveTag = githubReleaseAssetArchiveTag(archive, {
    repository: config.repository,
    workflow: config.workflow,
    sha: config.sha,
    runId: run.id,
    runAttempt: run.runAttempt,
  })
  if (archiveTag !== config.tag) {
    return {}
  }
  return {
    match: { runId: run.id, runAttempt: run.runAttempt, archive },
  }
}

export async function collectGithubReleaseAssets(config: {
  repository: string
  workflow: string
  tag: string
  sha: string
  destinationRoot: string
  deadlineMs?: number | undefined
  apiJson?: ((endpoint: string) => Promise<unknown>) | undefined
  apiBytes?: ((endpoint: string) => Promise<Buffer>) | undefined
  wait?: ((milliseconds: number) => Promise<void>) | undefined
}): Promise<string[]> {
  const deadlineMs = config.deadlineMs ?? Date.now() + RELEASE_ASSET_WAIT_MS
  const apiJson = config.apiJson ?? githubAssetApiJson
  const apiBytes = config.apiBytes ?? githubAssetApiBytes
  const wait = config.wait ?? sleep
  const workflow = encodeURIComponent(config.workflow)
  const query = new URLSearchParams({
    event: 'push',
    head_sha: config.sha,
    per_page: '100',
  })
  while (Date.now() < deadlineMs) {
    const listing = releaseAssetRecord(
      await apiJson(
        `repos/${config.repository}/actions/workflows/${workflow}/runs?${query.toString()}`,
      ),
    )
    const rawRuns = listing['workflow_runs']
    if (!Array.isArray(rawRuns)) {
      throw releaseAssetDeadlineError(config)
    }
    const matches: GithubReleaseAssetMatch[] = []
    let failedConclusion: string | undefined
    for (const rawRun of rawRuns) {
      const result = await readGithubReleaseAssetMatch({
        rawRun,
        repository: config.repository,
        workflow: config.workflow,
        tag: config.tag,
        sha: config.sha,
        apiJson,
        apiBytes,
      })
      if (result.match !== undefined) {
        matches.push(result.match)
      }
      if (result.failedConclusion !== undefined) {
        failedConclusion = result.failedConclusion
      }
    }
    if (matches.length > 1) {
      throw new Error(
        `GitHub release asset verification failed. Where: ${config.workflow}. Saw multiple successful artifacts at ${config.sha}; wanted one exact producer run. Fix: remove the duplicate run before retrying the release.`,
      )
    }
    const match = matches[0]
    if (match !== undefined) {
      const verified = parseGithubReleaseAssetArchive(match.archive, {
        repository: config.repository,
        workflow: config.workflow,
        tag: config.tag,
        sha: config.sha,
        runId: match.runId,
        runAttempt: match.runAttempt,
      })
      const destination = mkdtempSync(
        path.join(config.destinationRoot, 'github-release-assets-'),
      )
      return writeGithubReleaseAssetFiles({
        destination,
        files: verified.files,
        manifest: verified.manifest,
      })
    }
    if (failedConclusion !== undefined && rawRuns.length === 1) {
      throw new Error(
        `GitHub release asset producer failed. Where: ${config.workflow} at ${config.sha}. Saw ${failedConclusion}; wanted success. Fix: inspect the producer run and rerun the release.`,
      )
    }
    await wait(Math.max(0, Math.min(15_000, deadlineMs - Date.now())))
  }
  throw releaseAssetDeadlineError(config)
}

async function gitRevision(): Promise<string> {
  return (
    await spawn('git', ['rev-parse', '--verify', 'HEAD^{commit}'], {
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 60_000,
    })
  ).stdout.trim()
}

function requiredEnv(name: string): string {
  const value = getEnvValue(name)
  if (!value) {
    throw new Error(
      `GitHub release asset input is missing. Where: ${name}. Saw an empty value; wanted workflow-owned release metadata. Fix: run through the keel GitHub release asset action.`,
    )
  }
  return value
}

function parseWorkflowRef(value: string): string {
  // Capture one lowercase `.github/workflows/<name>.yml` path before its `@ref` suffix.
  const match =
    /\/((?:\.github\/workflows\/)[a-z0-9][a-z0-9_.-]*\.ya?ml)@/u.exec(value)
  if (match?.[1] === undefined) {
    throw new Error('GITHUB_WORKFLOW_REF does not name a canonical workflow.')
  }
  return match[1]
}

export function verifyGithubReleaseAssetProducerContext(config: {
  eventName: string
  ref: string
  tag: string
}): void {
  if (config.eventName !== 'push' || config.ref !== `refs/tags/${config.tag}`) {
    throw new Error(
      'GitHub release asset producer rejected this event. Where: workflow event and ref. Saw a non-tag push; wanted the exact release tag push. Fix: call the action only from the final tag-triggered producer job.',
    )
  }
}

async function prepareGithubReleaseAssets(): Promise<void> {
  const destination = mkdtempSync(
    path.join(requiredEnv('RUNNER_TEMP'), 'github-release-assets-'),
  )
  const tag = requiredEnv('RELEASE_TAG')
  verifyGithubReleaseAssetProducerContext({
    eventName: requiredEnv('GITHUB_EVENT_NAME'),
    ref: requiredEnv('GITHUB_REF'),
    tag,
  })
  stageGithubReleaseAssets({
    assets: requiredEnv('RELEASE_ASSETS').split(/\r?\n/u).filter(Boolean),
    destination,
    repository: requiredEnv('GITHUB_REPOSITORY'),
    workflow: parseWorkflowRef(requiredEnv('GITHUB_WORKFLOW_REF')),
    tag,
    sha: await gitRevision(),
    runId: Number(requiredEnv('GITHUB_RUN_ID')),
    runAttempt: Number(requiredEnv('GITHUB_RUN_ATTEMPT')),
  })
  const output = requiredEnv('GITHUB_OUTPUT')
  appendFileSync(output, `path=${destination}\n`)
}

async function consumeGithubReleaseAssets(): Promise<void> {
  const workflow = requiredEnv('RELEASE_ASSET_WORKFLOW')
  const files = await collectGithubReleaseAssets({
    repository: requiredEnv('GITHUB_REPOSITORY'),
    workflow,
    tag: requiredEnv('RELEASE_TAG'),
    sha: requiredEnv('RELEASE_REVISION'),
    destinationRoot: requiredEnv('RUNNER_TEMP'),
  })
  const output = requiredEnv('GITHUB_OUTPUT')
  const delimiter = `release_assets_${crypto.randomUUID()}`
  appendFileSync(
    output,
    `assets<<${delimiter}\n${files.join('\n')}\n${delimiter}\n`,
  )
  logger.log(`Verified ${files.length} GitHub release asset(s).`)
}

async function main(): Promise<void> {
  if (getScriptArgs().includes('--prepare')) {
    await prepareGithubReleaseAssets()
  } else {
    await consumeGithubReleaseAssets()
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'prepares or consumes the manifest-bound GitHub release asset handoff',
  help: `Usage: node scripts/vowen/release/github/assets.mts [--prepare]

Without --prepare, waits for and verifies the configured producer artifact.
With --prepare, stages RELEASE_ASSETS and writes the producer manifest.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
