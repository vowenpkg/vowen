import crypto from 'node:crypto'
import { lstat, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { safeDelete } from '@fleet/lib-stable/fs/safe'
import { safeProcessEnv } from '@fleet/lib-stable/env/rewire'

import { uploadArtifact } from '../../artifact/client.mts'
import { getScriptArgs } from '../../process/script-output.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import { requestGithubDispatchApi } from '../github-dispatch.mts'
import {
  appleSigningInputArtifactName,
  appleSigningRequestArtifactName,
  createAppleSigningDraftReadApi,
} from './signing/protocol.mts'

export type AppleSigningProfile =
  | 'native-cli'
  | 'sockeye-app-arm64'
  | 'sockeye-app-x64'

export interface AppleSigningRequestFile {
  path: 'binary' | 'profile.provisionprofile'
  sha256: string
}

export interface AppleSigningRequest {
  schemaVersion: 1
  requestId: string
  repository: string
  sourceSha: string
  producerRunId: number
  producerRunAttempt: number
  inputArtifactId: number
  inputArchiveSha256: string
  files: AppleSigningRequestFile[]
  profile: AppleSigningProfile
  destinationDraftReleaseId: number
}

export interface AppleSigningRequestConfig {
  profile: AppleSigningProfile
  binaryPath: string
  provisioningProfilePath?: string | undefined
  destinationDraftReleaseId: number
}

export type AppleSigningRequestApi = (
  endpoint: string,
  options?: { method?: 'GET' | 'POST'; input?: unknown; token?: string },
) => Promise<Buffer>

export interface AppleSigningRequestDependencies {
  environment?: NodeJS.ProcessEnv | undefined
  environmentProvider?: (() => NodeJS.ProcessEnv | undefined) | undefined
  api?: AppleSigningRequestApi | undefined
  draftApi?: AppleSigningRequestApi | undefined
  upload?: typeof uploadArtifact | undefined
  makeTempDir?: typeof mkdtemp | undefined
  lstat?: typeof lstat | undefined
  readFile?: typeof readFile | undefined
  writeFile?: typeof writeFile | undefined
  removeTree?: typeof safeDelete | undefined
}

interface ProducerContext {
  repository: string
  sourceSha: string
  runId: number
  runAttempt: number
  ref: string
}

interface ResolvedAppleSigningRequestDependencies {
  environment: NodeJS.ProcessEnv
  api: AppleSigningRequestApi
  upload: typeof uploadArtifact
  makeTempDir: typeof mkdtemp
  lstat: typeof lstat
  readFile: typeof readFile
  writeFile: typeof writeFile
  removeTree: typeof safeDelete
}

interface AppleSigningInputFileDependencies {
  lstat: typeof lstat
  readFile: typeof readFile
  writeFile: typeof writeFile
}

interface ApiRecord {
  [key: string]: unknown
}

const MAX_INPUT_FILE_BYTES = 64 * 1024 * 1024
const SOURCE_SHA = /^[a-f0-9]{40}$/u
const API_DIGEST = /^sha256:([a-f0-9]{64})$/u

function apiRecord(bytes: Buffer, label: string): ApiRecord {
  let value: unknown
  try {
    value = JSON.parse(bytes.toString('utf8')) as unknown
  } catch {
    throw new Error(`GitHub ${label} metadata is invalid.`)
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`GitHub ${label} metadata is invalid.`)
  }
  return value as ApiRecord
}

function safeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0
}

function requiredString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value
}

function producerContext(
  environment: NodeJS.ProcessEnv,
  profile: AppleSigningProfile,
): ProducerContext {
  const repository = environment['GITHUB_REPOSITORY']
  const sourceSha = environment['GITHUB_SHA']
  const runIdText = environment['GITHUB_RUN_ID']
  const runAttemptText = environment['GITHUB_RUN_ATTEMPT']
  const ref = environment['GITHUB_REF']
  const runId = Number(runIdText)
  const runAttempt = Number(runAttemptText)
  const expectedRepository =
    profile === 'native-cli' ? 'example-org/code-sign' : 'example-org/sockeye'
  if (
    !requiredString(repository) ||
    repository !== expectedRepository ||
    !sourceSha ||
    !SOURCE_SHA.test(sourceSha) ||
    !safeInteger(runId) ||
    !safeInteger(runAttempt) ||
    !requiredString(ref)
  ) {
    throw new Error(
      'Apple signing producer context is invalid. Where: workflow environment. Saw missing or mismatched repository, source, run, attempt, or ref; wanted the configured producer context. Fix: run the helper from the approved default-branch workflow.',
    )
  }
  return { repository, sourceSha, runId, runAttempt, ref }
}

function validateConfig(config: AppleSigningRequestConfig): void {
  if (
    config.profile !== 'native-cli' &&
    config.profile !== 'sockeye-app-arm64' &&
    config.profile !== 'sockeye-app-x64'
  ) {
    throw new Error('Apple signing profile is not supported.')
  }
  if (!requiredString(config.binaryPath)) {
    throw new Error('Apple signing binary path is required.')
  }
  const isSockeyeProfile = config.profile !== 'native-cli'
  if (
    isSockeyeProfile !== (config.provisioningProfilePath !== undefined) ||
    (config.provisioningProfilePath !== undefined &&
      !requiredString(config.provisioningProfilePath))
  ) {
    throw new Error(
      'Apple signing input paths do not match the selected profile.',
    )
  }
  if (!safeInteger(config.destinationDraftReleaseId)) {
    throw new Error('Destination draft release ID must be a positive integer.')
  }
}

function expectedWorkflow(): string {
  return '.github/workflows/verify-central-signing.yml'
}

async function githubObject(
  api: AppleSigningRequestApi,
  endpoint: string,
  label: string,
): Promise<ApiRecord> {
  return apiRecord(await api(endpoint, { method: 'GET' }), label)
}

function nestedRecord(value: unknown, label: string): ApiRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`GitHub ${label} metadata is invalid.`)
  }
  return value as ApiRecord
}

async function verifyProducerRun(
  context: ProducerContext,
  api: AppleSigningRequestApi,
): Promise<string> {
  const repository = await githubObject(
    api,
    `repos/${context.repository}`,
    'repository',
  )
  const defaultBranch = repository['default_branch']
  if (
    repository['full_name'] !== context.repository ||
    !requiredString(defaultBranch) ||
    context.ref !== `refs/heads/${defaultBranch}`
  ) {
    throw new Error(
      'Apple signing producer is not running from its repository default branch.',
    )
  }

  const run = await githubObject(
    api,
    `repos/${context.repository}/actions/runs/${context.runId}`,
    'workflow run',
  )
  const runRepository = nestedRecord(run['repository'], 'workflow run')
  const headRepository = nestedRecord(run['head_repository'], 'workflow run')
  if (
    run['id'] !== context.runId ||
    run['run_attempt'] !== context.runAttempt ||
    run['head_sha'] !== context.sourceSha ||
    run['head_branch'] !== defaultBranch ||
    run['event'] !== 'workflow_dispatch' ||
    run['path'] !== expectedWorkflow() ||
    runRepository['full_name'] !== context.repository ||
    headRepository['full_name'] !== context.repository
  ) {
    throw new Error(
      'Apple signing workflow run does not match the configured producer context.',
    )
  }
  return defaultBranch
}

async function verifyDraftRelease(
  context: ProducerContext,
  releaseId: number,
  api: AppleSigningRequestApi,
  draftApi: AppleSigningRequestApi,
): Promise<void> {
  const release = await githubObject(
    draftApi,
    `repos/${context.repository}/releases/${releaseId}`,
    'draft release',
  )
  const tagName = release['tag_name']
  if (
    release['id'] !== releaseId ||
    release['draft'] !== true ||
    !requiredString(tagName)
  ) {
    throw new Error(
      'Apple signing destination must be an existing draft release with a tag.',
    )
  }

  const reference = await githubObject(
    api,
    `repos/${context.repository}/git/ref/tags/${encodeURIComponent(tagName)}`,
    'release tag',
  )
  let gitObject = nestedRecord(reference['object'], 'release tag')
  for (let depth = 0; depth < 8; depth += 1) {
    const sha = gitObject['sha']
    const type = gitObject['type']
    if (type === 'commit') {
      if (sha !== context.sourceSha) {
        throw new Error(
          'Apple signing draft release tag does not target the producer source commit.',
        )
      }
      return
    }
    if (type !== 'tag' || !requiredString(sha)) {
      break
    }
    const annotatedTag = await githubObject(
      api,
      `repos/${context.repository}/git/tags/${sha}`,
      'annotated release tag',
    )
    gitObject = nestedRecord(annotatedTag['object'], 'annotated release tag')
  }
  throw new Error(
    'Apple signing draft release tag does not resolve to a source commit.',
  )
}

async function readInputFile(
  source: string,
  target: string,
  filePath: AppleSigningRequestFile['path'],
  dependencies: AppleSigningInputFileDependencies,
): Promise<AppleSigningRequestFile> {
  const fileStat = await dependencies.lstat(source)
  if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
    throw new Error(
      `Apple signing input ${filePath} must be a regular, unlinked file.`,
    )
  }
  if (fileStat.size < 1 || fileStat.size > MAX_INPUT_FILE_BYTES) {
    throw new Error(
      `Apple signing input ${filePath} must be between 1 byte and ${MAX_INPUT_FILE_BYTES} bytes.`,
    )
  }
  const bytes = await dependencies.readFile(source)
  if (bytes.length < 1 || bytes.length > MAX_INPUT_FILE_BYTES) {
    throw new Error(
      `Apple signing input ${filePath} changed outside its allowed size.`,
    )
  }
  await dependencies.writeFile(target, bytes, { flag: 'wx', mode: 0o600 })
  return {
    path: filePath,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
  }
}

async function verifyInputArtifact(
  context: ProducerContext,
  artifactId: number,
  expectedName: string,
  api: AppleSigningRequestApi,
): Promise<string> {
  const metadata = await githubObject(
    api,
    `repos/${context.repository}/actions/artifacts/${artifactId}`,
    'input artifact',
  )
  const workflowRun = nestedRecord(metadata['workflow_run'], 'input artifact')
  const digest = metadata['digest']
  const parsedDigest =
    typeof digest === 'string' ? API_DIGEST.exec(digest) : null
  if (
    metadata['id'] !== artifactId ||
    metadata['name'] !== expectedName ||
    metadata['expired'] !== false ||
    workflowRun['id'] !== context.runId ||
    workflowRun['head_sha'] !== context.sourceSha ||
    !parsedDigest
  ) {
    throw new Error(
      'Uploaded Apple signing input artifact metadata does not match this workflow run.',
    )
  }
  return parsedDigest[1]!
}

function artifactRequest(
  context: ProducerContext,
  profile: AppleSigningProfile,
  requestId: string,
  inputArtifactId: number,
  inputArchiveSha256: string,
  files: AppleSigningRequestFile[],
  destinationDraftReleaseId: number,
): AppleSigningRequest {
  return {
    schemaVersion: 1,
    requestId,
    repository: context.repository,
    sourceSha: context.sourceSha,
    producerRunId: context.runId,
    producerRunAttempt: context.runAttempt,
    inputArtifactId,
    inputArchiveSha256,
    files,
    profile,
    destinationDraftReleaseId,
  }
}

export async function uploadAppleSigningRequest(
  config: AppleSigningRequestConfig,
  overrides: AppleSigningRequestDependencies = {},
): Promise<{
  request: AppleSigningRequest
  inputArtifactName: string
  requestArtifactName: string
  requestArtifactId: number
}> {
  validateConfig(config)
  const dependencies: ResolvedAppleSigningRequestDependencies = {
    environment:
      overrides.environment ??
      (overrides.environmentProvider ?? safeProcessEnv)() ??
      {},
    api: overrides.api ?? requestGithubDispatchApi,
    upload: overrides.upload ?? uploadArtifact,
    makeTempDir: overrides.makeTempDir ?? mkdtemp,
    lstat: overrides.lstat ?? lstat,
    readFile: overrides.readFile ?? readFile,
    writeFile: overrides.writeFile ?? writeFile,
    removeTree: overrides.removeTree ?? safeDelete,
  }
  const context = producerContext(dependencies.environment, config.profile)
  const draftToken = dependencies.environment['SIGNING_DRAFT_READ_TOKEN']
  let draftApi = overrides.draftApi
  if (!draftApi) {
    if (!draftToken) {
      throw new Error('Apple signing draft inspection token is unavailable.')
    }
    draftApi = createAppleSigningDraftReadApi(
      context.repository,
      config.destinationDraftReleaseId,
      draftToken,
      (endpoint, options) =>
        dependencies.api(
          endpoint,
          options === undefined
            ? undefined
            : {
                ...(options.method === undefined
                  ? {}
                  : { method: options.method }),
                ...(options.input === undefined
                  ? {}
                  : { input: options.input }),
                ...(options.token === undefined
                  ? {}
                  : { token: options.token }),
              },
        ),
    )
  }
  await verifyProducerRun(context, dependencies.api)
  await verifyDraftRelease(
    context,
    config.destinationDraftReleaseId,
    dependencies.api,
    draftApi,
  )

  const requestId = `${context.runId}-${context.runAttempt}-${config.profile}`
  const inputArtifactName = appleSigningInputArtifactName(requestId)
  const requestArtifactName = appleSigningRequestArtifactName(requestId)
  const directory = await dependencies.makeTempDir(
    path.join(os.tmpdir(), 'apple-signing-request-'),
  )
  try {
    const files = [
      await readInputFile(
        config.binaryPath,
        path.join(directory, 'binary'),
        'binary',
        dependencies,
      ),
    ]
    if (config.provisioningProfilePath !== undefined) {
      files.push(
        await readInputFile(
          config.provisioningProfilePath,
          path.join(directory, 'profile.provisionprofile'),
          'profile.provisionprofile',
          dependencies,
        ),
      )
    }
    const inputArtifactId = await dependencies.upload(inputArtifactName, [
      directory,
    ])
    if (!safeInteger(inputArtifactId)) {
      throw new Error('Uploaded Apple signing input artifact ID is invalid.')
    }
    const inputArchiveSha256 = await verifyInputArtifact(
      context,
      inputArtifactId,
      inputArtifactName,
      dependencies.api,
    )
    const request = artifactRequest(
      context,
      config.profile,
      requestId,
      inputArtifactId,
      inputArchiveSha256,
      files,
      config.destinationDraftReleaseId,
    )
    const requestPath = path.join(directory, 'request.json')
    await dependencies.writeFile(requestPath, `${JSON.stringify(request)}\n`, {
      flag: 'wx',
      mode: 0o600,
    })
    const requestArtifactId = await dependencies.upload(requestArtifactName, [
      requestPath,
    ])
    if (!safeInteger(requestArtifactId)) {
      throw new Error('Uploaded Apple signing request artifact ID is invalid.')
    }
    return {
      request,
      inputArtifactName,
      requestArtifactName,
      requestArtifactId,
    }
  } finally {
    try {
      await dependencies.removeTree(directory)
    } catch {}
  }
}

export interface AppleSigningRequestArgs {
  profile: AppleSigningProfile
  binaryPath: string
  provisioningProfilePath?: string | undefined
  destinationDraftReleaseId: number
}

export function parseAppleSigningRequestArgs(argv: readonly string[]): {
  args: AppleSigningRequestArgs | undefined
  usageError: string | undefined
} {
  const values = new Map<string, string>()
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]!
    const value = argv[index + 1]
    if (
      ![
        '--profile',
        '--binary',
        '--provisioning-profile',
        '--draft-release-id',
      ].includes(flag) ||
      value === undefined ||
      value.startsWith('--') ||
      values.has(flag)
    ) {
      return {
        args: undefined,
        usageError:
          'Apple signing request arguments are invalid. Where: CLI options. Saw an unknown, repeated, or missing value; wanted --profile, --binary, optional --provisioning-profile, and --draft-release-id. Fix: provide each supported option once.',
      }
    }
    values.set(flag, value)
    index += 1
  }
  const profile = values.get('--profile')
  const binaryPath = values.get('--binary')
  const profilePath = values.get('--provisioning-profile')
  const draftIdText = values.get('--draft-release-id')
  const destinationDraftReleaseId = Number(draftIdText)
  if (
    (profile !== 'native-cli' &&
      profile !== 'sockeye-app-arm64' &&
      profile !== 'sockeye-app-x64') ||
    !binaryPath ||
    !safeInteger(destinationDraftReleaseId) ||
    (profile === 'native-cli' ? profilePath !== undefined : !profilePath)
  ) {
    return {
      args: undefined,
      usageError:
        'Apple signing request arguments do not match a supported profile. Where: CLI options. Saw missing or incompatible values; wanted native-cli with --binary, or a Sockeye app profile with --binary and --provisioning-profile, plus --draft-release-id. Fix: provide values for one supported profile.',
    }
  }
  return {
    args: {
      profile,
      binaryPath,
      ...(profilePath !== undefined
        ? { provisioningProfilePath: profilePath }
        : {}),
      destinationDraftReleaseId,
    },
    usageError: undefined,
  }
}

export async function main(
  options: {
    argv?: readonly string[] | undefined
    dependencies?: AppleSigningRequestDependencies | undefined
  } = {},
): Promise<{
  exitCode: number
  data: {
    inputArtifactName: string
    requestArtifactName: string
    requestArtifactId: number
    request: AppleSigningRequest
  }
}> {
  const argv =
    options.argv === undefined
      ? getScriptArgs()
      : getScriptArgs({ argv: options.argv })
  const { args, usageError } = parseAppleSigningRequestArgs(argv)
  if (!args) {
    throw new Error(usageError)
  }
  const result = await uploadAppleSigningRequest(args, options.dependencies)
  return { exitCode: 0, data: result }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'uploads a source-bound request for centralized Apple signing from an approved workflow',
  help: 'Usage: pnpm run signing:request --profile <profile> --binary <path> [--provisioning-profile <path>] --draft-release-id <id> [--json]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
