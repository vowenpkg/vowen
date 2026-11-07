import crypto from 'node:crypto'
import { mkdtemp, readFile, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { safeDelete } from '@fleet/lib-stable/fs/safe'

import { extractZipArchive } from '../../../artifact/zip.mts'
import {
  downloadGithubDispatchApi,
  requestGithubDispatchApi,
} from '../../../registry/github-dispatch.mts'
import {
  validateNpmArtifactExpectation,
  validateNpmArtifactRun,
} from './run.mts'
import type { NpmArtifactRunExpectation } from './run.mts'

export const NPM_RELEASE_ARCHIVE_MAX_BYTES = 1024 * 1024 * 1024
const RECEIPT_MAX_BYTES = 16 * 1024
const VERIFIER_MAX_BYTES = 16 * 1024 * 1024

export interface NpmSelectedArtifact extends NpmArtifactRunExpectation {
  artifactId: number
  qualificationRunAttempt: number
  runAttempt: number
  runId: number
}

export interface NpmArtifactTransport {
  download: typeof downloadGithubDispatchApi
  json: (endpoint: string) => Promise<unknown>
}

export interface NpmArtifactEnvelope {
  packageBytes: Buffer
  receipt: unknown
  verifierBytes: Buffer
}

export function npmReleaseArtifactName(expected: NpmSelectedArtifact): string {
  return `npm-release-${expected.sourceSha.toLowerCase()}-${expected.runId}-${expected.runAttempt}`
}

function artifactRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function selectedArtifactDigest(
  value: unknown,
  expected: NpmSelectedArtifact,
): string {
  if (!artifactRecord(value) || !artifactRecord(value['workflow_run'])) {
    throw new Error('Invalid npm release artifact metadata.')
  }
  const run = value['workflow_run']
  const size = value['size_in_bytes']
  const digest = value['digest']
  // GitHub artifact digests carry a SHA-256 algorithm prefix.
  const validDigest =
    typeof digest === 'string' && /^sha256:[a-f\d]{64}$/u.test(digest)
  if (
    value['id'] !== expected.artifactId ||
    value['name'] !== npmReleaseArtifactName(expected) ||
    value['expired'] !== false ||
    run['id'] !== expected.runId ||
    run['head_sha'] !== expected.sourceSha ||
    typeof size !== 'number' ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > NPM_RELEASE_ARCHIVE_MAX_BYTES ||
    !validDigest
  ) {
    throw new Error('Invalid npm release artifact metadata.')
  }
  return digest
}

function parseArtifactEnvelope(archive: Buffer): NpmArtifactEnvelope {
  const entries = extractZipArchive(archive, {
    maxArchiveBytes: NPM_RELEASE_ARCHIVE_MAX_BYTES,
    maxEntries: 3,
    maxEntryBytes: NPM_RELEASE_ARCHIVE_MAX_BYTES,
    maxTotalBytes: NPM_RELEASE_ARCHIVE_MAX_BYTES,
  })
  const files = new Map(entries.map(entry => [entry.name, entry.data]))
  const packageBytes = files.get('package.tgz')
  const verifierBytes = files.get('verifier.generated.mjs')
  const receiptBytes = files.get('receipt.json')
  if (
    entries.length !== 3 ||
    files.size !== 3 ||
    !packageBytes?.length ||
    !verifierBytes?.length ||
    !receiptBytes?.length ||
    verifierBytes.length > VERIFIER_MAX_BYTES ||
    receiptBytes.length > RECEIPT_MAX_BYTES
  ) {
    throw new Error('Invalid npm release artifact file set.')
  }
  const receipt: unknown = JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(receiptBytes),
  )
  return { packageBytes, receipt, verifierBytes }
}

export function parseNpmArtifactEnvelope(archive: Buffer): NpmArtifactEnvelope {
  try {
    return parseArtifactEnvelope(archive)
  } catch {
    throw new Error('Invalid npm release artifact envelope.')
  }
}

async function artifactJson(endpoint: string): Promise<unknown> {
  return JSON.parse((await requestGithubDispatchApi(endpoint)).toString('utf8'))
}

function validateSelectedNpmArtifact(expected: NpmSelectedArtifact): void {
  validateNpmArtifactExpectation(expected)
  if (
    !Number.isSafeInteger(expected.artifactId) ||
    expected.artifactId < 1 ||
    expected.runId === undefined ||
    !Number.isSafeInteger(expected.runAttempt) ||
    expected.runAttempt < 1 ||
    !Number.isSafeInteger(expected.qualificationRunAttempt) ||
    expected.qualificationRunAttempt < expected.runAttempt
  ) {
    throw new Error('Invalid selected npm release artifact.')
  }
}

export async function readNpmArtifactEnvelope(
  expected: NpmSelectedArtifact,
  transport: NpmArtifactTransport = {
    download: downloadGithubDispatchApi,
    json: artifactJson,
  },
): Promise<NpmArtifactEnvelope> {
  let directory: string | undefined
  let envelope: NpmArtifactEnvelope | undefined
  let failure: Error | undefined
  try {
    validateSelectedNpmArtifact(expected)
    const selected = {
      ...expected,
      sourceSha: expected.sourceSha.toLowerCase(),
    }
    const prefix = `repos/${selected.repository}/actions`
    const run = await transport.json(
      `${prefix}/runs/${expected.runId}/attempts/${selected.qualificationRunAttempt}`,
    )
    validateNpmArtifactRun(run, {
      ...selected,
      runAttempt: selected.qualificationRunAttempt,
    })
    const artifact = `${prefix}/artifacts/${expected.artifactId}`
    const digest = selectedArtifactDigest(
      await transport.json(artifact),
      selected,
    )
    directory = await mkdtemp(path.join(os.tmpdir(), 'npm-release-artifact-'))
    const destination = path.join(directory, 'artifact.zip')
    await transport.download(
      artifact + '/zip',
      destination,
      NPM_RELEASE_ARCHIVE_MAX_BYTES,
      { timeoutMs: 120_000 },
    )
    if ((await stat(destination)).size > NPM_RELEASE_ARCHIVE_MAX_BYTES) {
      throw new Error('Oversized npm release artifact archive.')
    }
    const archive = await readFile(destination)
    if (
      `sha256:${crypto.createHash('sha256').update(archive).digest('hex')}` !==
      digest
    ) {
      throw new Error('Changed npm release artifact archive.')
    }
    envelope = parseNpmArtifactEnvelope(archive)
  } catch {
    failure = new Error('Cannot verify the selected npm release artifact.')
  }
  if (directory !== undefined) {
    try {
      await safeDelete(directory)
    } catch {
      failure = new Error('Cannot remove temporary npm release artifact files.')
    }
  }
  if (failure) {
    throw failure
  }
  if (!envelope) {
    throw new Error('Cannot verify the selected npm release artifact.')
  }
  return envelope
}
