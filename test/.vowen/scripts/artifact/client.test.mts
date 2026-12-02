import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { withEnv } from '../../../../.vowen/scripts/env/rewire.mts'
import { safeDeleteSync as realSafeDeleteSync } from '../../../../.vowen/scripts/fs/safe.mts'

import type {
  HttpRequestOptions,
  HttpResponse,
} from '../../../../.vowen/scripts/http-request.mts'
import type {
  HttpDownloadOptions,
  HttpDownloadResult,
} from '../../../../.vowen/scripts/http-request/download/download-types.mts'

const CLIENT_URL = new URL(
  '../../../../.vowen/scripts/artifact/client.mts',
  import.meta.url,
).href
const HTTP_REQUEST_URL = new URL(
  '../../../../.vowen/scripts/http-request.mts',
  import.meta.url,
).href
const MOCK_KEY = Symbol.for('vowen.artifact.client.test.mockState')

interface RecordedHttpCall {
  options: HttpRequestOptions | undefined
  url: string
}

interface RecordedDownloadCall {
  destPath: string
  options: HttpDownloadOptions | undefined
  url: string
}

interface MockState {
  downloadCalls: RecordedDownloadCall[]
  downloadImpl: (
    url: string,
    destPath: string,
    options?: HttpDownloadOptions | undefined,
  ) => Promise<HttpDownloadResult>
  httpCalls: RecordedHttpCall[]
  httpImpl: (
    url: string,
    options?: HttpRequestOptions | undefined,
  ) => Promise<HttpResponse>
  realSafeDeleteSync: typeof realSafeDeleteSync
  throwOnSafeDelete: boolean
}

function makeResponse(
  jsonBody: unknown = {},
  overrides: Partial<HttpResponse> = {},
): HttpResponse {
  const body = overrides.body ?? Buffer.from(JSON.stringify(jsonBody), 'utf8')
  return {
    arrayBuffer: () =>
      body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
    body,
    headers: {},
    json<T = unknown>(): T {
      return JSON.parse(body.toString('utf8')) as T
    },
    ok: true,
    status: 200,
    statusText: 'OK',
    text: () => body.toString('utf8'),
    ...overrides,
  }
}

const mockState: MockState = {
  downloadCalls: [],
  downloadImpl: async (_url, destPath) => ({
    path: destPath,
    sha256: '0'.repeat(64),
    size: 0,
  }),
  httpCalls: [],
  httpImpl: async () => makeResponse(),
  realSafeDeleteSync,
  throwOnSafeDelete: false,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const REQUEST_MOCK_URL = `${pathToFileURL(new URL('../../../../.vowen/scripts/http-request/request.mts', import.meta.url).pathname).href}?vowen-artifact-client-mock`
const DOWNLOAD_MOCK_URL = `${pathToFileURL(new URL('../../../../.vowen/scripts/http-request/download/download.mts', import.meta.url).pathname).href}?vowen-artifact-client-mock`
const SAFE_FS_MOCK_URL = `${pathToFileURL(new URL('../../../../.vowen/scripts/fs/safe.mts', import.meta.url).pathname).href}?vowen-artifact-client-mock`

registerHooks({
  load(url, context, nextLoad) {
    if (url === REQUEST_MOCK_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
const state = globalThis[Symbol.for('vowen.artifact.client.test.mockState')]
export async function httpRequest(url, options) {
  state.httpCalls.push({ url, options })
  return await state.httpImpl(url, options)
}
`,
      }
    }
    if (url === DOWNLOAD_MOCK_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
const state = globalThis[Symbol.for('vowen.artifact.client.test.mockState')]
export async function httpDownload(url, destPath, options) {
  state.downloadCalls.push({ url, destPath, options })
  return await state.downloadImpl(url, destPath, options)
}
`,
      }
    }
    if (url === SAFE_FS_MOCK_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
const state = globalThis[Symbol.for('vowen.artifact.client.test.mockState')]
export function safeDeleteSync(target, options) {
  if (state.throwOnSafeDelete) {
    throw new Error('simulated cleanup failure')
  }
  return state.realSafeDeleteSync(target, options)
}
`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL === HTTP_REQUEST_URL &&
      specifier === './http-request/request.mts'
    ) {
      return { shortCircuit: true, url: REQUEST_MOCK_URL }
    }
    if (context.parentURL === CLIENT_URL) {
      if (specifier === '../http-request/download/download.mts') {
        return { shortCircuit: true, url: DOWNLOAD_MOCK_URL }
      }
      if (specifier === '../fs/safe.mts') {
        return { shortCircuit: true, url: SAFE_FS_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  ARTIFACT_DOWNLOAD_TIMEOUT_MS,
  ARTIFACT_SINGLE_UPLOAD_MAX_BYTES,
  ARTIFACT_TWIRP_SERVICE,
  ARTIFACT_UPLOAD_TIMEOUT_MS,
  assertEntryWithinDest,
  collectZipEntries,
  commonAncestorDir,
  createZipArchive,
  createZipFile,
  downloadArtifact,
  getSignedArtifactUrl,
  listArtifacts,
  resolveArtifactOwnerIds,
  uploadArtifact,
  uploadArtifactZip,
} = await import('../../../../.vowen/scripts/artifact/client.mts')

function resetMocks(): void {
  mockState.httpCalls.length = 0
  mockState.httpImpl = async () => makeResponse()
  mockState.downloadCalls.length = 0
  mockState.downloadImpl = async (_url, destPath) => ({
    path: destPath,
    sha256: '0'.repeat(64),
    size: 0,
  })
  mockState.throwOnSafeDelete = false
}

function makeRuntimeToken(runId = 'run-123', jobId = 'job-456'): string {
  const payload = Buffer.from(
    JSON.stringify({ scp: `Actions.Results:${runId}:${jobId}` }),
    'utf8',
  ).toString('base64url')
  return `hdr.${payload}.sig`
}

async function withProcessEnv<T>(
  overrides: Record<string, string | undefined>,
  fn: () => Promise<T>,
): Promise<T> {
  const previous = new Map<string, string | undefined>()
  for (const [key, value] of Object.entries(overrides)) {
    previous.set(key, process.env[key])
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  try {
    return await fn()
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  }
}

function makeRuntimeEnv(
  extra: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  return {
    ACTIONS_RESULTS_URL: 'https://results.example.test',
    ACTIONS_RUNTIME_TOKEN: makeRuntimeToken(),
    ...extra,
  }
}

test('exports expected constants and re-exported helpers', () => {
  assert.equal(ARTIFACT_SINGLE_UPLOAD_MAX_BYTES, 5 * 1024 * 1024 * 1024)
  assert.equal(ARTIFACT_DOWNLOAD_TIMEOUT_MS, 10 * 60 * 1000)
  assert.equal(ARTIFACT_UPLOAD_TIMEOUT_MS, 30 * 60 * 1000)
  assert.equal(
    ARTIFACT_TWIRP_SERVICE,
    'github.actions.results.api.v1.ArtifactService',
  )
  assert.equal(typeof createZipArchive, 'function')
  assert.equal(typeof createZipFile, 'function')
})

test('commonAncestorDir handles empty, file, directory, nested, and root-bounded paths', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ancestor-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.equal(commonAncestorDir([]), '.')

  const nestedDir = path.join(dir, 'sub', 'deep')
  mkdirSync(nestedDir, { recursive: true })
  const topFile = path.join(dir, 'root.txt')
  const deepFile = path.join(nestedDir, 'leaf.txt')
  writeFileSync(topFile, 'top')
  writeFileSync(deepFile, 'leaf')

  assert.equal(commonAncestorDir([topFile]), path.resolve(dir))
  assert.equal(commonAncestorDir([nestedDir]), path.resolve(nestedDir))
  assert.equal(commonAncestorDir([deepFile, topFile]), path.resolve(dir))
  assert.equal(commonAncestorDir([nestedDir, dir]), path.resolve(dir))
  assert.equal(commonAncestorDir(['/bin', '/usr']), '/')
})

test('collectZipEntries gathers unique regular files and enforces validation guards', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-collect-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.throws(
    () => collectZipEntries([path.join(dir, 'missing.txt')]),
    err =>
      err instanceof Error &&
      (err as { code?: string }).code === 'ERR_ARTIFACT_NO_FILES',
  )

  const emptyDir = path.join(dir, 'empty')
  mkdirSync(path.join(emptyDir, 'sub'), { recursive: true })
  assert.throws(
    () => collectZipEntries([emptyDir]),
    err =>
      err instanceof Error &&
      (err as { code?: string }).code === 'ERR_ARTIFACT_NO_FILES',
  )

  const stageDir = path.join(dir, 'stage')
  mkdirSync(path.join(stageDir, 'nested'), { recursive: true })
  const aPath = path.join(stageDir, 'a.txt')
  const bPath = path.join(stageDir, 'nested', 'b.txt')
  writeFileSync(aPath, 'alpha')
  writeFileSync(bPath, 'beta')

  const fifoPath = path.join(stageDir, 'pipe.fifo')
  const mkfifoResult = spawnSync('mkfifo', [fifoPath])
  assert.equal(mkfifoResult.status, 0)

  const entries = collectZipEntries([
    stageDir,
    aPath,
    path.join(dir, 'does-not-exist'),
  ])
  assert.deepEqual(entries.map(entry => entry.name).toSorted(), [
    'a.txt',
    'nested/b.txt',
  ])

  const linkPath = path.join(dir, 'link.txt')
  symlinkSync(aPath, linkPath)
  assert.throws(
    () => collectZipEntries([linkPath]),
    /Artifact input is a symbolic link\./,
  )
})

test('uploadArtifactZip validates max size, sends PUT request, and wraps HTTP failures', async t => {
  resetMocks()
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-upload-zip-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const zipPath = path.join(dir, 'artifact.zip')
  writeFileSync(zipPath, 'zip-bytes')

  await assert.rejects(
    () =>
      uploadArtifactZip(
        'https://blob.example.test/upload',
        zipPath,
        ARTIFACT_SINGLE_UPLOAD_MAX_BYTES + 1,
      ),
    /too large for a single upload/,
  )
  assert.equal(mockState.httpCalls.length, 0)

  await uploadArtifactZip('https://blob.example.test/upload', zipPath, 9)
  assert.equal(mockState.httpCalls.length, 1)
  const call = mockState.httpCalls[0]!
  assert.equal(call.url, 'https://blob.example.test/upload')
  assert.equal(call.options?.method, 'PUT')
  assert.equal(call.options?.throwOnError, true)
  assert.equal(call.options?.timeout, ARTIFACT_UPLOAD_TIMEOUT_MS)
  assert.deepEqual(call.options?.headers, {
    'content-length': '9',
    'x-ms-blob-type': 'BlockBlob',
  })
  // Drain the ReadStream body so no open file handle lingers on the temp file.
  const bodyStream = call.options?.body as NodeJS.ReadableStream
  bodyStream.resume()
  await new Promise<void>(resolve => {
    bodyStream.once('close', () => resolve())
  })

  mockState.httpImpl = async (_url, options) => {
    const stream = options?.body as NodeJS.ReadableStream | undefined
    if (stream) {
      stream.resume()
      await new Promise<void>(resolve => {
        stream.once('close', () => resolve())
      })
    }
    throw new Error('socket hang up')
  }
  await assert.rejects(
    () => uploadArtifactZip('https://blob.example.test/upload', zipPath, 9),
    /Artifact transfer failed\./,
  )
})

test('uploadArtifact creates, uploads, finalizes, handles errors, and cleans up temp dirs', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-upload-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const runnerTemp = path.join(dir, 'runner-temp')
  mkdirSync(runnerTemp, { recursive: true })
  const stageFile = path.join(dir, 'payload.txt')
  writeFileSync(stageFile, 'hello artifact')

  // Happy path with RUNNER_TEMP + retentionDays
  resetMocks()
  mockState.httpImpl = async (url, options) => {
    if (url.endsWith('/CreateArtifact')) {
      return makeResponse({
        ok: true,
        signedUploadUrl: 'https://blob.example.test/sas-put',
      })
    }
    if (url === 'https://blob.example.test/sas-put') {
      const stream = options?.body as NodeJS.ReadableStream
      stream.resume()
      await new Promise<void>(resolve => {
        stream.once('close', () => resolve())
      })
      return makeResponse({})
    }
    if (url.endsWith('/FinalizeArtifact')) {
      return makeResponse({ artifactId: '42', ok: true })
    }
    throw new Error(`Unexpected URL: ${url}`)
  }

  const artifactId = await withProcessEnv(
    {
      ACTIONS_RESULTS_URL: 'https://results.example.test',
      ACTIONS_RUNTIME_TOKEN: makeRuntimeToken(),
    },
    () =>
      withEnv({ RUNNER_TEMP: runnerTemp }, () =>
        uploadArtifact('dist-pkg', [stageFile], { retentionDays: 7 }),
      ),
  )
  assert.equal(artifactId, 42)
  assert.equal(readdirSync(runnerTemp).length, 0)

  const createPayload = JSON.parse(
    mockState.httpCalls[0]!.options?.body as string,
  ) as Record<string, unknown>
  assert.equal(createPayload['name'], 'dist-pkg')
  assert.equal(typeof createPayload['expires_at'], 'string')

  // CreateArtifact failure (ok=false or missing signedUploadUrl)
  resetMocks()
  mockState.httpImpl = async () => makeResponse({ ok: false })
  await assert.rejects(
    () =>
      withProcessEnv(makeRuntimeEnv(), () =>
        withEnv({ RUNNER_TEMP: runnerTemp }, () =>
          uploadArtifact('dist-pkg', [stageFile]),
        ),
      ),
    /Creating the artifact container failed\./,
  )

  // FinalizeArtifact failure (ok=true, artifactId missing) and fallback os.tmpdir()
  resetMocks()
  mockState.httpImpl = async (url, options) => {
    if (url.endsWith('/CreateArtifact')) {
      return makeResponse({
        ok: true,
        signedUploadUrl: 'https://blob.example.test/sas-put',
      })
    }
    if (url === 'https://blob.example.test/sas-put') {
      const stream = options?.body as NodeJS.ReadableStream
      stream.resume()
      await new Promise<void>(resolve => {
        stream.once('close', () => resolve())
      })
      return makeResponse({})
    }
    return makeResponse({ ok: true })
  }
  await assert.rejects(
    () =>
      withProcessEnv(makeRuntimeEnv(), () =>
        withEnv({ RUNNER_TEMP: undefined }, () =>
          uploadArtifact('dist-pkg', [stageFile]),
        ),
      ),
    /Finalizing the artifact upload failed\./,
  )

  // Cleanup error inside finally is swallowed
  resetMocks()
  mockState.throwOnSafeDelete = true
  mockState.httpImpl = async (url, options) => {
    if (url.endsWith('/CreateArtifact')) {
      return makeResponse({
        ok: true,
        signedUploadUrl: 'https://blob.example.test/sas-put',
      })
    }
    if (url === 'https://blob.example.test/sas-put') {
      const stream = options?.body as NodeJS.ReadableStream
      stream.resume()
      await new Promise<void>(resolve => {
        stream.once('close', () => resolve())
      })
      return makeResponse({})
    }
    return makeResponse({ artifactId: 99, ok: true })
  }
  const idWithCleanupError = await withProcessEnv(makeRuntimeEnv(), () =>
    withEnv({ RUNNER_TEMP: runnerTemp }, () =>
      uploadArtifact('dist-pkg', [stageFile]),
    ),
  )
  assert.equal(idWithCleanupError, 99)
  assert.equal(readdirSync(runnerTemp).length > 0, true)
})

test('getSignedArtifactUrl returns signedUrl and throws when missing', async () => {
  const ids = {
    workflowJobRunBackendId: 'job-1',
    workflowRunBackendId: 'run-1',
  }

  resetMocks()
  mockState.httpImpl = async () =>
    makeResponse({ signedUrl: 'https://blob.example.test/get-sas' })
  const url = await withProcessEnv(makeRuntimeEnv(), () =>
    getSignedArtifactUrl(ids, 'bundle'),
  )
  assert.equal(url, 'https://blob.example.test/get-sas')

  resetMocks()
  mockState.httpImpl = async () => makeResponse({})
  await assert.rejects(
    () =>
      withProcessEnv(makeRuntimeEnv(), () =>
        getSignedArtifactUrl(ids, 'bundle'),
      ),
    /No artifact named 'bundle' in this run\./,
  )
})

test('assertEntryWithinDest permits safe paths and blocks traversal/escape', () => {
  assert.doesNotThrow(() => assertEntryWithinDest('file.txt', '/tmp/dest'))
  assert.doesNotThrow(() => assertEntryWithinDest('a/b/c.txt', '/tmp/dest'))
  assert.doesNotThrow(() => assertEntryWithinDest('.', '/tmp/dest'))

  assert.throws(
    () => assertEntryWithinDest('/etc/passwd', '/tmp/dest'),
    /absolute path/,
  )
  assert.throws(
    () => assertEntryWithinDest('../escape.txt', '/tmp/dest'),
    /parent-directory segment/,
  )
  assert.throws(
    () => assertEntryWithinDest('a\\..\\b.txt', '/tmp/dest'),
    /parent-directory segment/,
  )
  assert.throws(
    () => assertEntryWithinDest('foo', '/'),
    /escapes the destination \(zip-slip\)/,
  )
})

test('listArtifacts and resolveArtifactOwnerIds resolve owner ids and report missing artifacts', async () => {
  const callerIds = {
    workflowJobRunBackendId: 'caller-job',
    workflowRunBackendId: 'caller-run',
  }

  resetMocks()
  mockState.httpImpl = async () =>
    makeResponse({
      artifacts: [
        {
          databaseId: '1',
          name: 'other',
          size: '10',
          workflowJobRunBackendId: 'other-job',
          workflowRunBackendId: 'other-run',
        },
        {
          databaseId: '2',
          name: 'target',
          size: '20',
          workflowJobRunBackendId: 'owner-job',
          workflowRunBackendId: 'owner-run',
        },
      ],
    })

  const all = await withProcessEnv(makeRuntimeEnv(), () =>
    listArtifacts(callerIds),
  )
  assert.equal(all.length, 2)
  const listReqNoFilter = JSON.parse(
    mockState.httpCalls[0]!.options?.body as string,
  ) as Record<string, unknown>
  assert.equal(listReqNoFilter['name_filter'], undefined)

  const resolved = await withProcessEnv(makeRuntimeEnv(), () =>
    resolveArtifactOwnerIds(callerIds, 'target'),
  )
  assert.deepEqual(resolved, {
    workflowJobRunBackendId: 'owner-job',
    workflowRunBackendId: 'owner-run',
  })

  // Falls back to caller ids when response omits owner backend ids
  resetMocks()
  mockState.httpImpl = async () =>
    makeResponse({
      artifacts: [{ name: 'target' }],
    })
  const fallback = await withProcessEnv(makeRuntimeEnv(), () =>
    resolveArtifactOwnerIds(callerIds, 'target'),
  )
  assert.deepEqual(fallback, callerIds)

  // Throws when no matching artifact exists
  resetMocks()
  mockState.httpImpl = async () => makeResponse({ artifacts: [] })
  await assert.rejects(
    () =>
      withProcessEnv(makeRuntimeEnv(), () =>
        resolveArtifactOwnerIds(callerIds, 'missing'),
      ),
    /No artifact named 'missing' in this run\./,
  )
})

test('downloadArtifact downloads, extracts entries, and enforces zip-slip defense', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-download-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const runnerTemp = path.join(dir, 'runner-temp')
  mkdirSync(runnerTemp, { recursive: true })
  const destDir = path.join(dir, 'out')

  const validZip = createZipArchive([
    { data: Buffer.from('root content'), name: 'root.txt' },
    { data: Buffer.from('nested content'), name: 'sub/nested.txt' },
  ])

  const setupDownloadMocks = (zipBytes: Buffer) => {
    resetMocks()
    mockState.httpImpl = async url => {
      if (url.endsWith('/ListArtifacts')) {
        return makeResponse({
          artifacts: [
            {
              name: 'my-art',
              workflowJobRunBackendId: 'up-job',
              workflowRunBackendId: 'up-run',
            },
          ],
        })
      }
      if (url.endsWith('/GetSignedArtifactURL')) {
        return makeResponse({
          signedUrl: 'https://blob.example.test/download-sas',
        })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }
    mockState.downloadImpl = async (_url, archivePath) => {
      writeFileSync(archivePath, zipBytes)
      return {
        path: archivePath,
        sha256: '0'.repeat(64),
        size: zipBytes.length,
      }
    }
  }

  setupDownloadMocks(validZip)
  const written = await withProcessEnv(makeRuntimeEnv(), () =>
    withEnv({ RUNNER_TEMP: runnerTemp }, () =>
      downloadArtifact('my-art', destDir),
    ),
  )
  assert.deepEqual(written, ['root.txt', 'sub/nested.txt'])
  assert.equal(
    readFileSync(path.join(destDir, 'root.txt'), 'utf8'),
    'root content',
  )
  assert.equal(
    readFileSync(path.join(destDir, 'sub', 'nested.txt'), 'utf8'),
    'nested content',
  )
  assert.deepEqual(mockState.downloadCalls[0]?.options, {
    retries: 1,
    timeout: ARTIFACT_DOWNLOAD_TIMEOUT_MS,
  })

  // Fallback RUNNER_TEMP ?? '.' isolated to a temp cwd
  const cwdDir = path.join(dir, 'cwd')
  const cwdOut = path.join(dir, 'cwd-out')
  mkdirSync(cwdDir, { recursive: true })
  const prevCwd = process.cwd()
  process.chdir(cwdDir)
  t.after(() => process.chdir(prevCwd))

  setupDownloadMocks(validZip)
  const cwdWritten = await withProcessEnv(makeRuntimeEnv(), () =>
    withEnv({ RUNNER_TEMP: undefined }, () =>
      downloadArtifact('my-art', cwdOut),
    ),
  )
  assert.deepEqual(cwdWritten, ['root.txt', 'sub/nested.txt'])
  assert.equal(mockState.downloadCalls[0]?.destPath, 'artifact-my-art.zip')

  // Rejects traversal entry before writing
  const traversalZip = createZipArchive([
    { data: Buffer.from('bad'), name: '../evil.txt' },
  ])
  setupDownloadMocks(traversalZip)
  await assert.rejects(
    () =>
      withProcessEnv(makeRuntimeEnv(), () =>
        withEnv({ RUNNER_TEMP: runnerTemp }, () =>
          downloadArtifact('my-art', destDir),
        ),
      ),
    /parent-directory segment/,
  )

  // Exercises second containment guard inside downloadArtifact loop
  const singleZip = createZipArchive([
    { data: Buffer.from('x'), name: 'safe.txt' },
  ])
  setupDownloadMocks(singleZip)
  const origJoin = path.join.bind(path)
  t.mock.method(path, 'join', (...segments: string[]) => {
    if (segments[1] === 'safe.txt') {
      return origJoin(dir, 'outside', 'safe.txt')
    }
    return origJoin(...segments)
  })
  await assert.rejects(
    () =>
      withProcessEnv(makeRuntimeEnv(), () =>
        withEnv({ RUNNER_TEMP: runnerTemp }, () =>
          downloadArtifact('my-art', destDir),
        ),
      ),
    /What: zip-slip/,
  )
})
