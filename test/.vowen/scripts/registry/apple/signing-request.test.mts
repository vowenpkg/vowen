import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import type { Stats } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  main,
  parseAppleSigningRequestArgs,
  uploadAppleSigningRequest,
} from '../../../../../.vowen/scripts/registry/apple/signing-request.mts'
import type {
  AppleSigningRequestApi,
  AppleSigningRequestConfig,
  AppleSigningRequestDependencies,
} from '../../../../../.vowen/scripts/registry/apple/signing-request.mts'

const REPO = 'example-org/code-sign'
const SOURCE_SHA = 'a'.repeat(40)
const RUN_ID = 101
const RUN_ATTEMPT = 2
const DRAFT_RELEASE_ID = 555
const INPUT_ARTIFACT_ID = 7001
const REQUEST_ARTIFACT_ID = 7002
const INPUT_ARCHIVE_SHA256 = 'b'.repeat(64)
const WORKFLOW_PATH = '.github/workflows/verify-central-signing.yml'

const scriptPath = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/registry/apple/signing-request.mts',
    import.meta.url,
  ),
)

function validEnvironment(
  overrides: Record<string, string | undefined> = {},
): NodeJS.ProcessEnv {
  return {
    GITHUB_REPOSITORY: REPO,
    GITHUB_SHA: SOURCE_SHA,
    GITHUB_RUN_ID: String(RUN_ID),
    GITHUB_RUN_ATTEMPT: String(RUN_ATTEMPT),
    GITHUB_REF: 'refs/heads/main',
    SIGNING_DRAFT_READ_TOKEN: 'draft-token',
    ...overrides,
  }
}

interface ApiOverrides {
  repo?: Record<string, unknown> | Buffer
  run?: Record<string, unknown> | Buffer
  release?: Record<string, unknown> | Buffer
  tagRef?: Record<string, unknown> | Buffer
  annotatedTags?: Record<string, Record<string, unknown> | Buffer>
  artifact?: Record<string, unknown> | Buffer
}

function jsonBuffer(value: unknown): Buffer {
  return Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value))
}

function createFakeApi(overrides: ApiOverrides = {}): {
  api: AppleSigningRequestApi
  calls: Array<{
    endpoint: string
    options:
      | { method?: 'GET' | 'POST'; input?: unknown; token?: string }
      | undefined
  }>
} {
  const calls: Array<{
    endpoint: string
    options:
      | { method?: 'GET' | 'POST'; input?: unknown; token?: string }
      | undefined
  }> = []
  const requestId = `${RUN_ID}-${RUN_ATTEMPT}-native-cli`
  const api: AppleSigningRequestApi = async (endpoint, options) => {
    calls.push({ endpoint, options })
    if (endpoint === `repos/${REPO}`) {
      return jsonBuffer(
        overrides.repo ?? {
          full_name: REPO,
          default_branch: 'main',
        },
      )
    }
    if (endpoint === `repos/${REPO}/actions/runs/${RUN_ID}`) {
      return jsonBuffer(
        overrides.run ?? {
          id: RUN_ID,
          run_attempt: RUN_ATTEMPT,
          head_sha: SOURCE_SHA,
          head_branch: 'main',
          event: 'workflow_dispatch',
          path: WORKFLOW_PATH,
          repository: { full_name: REPO },
          head_repository: { full_name: REPO },
        },
      )
    }
    if (endpoint === `repos/${REPO}/releases/${DRAFT_RELEASE_ID}`) {
      return jsonBuffer(
        overrides.release ?? {
          id: DRAFT_RELEASE_ID,
          draft: true,
          tag_name: 'v1.0.0-rc.1',
        },
      )
    }
    if (endpoint === `repos/${REPO}/git/ref/tags/v1.0.0-rc.1`) {
      return jsonBuffer(
        overrides.tagRef ?? {
          object: {
            type: 'commit',
            sha: SOURCE_SHA,
          },
        },
      )
    }
    if (endpoint.startsWith(`repos/${REPO}/git/tags/`)) {
      const sha = endpoint.slice(`repos/${REPO}/git/tags/`.length)
      const tag = overrides.annotatedTags?.[sha]
      if (tag !== undefined) {
        return jsonBuffer(tag)
      }
    }
    if (endpoint === `repos/${REPO}/actions/artifacts/${INPUT_ARTIFACT_ID}`) {
      return jsonBuffer(
        overrides.artifact ?? {
          id: INPUT_ARTIFACT_ID,
          name: `apple-signing-input-${requestId}`,
          expired: false,
          digest: `sha256:${INPUT_ARCHIVE_SHA256}`,
          workflow_run: {
            id: RUN_ID,
            head_sha: SOURCE_SHA,
          },
        },
      )
    }
    throw new Error(`Unexpected endpoint: ${endpoint}`)
  }
  return { api, calls }
}

function createTempDir(t: test.TestContext, prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function createValidBinary(
  dir: string,
  content = 'binary-payload',
): {
  binaryPath: string
  sha256: string
} {
  const binaryPath = path.join(dir, 'vowen-cli')
  writeFileSync(binaryPath, content)
  const sha256 = crypto.createHash('sha256').update(content).digest('hex')
  return { binaryPath, sha256 }
}

test('parseAppleSigningRequestArgs parses valid options and rejects invalid input', () => {
  const parsed = parseAppleSigningRequestArgs([
    '--draft-release-id',
    '42',
    '--binary',
    '/tmp/vowen',
    '--profile',
    'native-cli',
  ])
  assert.deepEqual(parsed, {
    args: {
      profile: 'native-cli',
      binaryPath: '/tmp/vowen',
      destinationDraftReleaseId: 42,
    },
    usageError: undefined,
  })

  const invalidOptionCases: string[][] = [
    ['--unknown', 'value'],
    ['--profile'],
    ['--binary', '--profile', 'native-cli'],
    ['--profile', 'native-cli', '--profile', 'native-cli'],
  ]
  for (const argv of invalidOptionCases) {
    const res = parseAppleSigningRequestArgs(argv)
    assert.equal(res.args, undefined)
    assert.match(
      res.usageError ?? '',
      /Apple signing request arguments are invalid/,
    )
  }

  const incompatibleCases: string[][] = [
    ['--profile', 'other', '--binary', '/tmp/a', '--draft-release-id', '42'],
    ['--profile', 'native-cli', '--draft-release-id', '42'],
    [
      '--profile',
      'native-cli',
      '--binary',
      '/tmp/a',
      '--draft-release-id',
      '0',
    ],
    [
      '--profile',
      'native-cli',
      '--binary',
      '/tmp/a',
      '--draft-release-id',
      '1.5',
    ],
    [
      '--profile',
      'native-cli',
      '--binary',
      '/tmp/a',
      '--draft-release-id',
      'nope',
    ],
  ]
  for (const argv of incompatibleCases) {
    const res = parseAppleSigningRequestArgs(argv)
    assert.equal(res.args, undefined)
    assert.match(
      res.usageError ?? '',
      /Apple signing request arguments do not match the supported profile/,
    )
  }
})

test('uploadAppleSigningRequest uploads input and request artifacts and cleans up staging dir', async t => {
  const dir = createTempDir(t, 'vowen-signing-req-')
  const { binaryPath, sha256 } = createValidBinary(dir)
  const { api, calls } = createFakeApi({
    tagRef: { object: { type: 'tag', sha: 'tag-sha-1' } },
    annotatedTags: {
      'tag-sha-1': { object: { type: 'tag', sha: 'tag-sha-2' } },
      'tag-sha-2': { object: { type: 'commit', sha: SOURCE_SHA } },
    },
  })

  const uploads: Array<{ name: string; paths: string[] }> = []
  let stagingDir = ''
  const result = await uploadAppleSigningRequest(
    {
      profile: 'native-cli',
      binaryPath,
      destinationDraftReleaseId: DRAFT_RELEASE_ID,
    },
    {
      environment: validEnvironment(),
      api,
      upload: async (name, paths) => {
        uploads.push({ name, paths })
        if (uploads.length === 1) {
          stagingDir = paths[0]!
          assert.ok(existsSync(path.join(stagingDir, 'binary')))
          return INPUT_ARTIFACT_ID
        }
        assert.ok(existsSync(paths[0]!))
        return REQUEST_ARTIFACT_ID
      },
    },
  )

  const expectedRequestId = `${RUN_ID}-${RUN_ATTEMPT}-native-cli`
  assert.equal(
    result.inputArtifactName,
    `apple-signing-input-${expectedRequestId}`,
  )
  assert.equal(
    result.requestArtifactName,
    `apple-signing-request-${expectedRequestId}`,
  )
  assert.equal(result.requestArtifactId, REQUEST_ARTIFACT_ID)
  assert.deepEqual(result.request, {
    schemaVersion: 1,
    requestId: expectedRequestId,
    repository: REPO,
    sourceSha: SOURCE_SHA,
    producerRunId: RUN_ID,
    producerRunAttempt: RUN_ATTEMPT,
    inputArtifactId: INPUT_ARTIFACT_ID,
    inputArchiveSha256: INPUT_ARCHIVE_SHA256,
    files: [{ path: 'binary', sha256 }],
    profile: 'native-cli',
    destinationDraftReleaseId: DRAFT_RELEASE_ID,
  })
  assert.equal(existsSync(stagingDir), false)
  assert.equal(
    calls.some(
      call =>
        call.endpoint === `repos/${REPO}/releases/${DRAFT_RELEASE_ID}` &&
        call.options?.token === 'draft-token',
    ),
    true,
  )
})

test('uploadAppleSigningRequest supports draftApi override, environmentProvider, safeProcessEnv, and swallows cleanup failure', async t => {
  const dir = createTempDir(t, 'vowen-signing-env-')
  const { binaryPath } = createValidBinary(dir)
  const { api } = createFakeApi()

  let uploadIndex = 0
  const upload: AppleSigningRequestDependencies['upload'] = async () => {
    uploadIndex += 1
    return uploadIndex === 1 ? INPUT_ARTIFACT_ID : REQUEST_ARTIFACT_ID
  }

  const res1 = await uploadAppleSigningRequest(
    {
      profile: 'native-cli',
      binaryPath,
      destinationDraftReleaseId: DRAFT_RELEASE_ID,
    },
    {
      environmentProvider: () =>
        validEnvironment({ SIGNING_DRAFT_READ_TOKEN: undefined }),
      api,
      draftApi: api,
      upload,
      removeTree: async tree => {
        rmSync(tree, { recursive: true, force: true })
        throw new Error('cleanup failed')
      },
    },
  )
  assert.equal(res1.requestArtifactId, REQUEST_ARTIFACT_ID)

  uploadIndex = 0
  const envPatch = validEnvironment()
  const savedEnv = new Map<string, string | undefined>()
  for (const [key, val] of Object.entries(envPatch)) {
    savedEnv.set(key, process.env[key])
    if (val === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = val
    }
  }
  t.after(() => {
    for (const [key, prev] of savedEnv.entries()) {
      if (prev === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = prev
      }
    }
  })
  const res2 = await uploadAppleSigningRequest(
    {
      profile: 'native-cli',
      binaryPath,
      destinationDraftReleaseId: DRAFT_RELEASE_ID,
    },
    {
      api,
      upload,
    },
  )
  assert.equal(res2.requestArtifactId, REQUEST_ARTIFACT_ID)
})

test('uploadAppleSigningRequest validates config and producer environment', async t => {
  const dir = createTempDir(t, 'vowen-signing-cfg-')
  const { binaryPath } = createValidBinary(dir)
  const baseConfig: AppleSigningRequestConfig = {
    profile: 'native-cli',
    binaryPath,
    destinationDraftReleaseId: DRAFT_RELEASE_ID,
  }

  await assert.rejects(
    uploadAppleSigningRequest({ ...baseConfig, binaryPath: '  ' }),
    /Apple signing binary path is required/,
  )
  await assert.rejects(
    uploadAppleSigningRequest({ ...baseConfig, destinationDraftReleaseId: 0 }),
    /Destination draft release ID must be a positive integer/,
  )

  await assert.rejects(
    uploadAppleSigningRequest(baseConfig, {
      environmentProvider: () => undefined,
    }),
    /Apple signing producer context is invalid/,
  )

  const badEnvs: Array<Record<string, string | undefined>> = [
    { GITHUB_REPOSITORY: 'other/repo' },
    { GITHUB_REPOSITORY: ' example-org/code-sign ' },
    { GITHUB_SHA: 'not-a-sha' },
    { GITHUB_RUN_ID: '0' },
    { GITHUB_RUN_ATTEMPT: '1.5' },
    { GITHUB_REF: '' },
  ]
  for (const patch of badEnvs) {
    await assert.rejects(
      uploadAppleSigningRequest(baseConfig, {
        environment: validEnvironment(patch),
      }),
      /Apple signing producer context is invalid/,
    )
  }

  await assert.rejects(
    uploadAppleSigningRequest(baseConfig, {
      environment: validEnvironment({ SIGNING_DRAFT_READ_TOKEN: '' }),
    }),
    /Apple signing draft inspection token is unavailable/,
  )
})

test('uploadAppleSigningRequest rejects invalid GitHub API metadata and producer run mismatches', async t => {
  const dir = createTempDir(t, 'vowen-signing-run-')
  const { binaryPath } = createValidBinary(dir)
  const config: AppleSigningRequestConfig = {
    profile: 'native-cli',
    binaryPath,
    destinationDraftReleaseId: DRAFT_RELEASE_ID,
  }

  const runWithApi = (overrides: ApiOverrides) =>
    uploadAppleSigningRequest(config, {
      environment: validEnvironment(),
      api: createFakeApi(overrides).api,
    })

  await assert.rejects(
    runWithApi({ repo: Buffer.from('{bad json') }),
    /GitHub repository metadata is invalid/,
  )
  await assert.rejects(
    runWithApi({ repo: Buffer.from('[]') }),
    /GitHub repository metadata is invalid/,
  )

  await assert.rejects(
    runWithApi({ repo: { full_name: 'wrong/repo', default_branch: 'main' } }),
    /not running from its repository default branch/,
  )
  await assert.rejects(
    runWithApi({ repo: { full_name: REPO, default_branch: 'master' } }),
    /not running from its repository default branch/,
  )

  await assert.rejects(
    runWithApi({
      run: {
        id: RUN_ID,
        run_attempt: RUN_ATTEMPT,
        head_sha: SOURCE_SHA,
        head_branch: 'main',
        event: 'workflow_dispatch',
        path: WORKFLOW_PATH,
        repository: null,
        head_repository: { full_name: REPO },
      },
    }),
    /GitHub workflow run metadata is invalid/,
  )

  const baseRun = {
    id: RUN_ID,
    run_attempt: RUN_ATTEMPT,
    head_sha: SOURCE_SHA,
    head_branch: 'main',
    event: 'workflow_dispatch',
    path: WORKFLOW_PATH,
    repository: { full_name: REPO },
    head_repository: { full_name: REPO },
  }
  const mismatchedRuns = [
    { ...baseRun, id: 999 },
    { ...baseRun, run_attempt: 9 },
    { ...baseRun, head_sha: 'c'.repeat(40) },
    { ...baseRun, head_branch: 'other' },
    { ...baseRun, event: 'push' },
    { ...baseRun, path: '.github/workflows/other.yml' },
    { ...baseRun, repository: { full_name: 'other/repo' } },
    { ...baseRun, head_repository: { full_name: 'other/repo' } },
  ]
  for (const run of mismatchedRuns) {
    await assert.rejects(
      runWithApi({ run }),
      /workflow run does not match the configured producer context/,
    )
  }
})

test('uploadAppleSigningRequest validates draft release and tag resolution', async t => {
  const dir = createTempDir(t, 'vowen-signing-draft-')
  const { binaryPath } = createValidBinary(dir)
  const config: AppleSigningRequestConfig = {
    profile: 'native-cli',
    binaryPath,
    destinationDraftReleaseId: DRAFT_RELEASE_ID,
  }

  const runWithApi = (overrides: ApiOverrides) =>
    uploadAppleSigningRequest(config, {
      environment: validEnvironment(),
      api: createFakeApi(overrides).api,
    })

  await assert.rejects(
    runWithApi({
      release: { id: DRAFT_RELEASE_ID, draft: false, tag_name: 'v1.0.0-rc.1' },
    }),
    /existing draft release with a tag/,
  )
  await assert.rejects(
    runWithApi({
      release: { id: DRAFT_RELEASE_ID, draft: true, tag_name: '' },
    }),
    /existing draft release with a tag/,
  )
  await assert.rejects(
    runWithApi({
      tagRef: { object: { type: 'commit', sha: 'd'.repeat(40) } },
    }),
    /tag does not target the producer source commit/,
  )
  await assert.rejects(
    runWithApi({
      tagRef: { object: { type: 'blob', sha: SOURCE_SHA } },
    }),
    /tag does not resolve to a source commit/,
  )

  const deepTags: Record<string, Record<string, unknown>> = {}
  for (let i = 0; i < 8; i += 1) {
    deepTags[`tag-${i}`] = { object: { type: 'tag', sha: `tag-${i + 1}` } }
  }
  await assert.rejects(
    runWithApi({
      tagRef: { object: { type: 'tag', sha: 'tag-0' } },
      annotatedTags: deepTags,
    }),
    /tag does not resolve to a source commit/,
  )
})

test('uploadAppleSigningRequest validates input binary file and uploaded artifacts', async t => {
  const dir = createTempDir(t, 'vowen-signing-input-')
  const { api } = createFakeApi()

  const subdir = path.join(dir, 'subdir')
  mkdirSync(subdir)
  await assert.rejects(
    uploadAppleSigningRequest(
      {
        profile: 'native-cli',
        binaryPath: subdir,
        destinationDraftReleaseId: DRAFT_RELEASE_ID,
      },
      { environment: validEnvironment(), api },
    ),
    /must be a regular, unlinked file/,
  )

  const targetFile = path.join(dir, 'real-bin')
  writeFileSync(targetFile, 'data')
  const symlinkPath = path.join(dir, 'link-bin')
  symlinkSync(targetFile, symlinkPath)
  await assert.rejects(
    uploadAppleSigningRequest(
      {
        profile: 'native-cli',
        binaryPath: symlinkPath,
        destinationDraftReleaseId: DRAFT_RELEASE_ID,
      },
      { environment: validEnvironment(), api },
    ),
    /must be a regular, unlinked file/,
  )

  const emptyFile = path.join(dir, 'empty-bin')
  writeFileSync(emptyFile, '')
  await assert.rejects(
    uploadAppleSigningRequest(
      {
        profile: 'native-cli',
        binaryPath: emptyFile,
        destinationDraftReleaseId: DRAFT_RELEASE_ID,
      },
      { environment: validEnvironment(), api },
    ),
    /must be between 1 byte/,
  )

  const oversizedStat = {
    isSymbolicLink: () => false,
    isFile: () => true,
    size: 64 * 1024 * 1024 + 1,
  } as Stats
  await assert.rejects(
    uploadAppleSigningRequest(
      {
        profile: 'native-cli',
        binaryPath: targetFile,
        destinationDraftReleaseId: DRAFT_RELEASE_ID,
      },
      {
        environment: validEnvironment(),
        api,
        lstat: async () => oversizedStat,
      },
    ),
    /must be between 1 byte/,
  )

  const smallStat = {
    isSymbolicLink: () => false,
    isFile: () => true,
    size: 4,
  } as Stats
  await assert.rejects(
    uploadAppleSigningRequest(
      {
        profile: 'native-cli',
        binaryPath: targetFile,
        destinationDraftReleaseId: DRAFT_RELEASE_ID,
      },
      {
        environment: validEnvironment(),
        api,
        lstat: async () => smallStat,
        readFile: async () => Buffer.alloc(0),
      },
    ),
    /changed outside its allowed size/,
  )

  await assert.rejects(
    uploadAppleSigningRequest(
      {
        profile: 'native-cli',
        binaryPath: targetFile,
        destinationDraftReleaseId: DRAFT_RELEASE_ID,
      },
      {
        environment: validEnvironment(),
        api,
        upload: async () => 0,
      },
    ),
    /Uploaded Apple signing input artifact ID is invalid/,
  )

  await assert.rejects(
    uploadAppleSigningRequest(
      {
        profile: 'native-cli',
        binaryPath: targetFile,
        destinationDraftReleaseId: DRAFT_RELEASE_ID,
      },
      {
        environment: validEnvironment(),
        api: createFakeApi({
          artifact: {
            id: INPUT_ARTIFACT_ID,
            name: `apple-signing-input-${RUN_ID}-${RUN_ATTEMPT}-native-cli`,
            expired: true,
            digest: `sha256:${INPUT_ARCHIVE_SHA256}`,
            workflow_run: { id: RUN_ID, head_sha: SOURCE_SHA },
          },
        }).api,
        upload: async () => INPUT_ARTIFACT_ID,
      },
    ),
    /artifact metadata does not match this workflow run/,
  )

  await assert.rejects(
    uploadAppleSigningRequest(
      {
        profile: 'native-cli',
        binaryPath: targetFile,
        destinationDraftReleaseId: DRAFT_RELEASE_ID,
      },
      {
        environment: validEnvironment(),
        api: createFakeApi({
          artifact: {
            id: INPUT_ARTIFACT_ID,
            name: `apple-signing-input-${RUN_ID}-${RUN_ATTEMPT}-native-cli`,
            expired: false,
            digest: 123,
            workflow_run: { id: RUN_ID, head_sha: SOURCE_SHA },
          },
        }).api,
        upload: async () => INPUT_ARTIFACT_ID,
      },
    ),
    /artifact metadata does not match this workflow run/,
  )

  let callNum = 0
  await assert.rejects(
    uploadAppleSigningRequest(
      {
        profile: 'native-cli',
        binaryPath: targetFile,
        destinationDraftReleaseId: DRAFT_RELEASE_ID,
      },
      {
        environment: validEnvironment(),
        api,
        upload: async () => {
          callNum += 1
          return callNum === 1 ? INPUT_ARTIFACT_ID : 0
        },
      },
    ),
    /Uploaded Apple signing request artifact ID is invalid/,
  )
})

test('main runs with explicit or process argv and CLI entrypoint handles --describe, --help, errors, and mocked execution', async t => {
  const dir = createTempDir(t, 'vowen-signing-main-')
  const { binaryPath } = createValidBinary(dir)
  const { api } = createFakeApi()

  await assert.rejects(
    main({ argv: ['--bad'] }),
    /Apple signing request arguments are invalid/,
  )

  let uploadCount = 0
  const result = await main({
    argv: [
      '--profile',
      'native-cli',
      '--binary',
      binaryPath,
      '--draft-release-id',
      String(DRAFT_RELEASE_ID),
      '--json',
    ],
    dependencies: {
      environment: validEnvironment(),
      api,
      upload: async () => {
        uploadCount += 1
        return uploadCount === 1 ? INPUT_ARTIFACT_ID : REQUEST_ARTIFACT_ID
      },
    },
  })
  assert.equal(result.exitCode, 0)
  assert.equal(result.data.requestArtifactId, REQUEST_ARTIFACT_ID)

  const savedArgv = process.argv
  t.after(() => {
    process.argv = savedArgv
  })
  process.argv = [
    process.execPath,
    scriptPath,
    '--profile',
    'native-cli',
    '--binary',
    binaryPath,
    '--draft-release-id',
    String(DRAFT_RELEASE_ID),
  ]
  uploadCount = 0
  const defaultArgvResult = await main({
    dependencies: {
      environment: validEnvironment(),
      api,
      upload: async () => {
        uploadCount += 1
        return uploadCount === 1 ? INPUT_ARTIFACT_ID : REQUEST_ARTIFACT_ID
      },
    },
  })
  assert.equal(defaultArgvResult.exitCode, 0)

  const describeRun = spawnSync(process.execPath, [scriptPath, '--describe'], {
    encoding: 'utf8',
  })
  assert.equal(describeRun.status, 0)
  assert.match(describeRun.stdout, /uploads a source-bound request/)

  const helpRun = spawnSync(process.execPath, [scriptPath, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpRun.status, 0)
  assert.match(helpRun.stdout, /Usage: pnpm run signing:request/)

  const badCliRun = spawnSync(process.execPath, [scriptPath, '--bad'], {
    encoding: 'utf8',
  })
  assert.equal(badCliRun.status, 1)
  assert.match(badCliRun.stderr, /Apple signing request arguments are invalid/)

  const mockDispatchPath = path.join(dir, 'mock-dispatch.mjs')
  const mockArtifactPath = path.join(dir, 'mock-artifact.mjs')
  const preloadPath = path.join(dir, 'preload.mjs')

  writeFileSync(
    mockDispatchPath,
    `export async function requestGithubDispatchApi(endpoint) {
  if (endpoint === 'repos/${REPO}') {
    return Buffer.from(JSON.stringify({ full_name: '${REPO}', default_branch: 'main' }))
  }
  if (endpoint === 'repos/${REPO}/actions/runs/${RUN_ID}') {
    return Buffer.from(JSON.stringify({
      id: ${RUN_ID},
      run_attempt: ${RUN_ATTEMPT},
      head_sha: '${SOURCE_SHA}',
      head_branch: 'main',
      event: 'workflow_dispatch',
      path: '${WORKFLOW_PATH}',
      repository: { full_name: '${REPO}' },
      head_repository: { full_name: '${REPO}' },
    }))
  }
  if (endpoint === 'repos/${REPO}/releases/${DRAFT_RELEASE_ID}') {
    return Buffer.from(JSON.stringify({
      id: ${DRAFT_RELEASE_ID},
      draft: true,
      tag_name: 'v1.0.0-rc.1',
    }))
  }
  if (endpoint === 'repos/${REPO}/git/ref/tags/v1.0.0-rc.1') {
    return Buffer.from(JSON.stringify({
      object: { type: 'commit', sha: '${SOURCE_SHA}' },
    }))
  }
  if (endpoint === 'repos/${REPO}/actions/artifacts/${INPUT_ARTIFACT_ID}') {
    return Buffer.from(JSON.stringify({
      id: ${INPUT_ARTIFACT_ID},
      name: 'apple-signing-input-${RUN_ID}-${RUN_ATTEMPT}-native-cli',
      expired: false,
      digest: 'sha256:${INPUT_ARCHIVE_SHA256}',
      workflow_run: { id: ${RUN_ID}, head_sha: '${SOURCE_SHA}' },
    }))
  }
  throw new Error('Unexpected endpoint: ' + endpoint)
}\n`,
  )
  writeFileSync(
    mockArtifactPath,
    `let count = 0
export async function uploadArtifact() {
  count += 1
  return count === 1 ? ${INPUT_ARTIFACT_ID} : ${REQUEST_ARTIFACT_ID}
}\n`,
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/signing-request.mts')) {
      if (specifier === '../github-dispatch.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(mockDispatchPath).href)} }
      }
      if (specifier === '../../artifact/client.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(mockArtifactPath).href)} }
      }
    }
    return nextResolve(specifier, ctx)
  },
})\n`,
  )

  const okCliRun = spawnSync(
    process.execPath,
    [
      '--import',
      preloadPath,
      scriptPath,
      '--profile',
      'native-cli',
      '--binary',
      binaryPath,
      '--draft-release-id',
      String(DRAFT_RELEASE_ID),
      '--json',
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, ...validEnvironment() },
    },
  )
  assert.equal(okCliRun.status, 0, okCliRun.stderr)
  const parsedOut = JSON.parse(okCliRun.stdout) as {
    exitCode: number
    data: { requestArtifactId: number }
  }
  assert.equal(parsedOut.exitCode, 0)
  assert.equal(parsedOut.data.requestArtifactId, REQUEST_ARTIFACT_ID)
  assert.equal(readdirSync(dir).includes('request.json'), false)
})
