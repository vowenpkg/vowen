import crypto from 'node:crypto'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { safeDelete } from '@fleet/lib-stable/fs/safe'
import { safeProcessEnv } from '@fleet/lib-stable/env/rewire'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { extractZipArchive } from '../../artifact/zip.mts'
import { getScriptArgs } from '../../process/script-output.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import {
  downloadGithubDispatchApi,
  requestGithubDispatchApi,
} from '../github-dispatch.mts'
import { captureAppleCommand } from './capture.mts'
import { REPO_ROOT } from '../../paths.mts'
import { verifyAppleSignature } from './signature.mts'
import type { AppleSignatureReceipt } from './signature.mts'
import { appleSigningRequestArtifactName } from './signing/protocol.mts'

export type AppleSigningResultProfile =
  | 'native-cli'
  | 'sockeye-app-arm64'
  | 'sockeye-app-x64'

export interface AppleSigningResultRequestFile {
  path: 'binary' | 'profile.provisionprofile'
  sha256: string
}

export interface AppleSigningResultRequest {
  schemaVersion: 1
  requestId: string
  repository: string
  sourceSha: string
  producerRunId: number
  producerRunAttempt: number
  inputArtifactId: number
  inputArchiveSha256: string
  files: AppleSigningResultRequestFile[]
  profile: AppleSigningResultProfile
  destinationDraftReleaseId: number
}

export interface AppleSigningOutputFile {
  path: string
  sha256: string
  bytes: Buffer
}

export interface AppleSigningResultReceipt {
  schemaVersion: 1
  requestId: string
  repository: string
  sourceSha: string
  producerRunId: number
  producerRunAttempt: number
  inputArtifactId: number
  inputArchiveSha256: string
  inputFiles: AppleSigningResultRequestFile[]
  profile: AppleSigningResultProfile
  outputArchiveSha256: string
  outputFiles: Array<{ path: string; sha256: string }>
  certificateFingerprint: string
  teamId: string
  service: 'apple-signing'
  serviceSha: string
  serviceRunId: number
  serviceRunAttempt: number
  app?:
    | {
        profileSha256: string
        profileUuid: string
        version: string
        architecture: 'arm64' | 'x86_64'
      }
    | undefined
}

export interface AppleSigningResultVerification {
  teamId: string
  profileUuid?: string | undefined
  signature: AppleSignatureReceipt
}

export type AppleSigningOutputVerifier = (config: {
  directory: string
  files: readonly AppleSigningOutputFile[]
  receipt: AppleSigningResultReceipt
}) => Promise<AppleSigningResultVerification>

export type AppleSigningResultApi = (
  endpoint: string,
  options?:
    | { method?: 'GET' | 'POST' | undefined; input?: unknown | undefined }
    | undefined,
) => Promise<Buffer>

export type AppleSigningResultDownload = (
  endpoint: string,
  destination: string,
  maxBytes: number,
  options?: { timeoutMs?: number | undefined } | undefined,
) => Promise<void>

export interface AppleSigningResultDependencies {
  environment?: NodeJS.ProcessEnv | undefined
  environmentProvider?: (() => NodeJS.ProcessEnv | undefined) | undefined
  api?: AppleSigningResultApi | undefined
  download?: AppleSigningResultDownload | undefined
  expectedUploaderId?: number | undefined
  makeTempDir?: ((prefix: string) => Promise<string>) | undefined
  readFile?: typeof readFile | undefined
  writeFile?: typeof writeFile | undefined
  makeDirectory?: typeof mkdir | undefined
  removeTree?: typeof safeDelete | undefined
  verifyOutput?: AppleSigningOutputVerifier | undefined
}

const MAX_OUTPUT_ARCHIVE_BYTES = 100 * 1024 * 1024
const MAX_RECEIPT_BYTES = 65_536
const SHA = /^[a-f0-9]{40}$/u
const DIGEST = /^[a-f0-9]{64}$/u
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu
const FINGERPRINT = /^[A-F0-9]{40}$/u
const TEAM_ID = /^[A-Z0-9]{10}$/u
const RELEASE_APP_UPLOADER_ID: number | undefined = 234652667

interface ApiRecord {
  [key: string]: unknown
}

interface ResolvedAppleSigningResultDependencies {
  environment: NodeJS.ProcessEnv
  api: AppleSigningResultApi
  download: AppleSigningResultDownload
  expectedUploaderId: number | undefined
  makeTempDir: (prefix: string) => Promise<string>
  readFile: typeof readFile
  writeFile: typeof writeFile
  makeDirectory: typeof mkdir
  removeTree: typeof safeDelete
  verifyOutput: AppleSigningOutputVerifier
}

function record(value: unknown, label: string): ApiRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`)
  }
  return value as ApiRecord
}

function safeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0
}

function nonemptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value
}

function digestBytes(bytes: Buffer): string {
  return crypto.createHash('sha256').update(bytes).digest('hex')
}

function validateRequestFiles(
  value: unknown,
  profile: AppleSigningResultProfile,
): AppleSigningResultRequestFile[] {
  const expectedPaths =
    profile === 'native-cli'
      ? ['binary']
      : ['binary', 'profile.provisionprofile']
  if (!Array.isArray(value) || value.length !== expectedPaths.length) {
    throw new Error('Signing request file set is invalid.')
  }
  const files: AppleSigningResultRequestFile[] = value.map(item => {
    const file = record(item, 'Signing request file')
    if (
      (file['path'] !== 'binary' &&
        file['path'] !== 'profile.provisionprofile') ||
      typeof file['sha256'] !== 'string' ||
      !DIGEST.test(file['sha256'])
    ) {
      throw new Error('Signing request file metadata is invalid.')
    }
    return { __proto__: null, path: file['path'], sha256: file['sha256'] }
  })
  if (
    new Set(files.map(file => file.path)).size !== expectedPaths.length ||
    expectedPaths.some(filePath => !files.some(file => file.path === filePath))
  ) {
    throw new Error('Signing request file set does not match its profile.')
  }
  return files
}

export function validateAppleSigningResultRequest(
  value: unknown,
): AppleSigningResultRequest {
  const input = record(value, 'Signing request')
  const requestId = input['requestId']
  const profile = input['profile']
  if (input['schemaVersion'] !== 1) {
    throw new Error('Signing request schema version is unsupported.')
  }
  if (typeof requestId !== 'string') {
    throw new Error('Signing request ID is invalid.')
  }
  appleSigningRequestArtifactName(requestId)
  if (!isAppleSigningResultProfile(profile)) {
    throw new Error('Signing request profile is unsupported.')
  }
  const repository = input['repository']
  const sourceSha = input['sourceSha']
  const inputArchiveSha256 = input['inputArchiveSha256']
  if (
    !nonemptyString(repository) ||
    !SHA.test(String(sourceSha)) ||
    typeof inputArchiveSha256 !== 'string' ||
    !DIGEST.test(inputArchiveSha256)
  ) {
    throw new Error('Signing request source binding is invalid.')
  }
  const files = validateRequestFiles(input['files'], profile)
  if (
    !safeInteger(input['producerRunId']) ||
    !safeInteger(input['producerRunAttempt']) ||
    !safeInteger(input['inputArtifactId']) ||
    !safeInteger(input['destinationDraftReleaseId'])
  ) {
    throw new Error('Signing request workflow identifiers are invalid.')
  }
  if (!nonemptyString(repository) || typeof sourceSha !== 'string') {
    throw new Error('Signing request source binding is invalid.')
  }
  return Object.assign(Object.create(null) as AppleSigningResultRequest, {
    schemaVersion: 1,
    requestId,
    repository,
    sourceSha,
    producerRunId: input['producerRunId'],
    producerRunAttempt: input['producerRunAttempt'],
    inputArtifactId: input['inputArtifactId'],
    inputArchiveSha256,
    files,
    profile,
    destinationDraftReleaseId: input['destinationDraftReleaseId'],
  })
}

function isAppleSigningResultProfile(
  value: unknown,
): value is AppleSigningResultProfile {
  return (
    value === 'native-cli' ||
    value === 'sockeye-app-arm64' ||
    value === 'sockeye-app-x64'
  )
}

function validateReceiptSourceMetadata(receipt: ApiRecord): void {
  if (
    receipt['schemaVersion'] !== 1 ||
    typeof receipt['requestId'] !== 'string' ||
    !nonemptyString(receipt['repository']) ||
    typeof receipt['sourceSha'] !== 'string' ||
    !SHA.test(receipt['sourceSha']) ||
    typeof receipt['inputArchiveSha256'] !== 'string' ||
    !DIGEST.test(receipt['inputArchiveSha256']) ||
    !isAppleSigningResultProfile(receipt['profile'])
  ) {
    throw new Error('Signing receipt source metadata is invalid.')
  }
}

function validateReceiptSigningMetadata(receipt: ApiRecord): void {
  if (
    typeof receipt['outputArchiveSha256'] !== 'string' ||
    !DIGEST.test(receipt['outputArchiveSha256']) ||
    typeof receipt['certificateFingerprint'] !== 'string' ||
    !FINGERPRINT.test(receipt['certificateFingerprint']) ||
    typeof receipt['teamId'] !== 'string' ||
    !TEAM_ID.test(receipt['teamId']) ||
    receipt['service'] !== 'apple-signing' ||
    typeof receipt['serviceSha'] !== 'string' ||
    !SHA.test(receipt['serviceSha']) ||
    !safeInteger(receipt['producerRunId']) ||
    !safeInteger(receipt['producerRunAttempt']) ||
    !safeInteger(receipt['inputArtifactId']) ||
    !safeInteger(receipt['serviceRunId']) ||
    !safeInteger(receipt['serviceRunAttempt'])
  ) {
    throw new Error('Signing receipt metadata is invalid.')
  }
}

function validateReceiptFields(receipt: ApiRecord): void {
  const allowed = new Set([
    'app',
    'certificateFingerprint',
    'inputArchiveSha256',
    'inputArtifactId',
    'inputFiles',
    'outputArchiveSha256',
    'outputFiles',
    'producerRunAttempt',
    'producerRunId',
    'profile',
    'repository',
    'requestId',
    'schemaVersion',
    'service',
    'serviceRunAttempt',
    'serviceRunId',
    'serviceSha',
    'sourceSha',
    'teamId',
  ])
  if (Object.keys(receipt).some(key => !allowed.has(key))) {
    throw new Error('Signing receipt contains unsupported fields.')
  }
  validateReceiptSourceMetadata(receipt)
  validateReceiptSigningMetadata(receipt)
}

function parseReceiptApp(value: unknown): AppleSigningResultReceipt['app'] {
  if (value === undefined) {
    return undefined
  }
  const appValue = record(value, 'Signing receipt app')
  const profileSha256 = appValue['profileSha256']
  const profileUuid = appValue['profileUuid']
  const version = appValue['version']
  const architecture = appValue['architecture']
  if (
    typeof profileSha256 !== 'string' ||
    !DIGEST.test(profileSha256) ||
    typeof profileUuid !== 'string' ||
    !UUID.test(profileUuid) ||
    typeof version !== 'string' ||
    !/^\d+\.\d+\.\d+$/u.test(version) ||
    (architecture !== 'arm64' && architecture !== 'x86_64')
  ) {
    throw new Error('Signing receipt app metadata is invalid.')
  }
  return { profileSha256, profileUuid, version, architecture }
}

export function parseAppleSigningResultReceipt(
  bytes: Buffer,
): AppleSigningResultReceipt {
  if (bytes.length < 1 || bytes.length > MAX_RECEIPT_BYTES) {
    throw new Error('Signing receipt exceeds its byte limit.')
  }
  let value: unknown
  try {
    value = JSON.parse(bytes.toString('utf8')) as unknown
  } catch {
    throw new Error('Signing receipt is not valid JSON.')
  }
  const receipt = record(value, 'Signing receipt')
  validateReceiptFields(receipt)
  if (
    !Array.isArray(receipt['inputFiles']) ||
    !Array.isArray(receipt['outputFiles'])
  ) {
    throw new Error('Signing receipt file lists are invalid.')
  }
  const inputFiles: AppleSigningResultRequestFile[] = receipt['inputFiles'].map(
    item => {
      const file = record(item, 'Signing receipt input file')
      if (
        typeof file['path'] !== 'string' ||
        typeof file['sha256'] !== 'string' ||
        !DIGEST.test(file['sha256'])
      ) {
        throw new Error('Signing receipt input file is invalid.')
      }
      if (
        file['path'] !== 'binary' &&
        file['path'] !== 'profile.provisionprofile'
      ) {
        throw new Error('Signing receipt input file path is invalid.')
      }
      return { __proto__: null, path: file['path'], sha256: file['sha256'] }
    },
  )
  const outputFiles = receipt['outputFiles'].map(item => {
    const file = record(item, 'Signing receipt output file')
    if (
      typeof file['path'] !== 'string' ||
      typeof file['sha256'] !== 'string' ||
      !DIGEST.test(file['sha256'])
    ) {
      throw new Error('Signing receipt output file is invalid.')
    }
    return { __proto__: null, path: file['path'], sha256: file['sha256'] }
  })
  const app = parseReceiptApp(receipt['app'])
  const result: AppleSigningResultReceipt = Object.assign(
    Object.create(null) as AppleSigningResultReceipt,
    {
      schemaVersion: 1,
      requestId: receipt['requestId'],
      repository: receipt['repository'],
      sourceSha: receipt['sourceSha'],
      producerRunId: receipt['producerRunId'],
      producerRunAttempt: receipt['producerRunAttempt'],
      inputArtifactId: receipt['inputArtifactId'],
      inputArchiveSha256: receipt['inputArchiveSha256'],
      inputFiles,
      profile: receipt['profile'] as AppleSigningResultProfile,
      outputArchiveSha256: receipt['outputArchiveSha256'],
      outputFiles,
      certificateFingerprint: receipt['certificateFingerprint'],
      teamId: receipt['teamId'],
      service: 'apple-signing',
      serviceSha: receipt['serviceSha'],
      serviceRunId: receipt['serviceRunId'],
      serviceRunAttempt: receipt['serviceRunAttempt'],
      ...(app !== undefined ? { app } : {}),
    },
  )
  return result
}

function compareReceiptRequest(
  request: AppleSigningResultRequest,
  receipt: AppleSigningResultReceipt,
): void {
  if (
    receipt.requestId !== request.requestId ||
    receipt.repository !== request.repository ||
    receipt.sourceSha !== request.sourceSha ||
    receipt.producerRunId !== request.producerRunId ||
    receipt.producerRunAttempt !== request.producerRunAttempt ||
    receipt.inputArtifactId !== request.inputArtifactId ||
    receipt.inputArchiveSha256 !== request.inputArchiveSha256 ||
    receipt.profile !== request.profile ||
    receipt.inputFiles.length !== request.files.length ||
    request.files.some(
      expected =>
        !receipt.inputFiles.some(
          actual =>
            actual.path === expected.path && actual.sha256 === expected.sha256,
        ),
    )
  ) {
    throw new Error('Signing receipt does not match the producer request.')
  }
}

function expectedOutputPaths(request: AppleSigningResultRequest): string[] {
  if (request.profile === 'native-cli') {
    return ['binary']
  }
  return [
    'sockeye.app/Contents/MacOS/sockeye',
    'sockeye.app/Contents/embedded.provisionprofile',
    'sockeye.app/Contents/Info.plist',
    'sockeye.app/Contents/_CodeSignature/CodeResources',
  ]
}

function validateOutputFiles(
  request: AppleSigningResultRequest,
  receipt: AppleSigningResultReceipt,
  entries: ReadonlyArray<{ name: string; data: Buffer }>,
): AppleSigningOutputFile[] {
  const expectedPaths = expectedOutputPaths(request)
  if (
    entries.length !== expectedPaths.length ||
    new Set(entries.map(entry => entry.name)).size !== entries.length ||
    expectedPaths.some(
      filePath => !entries.some(entry => entry.name === filePath),
    )
  ) {
    throw new Error('Signed output archive has an unexpected file set.')
  }
  if (receipt.outputFiles.length !== expectedPaths.length) {
    throw new Error('Signing receipt output file set is invalid.')
  }
  const outputs = entries.map(entry => {
    const digest = digestBytes(entry.data)
    const expected = receipt.outputFiles.find(file => file.path === entry.name)
    if (!expected || expected.sha256 !== digest) {
      throw new Error('Signed output file digest does not match the receipt.')
    }
    return {
      __proto__: null,
      path: entry.name,
      sha256: digest,
      bytes: entry.data,
    }
  })
  if (request.profile !== 'native-cli') {
    const profilePath = 'sockeye.app/Contents/embedded.provisionprofile'
    const profile = outputs.find(file => file.path === profilePath)
    if (
      !receipt.app ||
      !profile ||
      profile.sha256 !== receipt.app.profileSha256
    ) {
      throw new Error(
        'Embedded provisioning profile does not match the receipt.',
      )
    }
    const architecture =
      request.profile === 'sockeye-app-arm64' ? 'arm64' : 'x86_64'
    if (receipt.app.architecture !== architecture) {
      throw new Error(
        'Signed app architecture does not match the request profile.',
      )
    }
  } else if (receipt.app !== undefined) {
    throw new Error('Native signing receipt contains app profile metadata.')
  }
  return outputs
}

async function defaultAppleSigningOutputVerifier(config: {
  directory: string
  files: readonly AppleSigningOutputFile[]
  receipt: AppleSigningResultReceipt
}): Promise<AppleSigningResultVerification> {
  for (const file of config.files) {
    const outputPath = path.join(
      config.directory,
      ...normalizePath(file.path).split('/'),
    )
    await mkdir(path.dirname(outputPath), { recursive: true })
    await writeFile(outputPath, file.bytes, { flag: 'wx', mode: 0o600 })
  }
  const binaryPath = path.join(
    config.directory,
    ...(config.receipt.profile === 'native-cli'
      ? ['binary']
      : ['sockeye.app', 'Contents', 'MacOS', 'sockeye']),
  )
  const signature = await verifyAppleSignature(
    binaryPath,
    config.receipt.teamId,
  )
  if (config.receipt.profile !== 'native-cli') {
    const appPath = path.join(config.directory, 'sockeye.app')
    const bundle = await captureAppleCommand(
      '/usr/bin/codesign',
      ['--verify', '--deep', '--strict', '--all-architectures', appPath],
      REPO_ROOT,
      { timeoutMs: 30_000, maxBytes: 65_536 },
    )
    if (bundle.code !== 0) {
      throw new Error('Apple signing app bundle verification failed.')
    }
    const profilePath = path.join(
      appPath,
      'Contents',
      'embedded.provisionprofile',
    )
    const decodedProfile = await captureAppleCommand(
      '/usr/bin/security',
      ['cms', '-D', '-i', profilePath],
      REPO_ROOT,
      { timeoutMs: 30_000, maxBytes: 1024 * 1024 },
    )
    if (decodedProfile.code !== 0) {
      throw new Error('Embedded Apple provisioning profile is invalid.')
    }
    const uuid = /<key>UUID<\/key>\s*<string>([A-Fa-f0-9-]+)<\/string>/u.exec(
      decodedProfile.stdout,
    )?.[1]
    if (
      !uuid ||
      uuid.toUpperCase() !== config.receipt.app?.profileUuid.toUpperCase()
    ) {
      throw new Error(
        'Embedded Apple provisioning profile UUID does not match the receipt.',
      )
    }
    return { teamId: signature.teamId, profileUuid: uuid, signature }
  }
  return { teamId: signature.teamId, signature }
}

function apiRecord(bytes: Buffer, label: string): ApiRecord {
  let value: unknown
  try {
    value = JSON.parse(bytes.toString('utf8')) as unknown
  } catch {
    throw new Error(`GitHub ${label} response is invalid.`)
  }
  return record(value, `GitHub ${label} response`)
}

async function getRelease(
  api: AppleSigningResultApi,
  request: AppleSigningResultRequest,
): Promise<{ tagName: string; assets: ApiRecord[] }> {
  const release = apiRecord(
    await api(
      `repos/${request.repository}/releases/${request.destinationDraftReleaseId}`,
      { method: 'GET' },
    ),
    'draft release',
  )
  const tagName = release['tag_name']
  const assets = release['assets']
  if (
    release['id'] !== request.destinationDraftReleaseId ||
    release['draft'] !== true ||
    !nonemptyString(tagName) ||
    !Array.isArray(assets)
  ) {
    throw new Error(
      'Signing result destination is not the source draft release.',
    )
  }
  const commit = apiRecord(
    await api(
      `repos/${request.repository}/commits/${encodeURIComponent(tagName)}`,
      { method: 'GET' },
    ),
    'draft release commit',
  )
  if (commit['sha'] !== request.sourceSha) {
    throw new Error(
      'Signing result release tag does not match the request source.',
    )
  }
  return {
    tagName,
    assets: assets.map(asset => record(asset, 'Release asset')),
  }
}

function selectAsset(
  assets: readonly ApiRecord[],
  name: string,
  uploaderId: number,
  maxBytes: number,
): { id: number; digest: string; size: number } {
  const matches = assets.filter(asset => asset['name'] === name)
  if (matches.length !== 1) {
    throw new Error(
      `Signing result release must contain exactly one ${name} asset.`,
    )
  }
  const asset = matches[0]!
  const uploader = record(asset['uploader'], 'Release asset uploader')
  const digest = asset['digest']
  if (
    !safeInteger(asset['id']) ||
    asset['state'] !== 'uploaded' ||
    !safeInteger(asset['size']) ||
    asset['size'] > maxBytes ||
    typeof digest !== 'string' ||
    !/^sha256:[a-f0-9]{64}$/u.test(digest) ||
    uploader['id'] !== uploaderId
  ) {
    throw new Error(`Signing result ${name} asset metadata is invalid.`)
  }
  return { id: asset['id'], digest, size: asset['size'] }
}

async function readAssetBytes(
  request: AppleSigningResultRequest,
  name: string,
  asset: { id: number; digest: string; size: number },
  directory: string,
  maxBytes: number,
  dependencies: ResolvedAppleSigningResultDependencies,
): Promise<Buffer> {
  const destination = path.join(directory, `${asset.id}.asset`)
  await dependencies.download(
    `repos/${request.repository}/releases/assets/${asset.id}`,
    destination,
    maxBytes,
    { timeoutMs: 30_000 },
  )
  const bytes = await dependencies.readFile(destination)
  if (
    bytes.length !== asset.size ||
    bytes.length > maxBytes ||
    `sha256:${digestBytes(bytes)}` !== asset.digest
  ) {
    throw new Error(
      `Downloaded signing result ${name} asset digest is invalid.`,
    )
  }
  return bytes
}

export async function verifyAppleSigningResult(
  expectedRequest: unknown,
  overrides: AppleSigningResultDependencies = {},
): Promise<{
  verified: true
  repository: string
  requestId: string
  profile: AppleSigningResultProfile
  releaseId: number
  signedArchiveSha256: string
  outputFiles: Array<{ path: string; sha256: string }>
  receipt: AppleSigningResultReceipt
  signature: AppleSignatureReceipt
}> {
  const request = validateAppleSigningResultRequest(expectedRequest)
  const dependencies: ResolvedAppleSigningResultDependencies = {
    environment:
      overrides.environment ??
      (overrides.environmentProvider ?? safeProcessEnv)() ??
      {},
    api: overrides.api ?? requestGithubDispatchApi,
    download: overrides.download ?? downloadGithubDispatchApi,
    expectedUploaderId: overrides.expectedUploaderId ?? RELEASE_APP_UPLOADER_ID,
    makeTempDir: overrides.makeTempDir ?? mkdtemp,
    readFile: overrides.readFile ?? readFile,
    writeFile: overrides.writeFile ?? writeFile,
    makeDirectory: overrides.makeDirectory ?? mkdir,
    removeTree: overrides.removeTree ?? safeDelete,
    verifyOutput: overrides.verifyOutput ?? defaultAppleSigningOutputVerifier,
  }
  validateVerificationEnvironment(request, dependencies)
  const directory = await dependencies.makeTempDir(
    path.join(os.tmpdir(), 'apple-signing-result-'),
  )
  try {
    return await verifySigningResultInDirectory(
      request,
      directory,
      dependencies,
    )
  } finally {
    try {
      await dependencies.removeTree(directory)
    } catch {}
  }
}

async function verifySigningResultInDirectory(
  request: AppleSigningResultRequest,
  directory: string,
  dependencies: ResolvedAppleSigningResultDependencies & {
    expectedUploaderId: number
  },
): Promise<Awaited<ReturnType<typeof verifyAppleSigningResult>>> {
  const { archive, receiptBytes } = await fetchSigningResultAssets(
    request,
    directory,
    dependencies,
  )
  const receipt = parseAppleSigningResultReceipt(receiptBytes)
  compareReceiptRequest(request, receipt)
  const outputs = verifySigningArchive(request, receipt, archive)
  const verification = await dependencies.verifyOutput({
    directory,
    files: outputs,
    receipt,
  })
  if (
    verification.teamId !== receipt.teamId ||
    (request.profile !== 'native-cli' &&
      verification.profileUuid?.toUpperCase() !==
        receipt.app?.profileUuid.toUpperCase())
  ) {
    throw new Error(
      'Independent Apple verification does not match the receipt.',
    )
  }
  return {
    verified: true,
    repository: request.repository,
    requestId: request.requestId,
    profile: request.profile,
    releaseId: request.destinationDraftReleaseId,
    signedArchiveSha256: receipt.outputArchiveSha256,
    outputFiles: outputs.map(({ path: outputPath, sha256 }) => ({
      __proto__: null,
      path: outputPath,
      sha256,
    })),
    receipt,
    signature: verification.signature,
  }
}

function validateVerificationEnvironment(
  request: AppleSigningResultRequest,
  dependencies: ResolvedAppleSigningResultDependencies,
): asserts dependencies is ResolvedAppleSigningResultDependencies & {
  expectedUploaderId: number
} {
  if (
    !nonemptyString(dependencies.environment['GITHUB_TOKEN']) ||
    dependencies.environment['GITHUB_REPOSITORY'] !== request.repository
  ) {
    throw new Error(
      'Signing result verification requires the member repository token and matching repository.',
    )
  }
  if (!safeInteger(dependencies.expectedUploaderId)) {
    throw new Error('Release App uploader identity is not pinned.')
  }
}

async function fetchSigningResultAssets(
  request: AppleSigningResultRequest,
  directory: string,
  dependencies: ResolvedAppleSigningResultDependencies & {
    expectedUploaderId: number
  },
): Promise<{ archive: Buffer; receiptBytes: Buffer }> {
  const { assets } = await getRelease(dependencies.api, request)
  const signedName = `${request.requestId}.signed.zip`
  const receiptName = `${request.requestId}.receipt.json`
  const signedAsset = selectAsset(
    assets,
    signedName,
    dependencies.expectedUploaderId,
    MAX_OUTPUT_ARCHIVE_BYTES,
  )
  const receiptAsset = selectAsset(
    assets,
    receiptName,
    dependencies.expectedUploaderId,
    MAX_RECEIPT_BYTES,
  )
  const { 0: archive, 1: receiptBytes } = await Promise.all([
    readAssetBytes(
      request,
      signedName,
      signedAsset,
      directory,
      MAX_OUTPUT_ARCHIVE_BYTES,
      dependencies,
    ),
    readAssetBytes(
      request,
      receiptName,
      receiptAsset,
      directory,
      MAX_RECEIPT_BYTES,
      dependencies,
    ),
  ])
  return { archive, receiptBytes }
}

function verifySigningArchive(
  request: AppleSigningResultRequest,
  receipt: AppleSigningResultReceipt,
  archive: Buffer,
): AppleSigningOutputFile[] {
  if (receipt.outputArchiveSha256 !== digestBytes(archive)) {
    throw new Error('Signed output archive digest does not match the receipt.')
  }
  const entries = extractZipArchive(archive, {
    maxArchiveBytes: MAX_OUTPUT_ARCHIVE_BYTES,
    maxEntries: 32,
    maxEntryBytes: 64 * 1024 * 1024,
    maxTotalBytes: 64 * 1024 * 1024,
  })
  return validateOutputFiles(request, receipt, entries)
}

export function parseAppleSigningResultArgs(argv: readonly string[]): {
  requestPath: string | undefined
  usageError: string | undefined
} {
  if (
    argv.length !== 2 ||
    argv[0] !== '--request' ||
    !nonemptyString(argv[1]) ||
    argv[1]!.startsWith('--')
  ) {
    return {
      requestPath: undefined,
      usageError:
        'Signing result arguments are invalid. Where: CLI options. Saw no single request file; wanted --request <request.json>. Fix: pass the producer request JSON file.',
    }
  }
  return { requestPath: argv[1], usageError: undefined }
}

export async function main(
  options: {
    argv?: readonly string[] | undefined
    dependencies?: AppleSigningResultDependencies | undefined
    readRequest?: ((requestPath: string) => Promise<unknown>) | undefined
  } = {},
): Promise<{
  exitCode: number
  data: Awaited<ReturnType<typeof verifyAppleSigningResult>>
}> {
  const argv =
    options.argv === undefined
      ? getScriptArgs()
      : getScriptArgs({ argv: options.argv })
  const { requestPath, usageError } = parseAppleSigningResultArgs(argv)
  if (requestPath === undefined) {
    throw new Error(usageError)
  }
  const readRequest =
    options.readRequest ??
    (async source => {
      const bytes = await readFile(source)
      return JSON.parse(bytes.toString('utf8')) as unknown
    })
  const request = await readRequest(requestPath)
  const result = await verifyAppleSigningResult(request, options.dependencies)
  return { exitCode: 0, data: result }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'verifies centralized Apple signing assets and receipt in a member repository',
  help: 'Usage: pnpm run signing:verify-result --request <request.json> [--json]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
