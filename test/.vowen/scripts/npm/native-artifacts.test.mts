import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import {
  mkdirSync,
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
import { pathToFileURL } from 'node:url'

import { createZipArchive } from '../../../../.vowen/scripts/artifact/zip.mts'
import { withEnv } from '../../../../.vowen/scripts/env/rewire.mts'

const SOURCE_SHA = 'a'.repeat(40)
const PARENT_SHA = 'b'.repeat(40)
const REPO = 'vowen-dev/example'

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'npm-native-artifacts-'))

interface MockState {
  config: Record<string, unknown> | undefined
  downloadHandler: (
    endpoint: string,
    destination: string,
    maxBytes: number,
  ) => Promise<void>
  matrix: {
    include: Array<{
      customBuild: boolean
      platformId: string
      runner: string
      target: string
    }>
  }
  packages: Array<{ dir: string; generatorPath: string | undefined }>
  requestHandler: (endpoint: string) => Promise<Buffer>
  rootPath: string
  runCaptureCalls: Array<{ args: string[]; cmd: string; cwd: string }>
  runCaptureHandler: (
    cmd: string,
    args: string[],
    cwd: string,
  ) => Promise<{ code: number; stdout: string }>
}

const MOCK_KEY = Symbol.for('vowen.test.npmNativeArtifactsMocks')
const mockState: MockState = {
  config: undefined,
  downloadHandler: async () => {
    throw new Error('unexpected downloadGithubDispatchApi call')
  },
  matrix: { include: [] },
  packages: [],
  requestHandler: async () => {
    throw new Error('unexpected requestGithubDispatchApi call')
  },
  rootPath: tempRoot,
  runCaptureCalls: [],
  runCaptureHandler: async () => ({ code: 0, stdout: `${SOURCE_SHA}\n` }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:native-artifacts-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmNativeArtifactsMocks')]
          export function loadVowenConfig() {
            return state.config === undefined ? undefined : { value: state.config }
          }
        `,
      }
    }
    if (url === 'mock:native-artifacts-gh') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmNativeArtifactsMocks')]
          export async function requestGithubDispatchApi(endpoint) {
            return await state.requestHandler(endpoint)
          }
          export async function downloadGithubDispatchApi(endpoint, destination, maxBytes) {
            return await state.downloadHandler(endpoint, destination, maxBytes)
          }
        `,
      }
    }
    if (url === 'mock:native-artifacts-matrix') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmNativeArtifactsMocks')]
          export function resolveRepoNapiMatrix() {
            return state.matrix
          }
        `,
      }
    }
    if (url === 'mock:native-artifacts-workspace') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmNativeArtifactsMocks')]
          export function resolveNpmWorkspaceLayout() {
            return { packages: state.packages }
          }
        `,
      }
    }
    if (url === 'mock:native-artifacts-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmNativeArtifactsMocks')]
          export const rootPath = state.rootPath
          export async function runCapture(cmd, args, cwd) {
            state.runCaptureCalls.push({ cmd, args, cwd })
            return await state.runCaptureHandler(cmd, args, cwd)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/npm/native-artifacts.mts')
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:native-artifacts-paths' }
      }
      if (specifier === '../registry/github-dispatch.mts') {
        return { shortCircuit: true, url: 'mock:native-artifacts-gh' }
      }
      if (specifier === '../registry/napi-matrix.mts') {
        return { shortCircuit: true, url: 'mock:native-artifacts-matrix' }
      }
      if (specifier === '../registry/npm/workspace.mts') {
        return { shortCircuit: true, url: 'mock:native-artifacts-workspace' }
      }
      if (specifier === '../registry/shared.mts') {
        return { shortCircuit: true, url: 'mock:native-artifacts-shared' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  main,
  NATIVE_RECEIPT_NAME,
  NATIVE_RECEIPT_PATH,
  validateNativeArtifactSet,
  validateNativeBuildRun,
} = await import('../../../../.vowen/scripts/npm/native-artifacts.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { force: true, recursive: true })
})

function sha256Digest(buffer: Buffer): string {
  return `sha256:${crypto.hash('sha256', buffer)}`
}

function resetFixture(): { generatorPath: string; ownerDir: string } {
  const ownerDir = path.join(tempRoot, 'packages', 'core')
  const generatorPath = path.join(ownerDir, 'scripts', 'make-npm-dirs.mts')
  rmSync(path.join(tempRoot, '.cache'), { force: true, recursive: true })
  rmSync(ownerDir, { force: true, recursive: true })
  mkdirSync(path.dirname(generatorPath), { recursive: true })
  writeFileSync(generatorPath, 'export {}\n')

  mockState.config = {
    napi: {
      artifactFiles: {
        'addon.node': 'npm/{platformId}/addon.node',
      },
    },
  }
  mockState.matrix = {
    include: [
      {
        customBuild: false,
        platformId: 'darwin-arm64',
        runner: 'macos-15',
        target: 'darwin-arm64',
      },
    ],
  }
  mockState.packages = [{ dir: ownerDir, generatorPath }]
  mockState.runCaptureCalls.length = 0
  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: `${SOURCE_SHA}\n`,
  })
  return { generatorPath, ownerDir }
}

function validBuildRun(runId = 101, sourceSha = SOURCE_SHA) {
  return {
    conclusion: 'success',
    event: 'workflow_dispatch',
    head_repository: { full_name: REPO },
    head_sha: sourceSha,
    id: runId,
    path: '.github/workflows/publish-npm-addons.yml',
    repository: { full_name: REPO },
    status: 'completed',
  }
}

test('validateNativeArtifactSet verifies exact matrix match and digest format', () => {
  const validDigest = `sha256:${'f'.repeat(64)}`
  validateNativeArtifactSet(
    [{ digest: validDigest, id: 1, name: 'addons-darwin-arm64' }],
    ['darwin-arm64'],
  )

  assert.throws(
    () => validateNativeArtifactSet([], ['darwin-arm64']),
    /Native artifacts are incomplete/u,
  )
  assert.throws(
    () =>
      validateNativeArtifactSet(
        [
          { digest: validDigest, id: 1, name: 'addons-darwin-arm64' },
          { digest: validDigest, id: 1, name: 'addons-linux-x64' },
        ],
        ['darwin-arm64', 'linux-x64'],
      ),
    /Native artifacts are incomplete/u,
  )

  for (const bad of [
    { digest: validDigest, id: 1, name: 'addons-wrong' },
    { digest: validDigest, id: 0, name: 'addons-darwin-arm64' },
    { digest: validDigest, id: 1.5, name: 'addons-darwin-arm64' },
    { digest: 'sha256:short', id: 1, name: 'addons-darwin-arm64' },
  ]) {
    assert.throws(
      () => validateNativeArtifactSet([bad], ['darwin-arm64']),
      /Native artifact identity is invalid/u,
    )
  }
})

test('validateNativeBuildRun verifies workflow run provenance', () => {
  assert.equal(validateNativeBuildRun(validBuildRun(77), REPO, SOURCE_SHA), 77)

  const invalidCases = [
    { ...validBuildRun(), status: 'in_progress' },
    { ...validBuildRun(), conclusion: 'failure' },
    { ...validBuildRun(), event: 'push' },
    { ...validBuildRun(), path: '.github/workflows/other.yml' },
    { ...validBuildRun(), head_sha: PARENT_SHA },
    { ...validBuildRun(), repository: { full_name: 'other/repo' } },
    { ...validBuildRun(), head_repository: { full_name: 'other/repo' } },
    { ...validBuildRun(), id: 0 },
    { ...validBuildRun(), id: '101' },
  ]
  for (const run of invalidCases) {
    assert.throws(
      () => validateNativeBuildRun(run, REPO, SOURCE_SHA),
      /Native build is untrusted/u,
    )
  }
})

test('main returns early on empty matrix and validates owner and trusted source env', async () => {
  mockState.matrix = { include: [] }
  await main()

  resetFixture()
  mockState.packages = []
  await assert.rejects(
    () => main(),
    /Native artifact staging requires exactly one package generator owner/u,
  )

  resetFixture()
  await withEnv({ GITHUB_REPOSITORY: 'bad repo' }, async () => {
    await assert.rejects(() => main(), /Native artifact source is missing/u)
  })

  resetFixture()
  mockState.runCaptureHandler = async () => ({ code: 0, stdout: 'not-a-sha\n' })
  await withEnv({ GITHUB_REPOSITORY: REPO }, async () => {
    await assert.rejects(() => main(), /Native artifact source is missing/u)
  })
})

test('main stages artifacts from native workflow build and writes receipt', async () => {
  const { ownerDir } = resetFixture()
  mockState.config = undefined // also exercises default artifactFiles fallback
  mockState.matrix = {
    include: [
      {
        customBuild: false,
        platformId: 'darwin-arm64',
        runner: 'macos-15',
        target: 'darwin-arm64',
      },
    ],
  }

  const archive = createZipArchive([
    { data: Buffer.from('opentui-bytes'), name: 'opentui.node' },
    { data: Buffer.from('stuie-bytes'), name: 'stuie.node' },
  ])
  const digest = sha256Digest(archive)
  const artifact = { digest, id: 501, name: 'addons-darwin-arm64' }

  mockState.requestHandler = async endpoint => {
    if (
      endpoint.startsWith(
        `repos/${REPO}/actions/workflows/publish-npm-addons.yml/runs`,
      )
    ) {
      return Buffer.from(
        JSON.stringify({ workflow_runs: [validBuildRun(101)] }),
      )
    }
    if (endpoint === `repos/${REPO}/actions/runs/101`) {
      return Buffer.from(JSON.stringify(validBuildRun(101)))
    }
    if (endpoint === `repos/${REPO}/actions/runs/101/artifacts?per_page=100`) {
      return Buffer.from(
        JSON.stringify({ artifacts: [artifact], total_count: 1 }),
      )
    }
    if (endpoint === `repos/${REPO}/actions/artifacts/501`) {
      return Buffer.from(
        JSON.stringify({
          digest,
          expired: false,
          name: 'addons-darwin-arm64',
        }),
      )
    }
    throw new Error(`unexpected endpoint: ${endpoint}`)
  }
  mockState.downloadHandler = async (_endpoint, destination) => {
    writeFileSync(destination, archive)
  }

  await withEnv(
    { GITHUB_REPOSITORY: REPO, NATIVE_PUBLISH_RUN_ID: undefined },
    async () => {
      await main()
    },
  )

  assert.equal(
    readFileSync(path.join(ownerDir, 'npm/darwin-arm64/opentui.node'), 'utf8'),
    'opentui-bytes',
  )
  assert.equal(
    readFileSync(path.join(ownerDir, 'npm/darwin-arm64/stuie.node'), 'utf8'),
    'stuie-bytes',
  )
  const savedReceipt = JSON.parse(
    readFileSync(NATIVE_RECEIPT_PATH, 'utf8'),
  ) as {
    runId: number
    sourceSha: string
  }
  assert.equal(savedReceipt.runId, 101)
  assert.equal(savedReceipt.sourceSha, SOURCE_SHA)
})

test('main handles missing native run, incomplete listing, metadata/digest mismatch, run membership, and payload errors', async () => {
  resetFixture()

  // No matching workflow_runs
  mockState.requestHandler = async () =>
    Buffer.from(JSON.stringify({ workflow_runs: [] }))
  await withEnv(
    { GITHUB_REPOSITORY: REPO, NATIVE_PUBLISH_RUN_ID: undefined },
    async () => {
      await assert.rejects(
        () => main(),
        /No successful native build exists for this source SHA/u,
      )
    },
  )

  // Truncated artifact listing
  mockState.requestHandler = async endpoint => {
    if (endpoint.includes('/workflows/')) {
      return Buffer.from(
        JSON.stringify({ workflow_runs: [validBuildRun(101)] }),
      )
    }
    return Buffer.from(JSON.stringify({ artifacts: [], total_count: 2 }))
  }
  await withEnv(
    { GITHUB_REPOSITORY: REPO, NATIVE_PUBLISH_RUN_ID: undefined },
    async () => {
      await assert.rejects(
        () => main(),
        /Native artifact listing is incomplete/u,
      )
    },
  )

  const archive = createZipArchive([
    { data: Buffer.from('ok'), name: 'addon.node' },
  ])
  const digest = sha256Digest(archive)
  const artifact = { digest, id: 501, name: 'addons-darwin-arm64' }

  // Expired artifact metadata
  mockState.requestHandler = async endpoint => {
    if (endpoint.includes('/workflows/')) {
      return Buffer.from(
        JSON.stringify({ workflow_runs: [validBuildRun(101)] }),
      )
    }
    if (endpoint === `repos/${REPO}/actions/runs/101`) {
      return Buffer.from(JSON.stringify(validBuildRun(101)))
    }
    if (endpoint === `repos/${REPO}/actions/runs/101/artifacts?per_page=100`) {
      return Buffer.from(
        JSON.stringify({ artifacts: [artifact], total_count: 1 }),
      )
    }
    return Buffer.from(
      JSON.stringify({
        digest,
        expired: true,
        name: 'addons-darwin-arm64',
      }),
    )
  }
  await withEnv(
    { GITHUB_REPOSITORY: REPO, NATIVE_PUBLISH_RUN_ID: undefined },
    async () => {
      await assert.rejects(() => main(), /Native artifact metadata changed/u)
    },
  )

  // Downloaded archive sha256 mismatch
  mockState.requestHandler = async endpoint => {
    if (endpoint.includes('/workflows/')) {
      return Buffer.from(
        JSON.stringify({ workflow_runs: [validBuildRun(101)] }),
      )
    }
    if (endpoint === `repos/${REPO}/actions/runs/101`) {
      return Buffer.from(JSON.stringify(validBuildRun(101)))
    }
    if (endpoint === `repos/${REPO}/actions/runs/101/artifacts?per_page=100`) {
      return Buffer.from(
        JSON.stringify({ artifacts: [artifact], total_count: 1 }),
      )
    }
    return Buffer.from(
      JSON.stringify({
        digest,
        expired: false,
        name: 'addons-darwin-arm64',
      }),
    )
  }
  mockState.downloadHandler = async (_endpoint, destination) => {
    writeFileSync(destination, Buffer.from('corrupted-zip-bytes'))
  }
  await withEnv(
    { GITHUB_REPOSITORY: REPO, NATIVE_PUBLISH_RUN_ID: undefined },
    async () => {
      await assert.rejects(() => main(), /Native artifact digest differs/u)
    },
  )

  // Artifact payload incomplete (empty file)
  const emptyFileZip = createZipArchive([
    { data: Buffer.alloc(0), name: 'addon.node' },
  ])
  const emptyDigest = sha256Digest(emptyFileZip)
  const emptyArtifact = {
    digest: emptyDigest,
    id: 501,
    name: 'addons-darwin-arm64',
  }
  mockState.requestHandler = async endpoint => {
    if (endpoint.includes('/workflows/')) {
      return Buffer.from(
        JSON.stringify({ workflow_runs: [validBuildRun(101)] }),
      )
    }
    if (endpoint === `repos/${REPO}/actions/runs/101`) {
      return Buffer.from(JSON.stringify(validBuildRun(101)))
    }
    if (endpoint === `repos/${REPO}/actions/runs/101/artifacts?per_page=100`) {
      return Buffer.from(
        JSON.stringify({ artifacts: [emptyArtifact], total_count: 1 }),
      )
    }
    return Buffer.from(
      JSON.stringify({
        digest: emptyDigest,
        expired: false,
        name: 'addons-darwin-arm64',
      }),
    )
  }
  mockState.downloadHandler = async (_endpoint, destination) => {
    writeFileSync(destination, emptyFileZip)
  }
  await withEnv(
    { GITHUB_REPOSITORY: REPO, NATIVE_PUBLISH_RUN_ID: undefined },
    async () => {
      await assert.rejects(
        () => main(),
        /Native artifact payload is incomplete/u,
      )
    },
  )

  // Receipt artifact absent from verified build run listing
  let listCount = 0
  mockState.requestHandler = async endpoint => {
    if (endpoint.includes('/workflows/')) {
      return Buffer.from(
        JSON.stringify({ workflow_runs: [validBuildRun(101)] }),
      )
    }
    if (endpoint === `repos/${REPO}/actions/runs/101`) {
      return Buffer.from(JSON.stringify(validBuildRun(101)))
    }
    if (endpoint === `repos/${REPO}/actions/runs/101/artifacts?per_page=100`) {
      listCount += 1
      return Buffer.from(
        JSON.stringify({
          artifacts: [listCount === 1 ? artifact : { ...artifact, id: 999 }],
          total_count: 1,
        }),
      )
    }
    throw new Error(`unexpected endpoint: ${endpoint}`)
  }
  await withEnv(
    { GITHUB_REPOSITORY: REPO, NATIVE_PUBLISH_RUN_ID: undefined },
    async () => {
      await assert.rejects(
        () => main(),
        /Native receipt artifact does not belong to the verified build run/u,
      )
    },
  )
})

test('main resolves original publish receipt, validates parent SHA, and runs generator', async () => {
  const { generatorPath, ownerDir } = resetFixture()

  // Invalid publishRun ID
  await withEnv(
    { GITHUB_REPOSITORY: REPO, NATIVE_PUBLISH_RUN_ID: 'not-a-number' },
    async () => {
      await assert.rejects(() => main(), /Invalid original publish run ID/u)
    },
  )

  // Mismatched publish workflow run
  mockState.requestHandler = async endpoint => {
    if (endpoint === `repos/${REPO}/actions/runs/200`) {
      return Buffer.from(
        JSON.stringify({
          conclusion: 'failure',
          event: 'workflow_dispatch',
          path: '.github/workflows/publish-npm.yml',
        }),
      )
    }
    if (endpoint === `repos/${REPO}/commits/${SOURCE_SHA}`) {
      return Buffer.from(JSON.stringify({ parents: [] }))
    }
    throw new Error(`unexpected endpoint: ${endpoint}`)
  }
  await withEnv(
    { GITHUB_REPOSITORY: REPO, NATIVE_PUBLISH_RUN_ID: '200' },
    async () => {
      await assert.rejects(
        () => main(),
        /Native scan source does not match the original publish source/u,
      )
    },
  )

  // Missing receipt artifact in publish run
  mockState.requestHandler = async endpoint => {
    if (endpoint === `repos/${REPO}/actions/runs/200`) {
      return Buffer.from(
        JSON.stringify({
          conclusion: 'success',
          event: 'workflow_dispatch',
          path: '.github/workflows/publish-npm.yml',
        }),
      )
    }
    if (endpoint === `repos/${REPO}/commits/${SOURCE_SHA}`) {
      return Buffer.from(JSON.stringify({ parents: [{ sha: PARENT_SHA }] }))
    }
    if (endpoint === `repos/${REPO}/actions/runs/200/artifacts?per_page=100`) {
      return Buffer.from(JSON.stringify({ artifacts: [], total_count: 0 }))
    }
    throw new Error(`unexpected endpoint: ${endpoint}`)
  }
  await withEnv(
    { GITHUB_REPOSITORY: REPO, NATIVE_PUBLISH_RUN_ID: '200' },
    async () => {
      await assert.rejects(
        () => main(),
        /Expected one native artifact receipt in the original publish run/u,
      )
    },
  )

  // Receipt zip has unexpected file set
  const badReceiptZip = createZipArchive([
    { data: Buffer.from('{}'), name: 'other.json' },
  ])
  const badReceiptDigest = sha256Digest(badReceiptZip)
  mockState.requestHandler = async endpoint => {
    if (endpoint === `repos/${REPO}/actions/runs/200`) {
      return Buffer.from(
        JSON.stringify({
          conclusion: 'success',
          event: 'workflow_dispatch',
          path: '.github/workflows/publish-npm.yml',
        }),
      )
    }
    if (endpoint === `repos/${REPO}/commits/${SOURCE_SHA}`) {
      return Buffer.from(JSON.stringify({ parents: [{ sha: PARENT_SHA }] }))
    }
    if (endpoint === `repos/${REPO}/actions/runs/200/artifacts?per_page=100`) {
      return Buffer.from(
        JSON.stringify({
          artifacts: [
            { digest: badReceiptDigest, id: 700, name: NATIVE_RECEIPT_NAME },
          ],
          total_count: 1,
        }),
      )
    }
    if (endpoint === `repos/${REPO}/actions/artifacts/700`) {
      return Buffer.from(
        JSON.stringify({
          digest: badReceiptDigest,
          expired: false,
          name: NATIVE_RECEIPT_NAME,
        }),
      )
    }
    throw new Error(`unexpected endpoint: ${endpoint}`)
  }
  mockState.downloadHandler = async (_endpoint, destination) => {
    writeFileSync(destination, badReceiptZip)
  }
  await withEnv(
    { GITHUB_REPOSITORY: REPO, NATIVE_PUBLISH_RUN_ID: '200' },
    async () => {
      await assert.rejects(
        () => main(),
        /Native artifact receipt archive has an unexpected file set/u,
      )
    },
  )

  // Receipt JSON mismatches repository/sourceSha
  const mismatchedReceiptZip = createZipArchive([
    {
      data: Buffer.from(
        JSON.stringify({
          artifacts: [],
          repository: 'other/repo',
          runId: 101,
          sourceSha: PARENT_SHA,
          version: 1,
        }),
      ),
      name: 'receipt.json',
    },
  ])
  const mismatchedReceiptDigest = sha256Digest(mismatchedReceiptZip)
  mockState.requestHandler = async endpoint => {
    if (endpoint === `repos/${REPO}/actions/runs/200`) {
      return Buffer.from(
        JSON.stringify({
          conclusion: 'success',
          event: 'workflow_dispatch',
          path: '.github/workflows/publish-npm.yml',
        }),
      )
    }
    if (endpoint === `repos/${REPO}/commits/${SOURCE_SHA}`) {
      return Buffer.from(JSON.stringify({ parents: [{ sha: PARENT_SHA }] }))
    }
    if (endpoint === `repos/${REPO}/actions/runs/200/artifacts?per_page=100`) {
      return Buffer.from(
        JSON.stringify({
          artifacts: [
            {
              digest: mismatchedReceiptDigest,
              id: 701,
              name: NATIVE_RECEIPT_NAME,
            },
          ],
          total_count: 1,
        }),
      )
    }
    if (endpoint === `repos/${REPO}/actions/artifacts/701`) {
      return Buffer.from(
        JSON.stringify({
          digest: mismatchedReceiptDigest,
          expired: false,
          name: NATIVE_RECEIPT_NAME,
        }),
      )
    }
    throw new Error(`unexpected endpoint: ${endpoint}`)
  }
  mockState.downloadHandler = async (_endpoint, destination) => {
    writeFileSync(destination, mismatchedReceiptZip)
  }
  await withEnv(
    { GITHUB_REPOSITORY: REPO, NATIVE_PUBLISH_RUN_ID: '200' },
    async () => {
      await assert.rejects(
        () => main(),
        /Native artifact receipt does not match the original publish run/u,
      )
    },
  )

  // Valid receipt matched by parent SHA + generator failure then success
  const addonArchive = createZipArchive([
    { data: Buffer.from('native-addon'), name: 'addon.node' },
  ])
  const addonDigest = sha256Digest(addonArchive)
  const addonArtifact = {
    digest: addonDigest,
    id: 501,
    name: 'addons-darwin-arm64',
  }
  const receiptZip = createZipArchive([
    {
      data: Buffer.from(
        JSON.stringify({
          artifacts: [addonArtifact],
          repository: REPO,
          runId: 101,
          sourceSha: PARENT_SHA,
          version: 1,
        }),
      ),
      name: 'receipt.json',
    },
  ])
  const receiptDigest = sha256Digest(receiptZip)

  mockState.requestHandler = async endpoint => {
    if (endpoint === `repos/${REPO}/actions/runs/200`) {
      return Buffer.from(
        JSON.stringify({
          conclusion: 'success',
          event: 'workflow_dispatch',
          path: '.github/workflows/publish-npm.yml',
        }),
      )
    }
    if (endpoint === `repos/${REPO}/commits/${SOURCE_SHA}`) {
      return Buffer.from(JSON.stringify({ parents: [{ sha: PARENT_SHA }] }))
    }
    if (endpoint === `repos/${REPO}/actions/runs/200/artifacts?per_page=100`) {
      return Buffer.from(
        JSON.stringify({
          artifacts: [
            { digest: receiptDigest, id: 702, name: NATIVE_RECEIPT_NAME },
          ],
          total_count: 1,
        }),
      )
    }
    if (endpoint === `repos/${REPO}/actions/artifacts/702`) {
      return Buffer.from(
        JSON.stringify({
          digest: receiptDigest,
          expired: false,
          name: NATIVE_RECEIPT_NAME,
        }),
      )
    }
    if (endpoint === `repos/${REPO}/actions/runs/101`) {
      return Buffer.from(JSON.stringify(validBuildRun(101, PARENT_SHA)))
    }
    if (endpoint === `repos/${REPO}/actions/runs/101/artifacts?per_page=100`) {
      return Buffer.from(
        JSON.stringify({ artifacts: [addonArtifact], total_count: 1 }),
      )
    }
    if (endpoint === `repos/${REPO}/actions/artifacts/501`) {
      return Buffer.from(
        JSON.stringify({
          digest: addonDigest,
          expired: false,
          name: 'addons-darwin-arm64',
        }),
      )
    }
    throw new Error(`unexpected endpoint: ${endpoint}`)
  }
  mockState.downloadHandler = async (endpoint, destination) => {
    writeFileSync(
      destination,
      endpoint.includes('/702/') ? receiptZip : addonArchive,
    )
  }

  // Generator fails
  mockState.runCaptureHandler = async cmd =>
    cmd === 'git'
      ? { code: 0, stdout: `${SOURCE_SHA}\n` }
      : { code: 1, stdout: '' }
  await withEnv(
    { GITHUB_REPOSITORY: REPO, NATIVE_PUBLISH_RUN_ID: '200' },
    async () => {
      await assert.rejects(
        () => main(),
        /Native package generation failed before scan/u,
      )
    },
  )

  // Generator succeeds
  mockState.runCaptureCalls.length = 0
  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: `${SOURCE_SHA}\n`,
  })
  await withEnv(
    { GITHUB_REPOSITORY: REPO, NATIVE_PUBLISH_RUN_ID: '200' },
    async () => {
      await main()
    },
  )
  assert.equal(
    readFileSync(path.join(ownerDir, 'npm/darwin-arm64/addon.node'), 'utf8'),
    'native-addon',
  )
  assert.deepEqual(mockState.runCaptureCalls[1], {
    args: [generatorPath],
    cmd: 'node',
    cwd: tempRoot,
  })
})

test('native-artifacts.mts CLI handles --describe, --help, and entrypoint execution via --import hooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-native-artifacts-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const cliPath = path.resolve(
    process.cwd(),
    '.vowen/scripts/npm/native-artifacts.mts',
  )
  const cliUrl = pathToFileURL(cliPath).href

  const describeRun = spawnSync(
    process.execPath,
    [cliPath, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as { name: string }
  assert.equal(manifest.name, 'native-artifacts.mts')

  const helpRun = spawnSync(process.execPath, [cliPath, '--help'], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /Usage: native-artifacts\.mts/u)

  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const cliUrl = ${JSON.stringify(cliUrl)}
registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cli-matrix') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function resolveRepoNapiMatrix() { return { include: [] } }',
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === cliUrl && specifier === '../registry/napi-matrix.mts') {
      return { shortCircuit: true, url: 'mock:cli-matrix' }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const cliRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, cliPath],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(cliRun.status, 0, cliRun.stderr)
})
