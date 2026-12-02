import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { createZipArchive } from '../../../../../.vowen/scripts/artifact/zip.mts'
import {
  GITHUB_RELEASE_ASSET_ARTIFACT,
  GITHUB_RELEASE_ASSET_MANIFEST,
  GITHUB_RELEASE_ASSET_MAX_ARCHIVE_BYTES,
} from '../../../../../.vowen/scripts/release/github/asset-protocol.mts'
import type * as AssetsModule from '../../../../../.vowen/scripts/release/github/assets.mts'

const ASSETS_PATH = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/release/github/assets.mts',
    import.meta.url,
  ),
)
const ASSETS_URL = pathToFileURL(ASSETS_PATH).href
const MOCK_KEY = Symbol.for('vowen.test.releaseGithubAssetsMocks')

interface AssetsMockState {
  downloadGithubDispatchApi: (
    endpoint: string,
    destination: string,
    maxBytes: number,
    options?: Record<string, unknown>,
  ) => Promise<void>
  isMainModule: boolean
  logs: string[]
  requestGithubDispatchApi: (endpoint: string) => Promise<Buffer>
  runCapture: (
    cmd: string,
    args: string[],
    cwd: string,
  ) => Promise<{ stdout: string; code: number }>
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>
  scriptArgs: string[]
}

const mockState: AssetsMockState = {
  downloadGithubDispatchApi: async () => {
    throw new Error('Unexpected downloadGithubDispatchApi call')
  },
  isMainModule: true,
  logs: [],
  requestGithubDispatchApi: async () => {
    throw new Error('Unexpected requestGithubDispatchApi call')
  },
  runCapture: async () => ({
    stdout: `${'a'.repeat(40)}\n`,
    code: 0,
  }),
  runMainCalls: [],
  scriptArgs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:assets-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseGithubAssetsMocks')]
          export function isMainModule() {
            return state.isMainModule
          }
        `,
      }
    }
    if (url === 'mock:assets-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseGithubAssetsMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:assets-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseGithubAssetsMocks')]
          export function getScriptArgs() {
            return state.scriptArgs
          }
          export function getScriptLogger() {
            return {
              log(message) {
                state.logs.push(String(message))
              },
            }
          }
        `,
      }
    }
    if (url === 'mock:assets-registry-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseGithubAssetsMocks')]
          export function runCapture(cmd, args, cwd) {
            return state.runCapture(cmd, args, cwd)
          }
        `,
      }
    }
    if (url === 'mock:assets-github-dispatch') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseGithubAssetsMocks')]
          export function requestGithubDispatchApi(endpoint) {
            return state.requestGithubDispatchApi(endpoint)
          }
          export function downloadGithubDispatchApi(endpoint, destination, maxBytes, options) {
            return state.downloadGithubDispatchApi(endpoint, destination, maxBytes, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL
        ?.split('?')[0]
        ?.endsWith('/.vowen/scripts/release/github/assets.mts')
    ) {
      if (specifier === '../../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:assets-is-main' }
      }
      if (specifier === '../../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:assets-run-main' }
      }
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:assets-script-output' }
      }
      if (specifier === '../../registry/shared.mts') {
        return { shortCircuit: true, url: 'mock:assets-registry-shared' }
      }
      if (specifier === '../../registry/github-dispatch.mts') {
        return { shortCircuit: true, url: 'mock:assets-github-dispatch' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const mod = (await import(ASSETS_URL)) as typeof AssetsModule
hooks.deregister()

const REPO = 'acme/widget'
const WORKFLOW = 'release-assets.yml'
const TAG = 'v1.2.3'
const SHA = '0123456789abcdef0123456789abcdef01234567'

function sha256Hex(data: Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex')
}

function makeArchive(
  options: {
    tag?: string
    runId?: number
    runAttempt?: number
    files?: Record<string, Buffer>
  } = {},
): Buffer {
  const files = options.files ?? { 'bundle.tgz': Buffer.from('release-bytes') }
  const manifest = {
    schemaVersion: 1,
    repository: REPO,
    workflow: `.github/workflows/${WORKFLOW}`,
    tag: options.tag ?? TAG,
    revision: SHA,
    runId: options.runId ?? 101,
    runAttempt: options.runAttempt ?? 1,
    assets: Object.entries(files).map(([filePath, data]) => ({
      path: filePath,
      size: data.length,
      sha256: sha256Hex(data),
    })),
  }
  return createZipArchive([
    {
      name: GITHUB_RELEASE_ASSET_MANIFEST,
      data: Buffer.from(JSON.stringify(manifest), 'utf8'),
    },
    ...Object.entries(files).map(([name, data]) => ({ name, data })),
  ])
}

function makeRun(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: 101,
    event: 'push',
    path: `.github/workflows/${WORKFLOW}@refs/tags/${TAG}`,
    head_sha: SHA,
    status: 'completed',
    conclusion: 'success',
    run_attempt: 1,
    repository: { full_name: REPO },
    head_repository: { full_name: REPO },
    ...overrides,
  }
}

function makeArtifact(
  archive: Buffer,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    name: GITHUB_RELEASE_ASSET_ARTIFACT,
    id: 500,
    expired: false,
    workflow_run: { id: 101 },
    size_in_bytes: archive.length,
    digest: `sha256:${sha256Hex(archive)}`,
    ...overrides,
  }
}

function withTemporaryEnv(
  t: test.TestContext,
  entries: Record<string, string | undefined>,
): void {
  const previous = new Map<string, string | undefined>()
  for (const [key, value] of Object.entries(entries)) {
    previous.set(key, process.env[key])
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  t.after(() => {
    for (const [key, value] of previous.entries()) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  })
}

test('verifyGithubReleaseAssetProducerContext validates tag push context', () => {
  assert.doesNotThrow(() =>
    mod.verifyGithubReleaseAssetProducerContext({
      eventName: 'push',
      ref: `refs/tags/${TAG}`,
      tag: TAG,
    }),
  )

  assert.throws(
    () =>
      mod.verifyGithubReleaseAssetProducerContext({
        eventName: 'workflow_dispatch',
        ref: `refs/tags/${TAG}`,
        tag: TAG,
      }),
    /GitHub release asset producer rejected this event/u,
  )

  assert.throws(
    () =>
      mod.verifyGithubReleaseAssetProducerContext({
        eventName: 'push',
        ref: 'refs/heads/main',
        tag: TAG,
      }),
    /GitHub release asset producer rejected this event/u,
  )
})

test('collectGithubReleaseAssets polls and resolves default API helpers', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'release-assets-collect-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const archive = makeArchive()
  let runsCalls = 0
  mockState.requestGithubDispatchApi = async endpoint => {
    if (endpoint.includes('/runs?')) {
      runsCalls += 1
      return Buffer.from(
        JSON.stringify({
          workflow_runs: [
            runsCalls === 1
              ? makeRun({ status: 'in_progress', conclusion: null })
              : makeRun(),
          ],
        }),
        'utf8',
      )
    }
    if (endpoint.includes('/artifacts?')) {
      return Buffer.from(
        JSON.stringify({
          artifacts: [makeArtifact(archive)],
        }),
        'utf8',
      )
    }
    throw new Error(`Unexpected endpoint: ${endpoint}`)
  }
  mockState.downloadGithubDispatchApi = async (_endpoint, destination) => {
    writeFileSync(destination, archive)
  }

  const files = await mod.collectGithubReleaseAssets({
    repository: REPO,
    workflow: WORKFLOW,
    tag: TAG,
    sha: SHA,
    destinationRoot: dir,
    wait: async () => {},
  })
  assert.equal(runsCalls, 2)
  assert.equal(files.length, 1)
  assert.equal(readFileSync(files[0]!, 'utf8'), 'release-bytes')
})

test('collectGithubReleaseAssets handles failure, deadline, and verification errors', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'release-assets-errors-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  // Immediate deadline expiration.
  await assert.rejects(
    () =>
      mod.collectGithubReleaseAssets({
        repository: REPO,
        workflow: WORKFLOW,
        tag: TAG,
        sha: SHA,
        destinationRoot: dir,
        deadlineMs: Date.now() - 1,
      }),
    /GitHub release asset deadline expired\./u,
  )

  // Non-array workflow_runs listing.
  await assert.rejects(
    () =>
      mod.collectGithubReleaseAssets({
        repository: REPO,
        workflow: WORKFLOW,
        tag: TAG,
        sha: SHA,
        destinationRoot: dir,
        apiJson: async () => ({ workflow_runs: null }),
      }),
    /GitHub release asset deadline expired\./u,
  )

  // Single failed run with explicit conclusion and with missing conclusion.
  for (const conclusion of ['failure', undefined]) {
    await assert.rejects(
      () =>
        mod.collectGithubReleaseAssets({
          repository: REPO,
          workflow: WORKFLOW,
          tag: TAG,
          sha: SHA,
          destinationRoot: dir,
          apiJson: async () => ({
            workflow_runs: [makeRun({ conclusion })],
          }),
        }),
      new RegExp(
        `Saw ${conclusion ?? 'no conclusion'}; wanted success\\.`,
        'u',
      ),
    )
  }

  // Multiple runs where one fails and another lacks the matching artifact, using default wait.
  await assert.rejects(
    () =>
      mod.collectGithubReleaseAssets({
        repository: REPO,
        workflow: WORKFLOW,
        tag: TAG,
        sha: SHA,
        destinationRoot: dir,
        deadlineMs: Date.now() + 15,
        apiJson: async endpoint => {
          if (endpoint.includes('/runs?')) {
            return {
              workflow_runs: [
                makeRun({ id: 101, conclusion: 'cancelled' }),
                makeRun({ id: 102 }),
              ],
            }
          }
          return { artifacts: 'not-an-array' }
        },
      }),
    /GitHub release asset deadline expired\./u,
  )

  // Multiple artifacts named github-release-assets in one run.
  const archive = makeArchive()
  await assert.rejects(
    () =>
      mod.collectGithubReleaseAssets({
        repository: REPO,
        workflow: WORKFLOW,
        tag: TAG,
        sha: SHA,
        destinationRoot: dir,
        apiJson: async endpoint =>
          endpoint.includes('/runs?')
            ? { workflow_runs: [makeRun()] }
            : { artifacts: [makeArtifact(archive), makeArtifact(archive)] },
      }),
    /Saw 2 artifacts named github-release-assets; wanted exactly one\./u,
  )

  // Oversized downloaded archive check.
  const oversizedBuffer = Buffer.alloc(0)
  Object.defineProperty(oversizedBuffer, 'length', {
    value: GITHUB_RELEASE_ASSET_MAX_ARCHIVE_BYTES + 1,
  })
  await assert.rejects(
    () =>
      mod.collectGithubReleaseAssets({
        repository: REPO,
        workflow: WORKFLOW,
        tag: TAG,
        sha: SHA,
        destinationRoot: dir,
        apiJson: async endpoint =>
          endpoint.includes('/runs?')
            ? { workflow_runs: [makeRun()] }
            : { artifacts: [makeArtifact(archive)] },
        apiBytes: async () => oversizedBuffer,
      }),
    /GitHub release asset archive exceeds the vowen limit\./u,
  )

  // Archive digest mismatch.
  await assert.rejects(
    () =>
      mod.collectGithubReleaseAssets({
        repository: REPO,
        workflow: WORKFLOW,
        tag: TAG,
        sha: SHA,
        destinationRoot: dir,
        apiJson: async endpoint =>
          endpoint.includes('/runs?')
            ? { workflow_runs: [makeRun()] }
            : { artifacts: [makeArtifact(archive)] },
        apiBytes: async () => Buffer.from('tampered'),
      }),
    /Saw bytes that do not match the artifact-service digest/u,
  )

  // Archive tag mismatch skips the run until deadline.
  const wrongTagArchive = makeArchive({ tag: 'v0.0.1' })
  let tagChecked = false
  await assert.rejects(
    () =>
      mod.collectGithubReleaseAssets({
        repository: REPO,
        workflow: WORKFLOW,
        tag: TAG,
        sha: SHA,
        destinationRoot: dir,
        deadlineMs: Date.now() + 50,
        apiJson: async endpoint =>
          endpoint.includes('/runs?')
            ? { workflow_runs: [makeRun()] }
            : { artifacts: [makeArtifact(wrongTagArchive)] },
        apiBytes: async () => wrongTagArchive,
        wait: async () => {
          tagChecked = true
          throw new Error('stop-poll')
        },
      }),
    /stop-poll/u,
  )
  assert.equal(tagChecked, true)

  // Duplicate successful runs for the same SHA/tag.
  const secondArchive = makeArchive({ runId: 102, runAttempt: 1 })
  await assert.rejects(
    () =>
      mod.collectGithubReleaseAssets({
        repository: REPO,
        workflow: WORKFLOW,
        tag: TAG,
        sha: SHA,
        destinationRoot: dir,
        apiJson: async endpoint => {
          if (endpoint.includes('/runs?')) {
            return {
              workflow_runs: [makeRun({ id: 101 }), makeRun({ id: 102 })],
            }
          }
          if (endpoint.includes('/runs/101/')) {
            return { artifacts: [makeArtifact(archive)] }
          }
          return {
            artifacts: [
              makeArtifact(secondArchive, {
                id: 501,
                workflow_run: { id: 102 },
              }),
            ],
          }
        },
        apiBytes: async endpoint =>
          endpoint.includes('/500/') ? archive : secondArchive,
      }),
    /Saw multiple successful artifacts/u,
  )
})

test('assets.mts main prepares and consumes release assets via runMain', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'release-assets-main-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.equal(mockState.runMainCalls.length, 1)
  const mainFn = mockState.runMainCalls[0]!.fn

  // Missing required env var in prepare mode.
  mockState.scriptArgs = ['--prepare']
  withTemporaryEnv(t, { RUNNER_TEMP: '' })
  await assert.rejects(
    () => mainFn(),
    /GitHub release asset input is missing\. Where: RUNNER_TEMP\./u,
  )

  // Invalid GITHUB_WORKFLOW_REF in prepare mode.
  const sourceAsset = path.join(dir, 'asset.tar.gz')
  writeFileSync(sourceAsset, 'asset-data', 'utf8')
  const githubOutput = path.join(dir, 'github-output.txt')
  writeFileSync(githubOutput, '', 'utf8')
  withTemporaryEnv(t, {
    RUNNER_TEMP: dir,
    RELEASE_TAG: TAG,
    GITHUB_EVENT_NAME: 'push',
    GITHUB_REF: `refs/tags/${TAG}`,
    RELEASE_ASSETS: `${sourceAsset}\r\n\r\n`,
    GITHUB_REPOSITORY: REPO,
    GITHUB_WORKFLOW_REF: 'invalid-workflow-ref',
    GITHUB_RUN_ID: '101',
    GITHUB_RUN_ATTEMPT: '1',
    GITHUB_OUTPUT: githubOutput,
  })
  await assert.rejects(
    () => mainFn(),
    /GITHUB_WORKFLOW_REF does not name a canonical workflow\./u,
  )

  // Successful prepare mode.
  mockState.runCapture = async () => ({ stdout: `${SHA}\n`, code: 0 })
  withTemporaryEnv(t, {
    GITHUB_WORKFLOW_REF: `https://github.com/${REPO}/.github/workflows/${WORKFLOW}@refs/tags/${TAG}`,
  })
  await mainFn()
  const prepareOut = readFileSync(githubOutput, 'utf8')
  assert.match(prepareOut, /^path=.+github-release-assets-/u)
  const stagedPath = prepareOut.trim().replace(/^path=/u, '')
  assert.equal(existsSync(path.join(stagedPath, 'asset.tar.gz')), true)

  // Consume mode.
  mockState.scriptArgs = []
  mockState.logs = []
  writeFileSync(githubOutput, '', 'utf8')
  const archive = makeArchive({
    files: { 'asset.tar.gz': Buffer.from('consumed-bytes') },
  })
  mockState.requestGithubDispatchApi = async endpoint =>
    endpoint.includes('/runs?')
      ? Buffer.from(JSON.stringify({ workflow_runs: [makeRun()] }), 'utf8')
      : Buffer.from(
          JSON.stringify({ artifacts: [makeArtifact(archive)] }),
          'utf8',
        )
  mockState.downloadGithubDispatchApi = async (_endpoint, destination) => {
    writeFileSync(destination, archive)
  }
  withTemporaryEnv(t, {
    RELEASE_ASSET_WORKFLOW: WORKFLOW,
    GITHUB_REPOSITORY: REPO,
    RELEASE_TAG: TAG,
    RELEASE_REVISION: SHA,
    RUNNER_TEMP: dir,
    GITHUB_OUTPUT: githubOutput,
  })
  await mainFn()
  const consumeOut = readFileSync(githubOutput, 'utf8')
  assert.match(consumeOut, /^assets<<release_assets_/u)
  assert.match(consumeOut, /asset\.tar\.gz/u)
  assert.deepEqual(mockState.logs, ['Verified 1 GitHub release asset(s).'])
})

test('assets.mts CLI answers --help safely in subprocess', () => {
  const result = spawnSync(process.execPath, [ASSETS_PATH, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(result.status, 0, result.stderr)
  assert.match(
    result.stdout,
    /Usage: node \.vowen\/scripts\/release\/github\/assets\.mts/u,
  )
})
