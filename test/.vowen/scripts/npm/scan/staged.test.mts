import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../../.vowen/scripts/process/main/run.mts'
import type { StagedScanVerdict } from '../../../../../.vowen/scripts/registry/npm/scan/run.mts'

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'npm-scan-staged-test-'))
const MOCK_KEY = Symbol.for('vowen.test.npmScanStagedMocks')

interface ScanStagedMockState {
  tempRoot: string
  isMain: boolean
  isMainCalls: string[]
  runMainCalls: Array<{ main: unknown; meta: ScriptMeta | undefined }>
  runCaptureCalls: Array<{
    command: string
    args: readonly string[]
    cwd: string
    options: unknown
  }>
  runCaptureHandler: (
    command: string,
    args: readonly string[],
    cwd: string,
    options: unknown,
  ) => Promise<{ code: number; stdout: string; stderr: string }>
  downloadResult: string | undefined
  downloadCalls: string[]
  preparedArtifact:
    | {
        packTarball: (name: string, version: string) => Promise<string>
        cleanup: () => Promise<void>
      }
    | undefined
  defaultPackResult: string | undefined
  defaultPackCalls: Array<{
    name: string
    version: string
    options: unknown
  }>
  scanCalls: Array<{ entry: unknown; options: unknown; packedPath: unknown }>
  scanVerdict: StagedScanVerdict
  workspaceLayout:
    | { kind: 'single' }
    | { kind: 'multi'; packages: Array<{ name: string; version: string }> }
  releaseSubject: { name: string; version: string }
}

const mockState: ScanStagedMockState = {
  tempRoot,
  isMain: true,
  isMainCalls: [],
  runMainCalls: [],
  runCaptureCalls: [],
  runCaptureHandler: async () => ({ code: 0, stdout: '', stderr: '' }),
  downloadResult: undefined,
  downloadCalls: [],
  preparedArtifact: undefined,
  defaultPackResult: undefined,
  defaultPackCalls: [],
  scanCalls: [],
  scanVerdict: {
    artifactCount: 1,
    blockingAlerts: 0,
    detail: 'passed',
    errorAlerts: [],
    ok: true,
    scanId: 'scan-001',
    totalAlerts: 0,
    warnAlerts: [],
  },
  workspaceLayout: { kind: 'single' },
  releaseSubject: { name: '@vowen/pkg', version: '1.2.3' },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const resolveUrl = (relativePath: string) =>
  pathToFileURL(fileURLToPath(new URL(relativePath, import.meta.url))).href

const STAGED_SCAN_PATH = fileURLToPath(
  new URL('../../../../../.vowen/scripts/npm/scan/staged.mts', import.meta.url),
)
const STAGED_SCAN_URL = pathToFileURL(STAGED_SCAN_PATH).href
const IS_MAIN_URL = resolveUrl(
  '../../../../../.vowen/scripts/process/is-main-module.mts',
)
const RUN_MAIN_URL = resolveUrl(
  '../../../../../.vowen/scripts/process/main/run.mts',
)
const SHARED_URL = resolveUrl(
  '../../../../../.vowen/scripts/registry/shared.mts',
)
const ARTIFACT_URL = resolveUrl(
  '../../../../../.vowen/scripts/npm/scan/artifact.mts',
)
const SCAN_RUN_URL = resolveUrl(
  '../../../../../.vowen/scripts/registry/npm/scan/run.mts',
)
const NPM_STAGED_URL = resolveUrl(
  '../../../../../.vowen/scripts/registry/npm/staged.mts',
)
const DEFAULT_PACK_URL = resolveUrl(
  '../../../../../.vowen/scripts/registry/npm/default-pack-tarball.mts',
)
const WORKSPACE_URL = resolveUrl(
  '../../../../../.vowen/scripts/registry/npm/workspace.mts',
)
const SUBJECT_URL = resolveUrl(
  '../../../../../.vowen/scripts/release/subject.mts',
)

const MOCK_MODULES: Record<string, string> = {
  'mock:scan-staged-is-main': `
    const state = globalThis[Symbol.for('vowen.test.npmScanStagedMocks')]
    export function isMainModule(importMetaUrl) {
      state.isMainCalls.push(importMetaUrl)
      return state.isMain
    }
  `,
  'mock:scan-staged-run-main': `
    const state = globalThis[Symbol.for('vowen.test.npmScanStagedMocks')]
    export function runMain(main, meta) {
      state.runMainCalls.push({ main, meta })
    }
  `,
  'mock:scan-staged-shared': `
    const state = globalThis[Symbol.for('vowen.test.npmScanStagedMocks')]
    export const rootPath = state.tempRoot
    export async function runCapture(command, args, cwd, options) {
      state.runCaptureCalls.push({ command, args, cwd, options })
      return await state.runCaptureHandler(command, args, cwd, options)
    }
  `,
  'mock:scan-staged-artifact': `
    const state = globalThis[Symbol.for('vowen.test.npmScanStagedMocks')]
    export async function prepareNpmScanArtifactFallback() {
      return state.preparedArtifact
    }
  `,
  'mock:scan-staged-scan-run': `
    const state = globalThis[Symbol.for('vowen.test.npmScanStagedMocks')]
    export const VOWEN_TOKEN_ENV_VAR = 'SOCKET_API_TOKEN'
    export async function scanStagedEntryDetailed(entry, options) {
      const packedPath = await options.packTarball()
      state.scanCalls.push({ entry, options, packedPath })
      return state.scanVerdict
    }
  `,
  'mock:scan-staged-download': `
    const state = globalThis[Symbol.for('vowen.test.npmScanStagedMocks')]
    export async function defaultDownloadStagedTarball(stageId) {
      state.downloadCalls.push(stageId)
      return state.downloadResult
    }
  `,
  'mock:scan-staged-default-pack': `
    const state = globalThis[Symbol.for('vowen.test.npmScanStagedMocks')]
    export async function defaultPackTarball(name, version, options) {
      state.defaultPackCalls.push({ name, version, options })
      return state.defaultPackResult
    }
  `,
  'mock:scan-staged-workspace': `
    const state = globalThis[Symbol.for('vowen.test.npmScanStagedMocks')]
    export function resolveNpmWorkspaceLayout() {
      return state.workspaceLayout
    }
  `,
  'mock:scan-staged-subject': `
    const state = globalThis[Symbol.for('vowen.test.npmScanStagedMocks')]
    export function resolveReleaseSubject() {
      return state.releaseSubject
    }
  `,
}

const URL_TO_MOCK: Record<string, string> = {
  [IS_MAIN_URL]: 'mock:scan-staged-is-main',
  [RUN_MAIN_URL]: 'mock:scan-staged-run-main',
  [SHARED_URL]: 'mock:scan-staged-shared',
  [ARTIFACT_URL]: 'mock:scan-staged-artifact',
  [SCAN_RUN_URL]: 'mock:scan-staged-scan-run',
  [NPM_STAGED_URL]: 'mock:scan-staged-download',
  [DEFAULT_PACK_URL]: 'mock:scan-staged-default-pack',
  [WORKSPACE_URL]: 'mock:scan-staged-workspace',
  [SUBJECT_URL]: 'mock:scan-staged-subject',
}

const hooks = registerHooks({
  load(url, context, nextLoad) {
    const source = MOCK_MODULES[url]
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === STAGED_SCAN_URL) {
      const resolved = nextResolve(specifier, context)
      const mapped = URL_TO_MOCK[resolved.url]
      if (mapped !== undefined) {
        return { shortCircuit: true, url: mapped }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
})

const { main, npmScanSourceBuildEnvironment, readScanCiConfig, runScanCi } =
  await import('../../../../../.vowen/scripts/npm/scan/staged.mts')

test.after(() => {
  rmSync(tempRoot, { force: true, recursive: true })
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

const SOURCE_SHA = 'a'.repeat(40)
const STAGE_ID = '11111111-2222-3333-4444-555555555555'

function makeTarball(
  name: string,
  content: string,
): { path: string; sha1: string } {
  const filePath = path.join(tempRoot, name)
  const buf = Buffer.from(content, 'utf8')
  writeFileSync(filePath, buf)
  return { path: filePath, sha1: crypto.hash('sha1', buf) }
}

function makeEnv(stageSha1: string): NodeJS.ProcessEnv {
  return {
    GITHUB_REPOSITORY: 'vowen-org/vowen',
    GITHUB_RUN_ATTEMPT: '2',
    GITHUB_RUN_ID: '9001',
    SCAN_PACKAGE: '@vowen/pkg',
    SCAN_PUBLISH_RUN_ID: '777',
    SCAN_SOURCE_SHA: `  ${SOURCE_SHA.toUpperCase()}  `,
    SCAN_STAGE_ID: STAGE_ID,
    SCAN_STAGE_SHA1: stageSha1.toUpperCase(),
    SCAN_VERSION: '1.2.3',
  }
}

function resetRuntimeMocks(stageSha1: string) {
  mockState.runCaptureCalls = []
  mockState.runCaptureHandler = async (command, args) => {
    if (command === 'git' && args[0] === 'rev-parse') {
      return { code: 0, stdout: `${SOURCE_SHA}\n`, stderr: '' }
    }
    return { code: 0, stdout: '', stderr: '' }
  }
  mockState.downloadResult = undefined
  mockState.downloadCalls = []
  mockState.preparedArtifact = undefined
  mockState.defaultPackResult = undefined
  mockState.defaultPackCalls = []
  mockState.scanCalls = []
  mockState.scanVerdict = {
    artifactCount: 1,
    blockingAlerts: 0,
    detail: 'passed',
    errorAlerts: [],
    ok: true,
    scanId: `scan-${stageSha1.slice(0, 6)}`,
    totalAlerts: 1,
    warnAlerts: [
      {
        action: 'warn',
        packageName: '@vowen/pkg',
        packageVersion: '1.2.3',
        severity: 'medium',
        title: 'advisory',
        type: 'supplyChainRisk',
      },
    ],
  }
  mockState.workspaceLayout = { kind: 'single' }
  mockState.releaseSubject = { name: '@vowen/pkg', version: '1.2.3' }
}

test('registers runMain when imported as main module and main() produces receipt in temp root', async t => {
  assert.equal(mockState.isMainCalls.length, 1)
  assert.equal(mockState.isMainCalls[0], STAGED_SCAN_URL)
  assert.equal(mockState.runMainCalls.length, 1)
  const registered = mockState.runMainCalls[0]!
  assert.equal(
    registered.meta?.describe,
    'scans npm staged bytes or a source-built SHA-1 match in CI',
  )
  assert.equal(registered.meta?.json, 'result')
  assert.match(registered.meta?.help ?? '', /Usage: pnpm run npm:scan:ci/)

  const tarball = makeTarball('main-staged.tgz', 'staged-bytes')
  resetRuntimeMocks(tarball.sha1)
  mockState.downloadResult = tarball.path

  const envBackup = { ...process.env }
  t.after(() => {
    for (const key of Object.keys(process.env)) {
      if (!(key in envBackup)) {
        delete process.env[key]
      }
    }
    Object.assign(process.env, envBackup)
  })
  Object.assign(process.env, makeEnv(tarball.sha1))

  const result = await (
    registered.main as () => Promise<{ data: unknown; exitCode: number }>
  )()
  assert.equal(result.exitCode, 0)

  const receiptPath = path.join(
    tempRoot,
    '.cache/vowen/npm-scan-staged/npm-stage-scan-receipt.json',
  )
  assert.equal(existsSync(receiptPath), true)
  assert.equal(statSync(receiptPath).mode & 0o777, 0o600)
  const written = JSON.parse(readFileSync(receiptPath, 'utf8')) as {
    scanId: string
    stageSha1: string
  }
  assert.equal(written.stageSha1, tarball.sha1)
  assert.equal(existsSync(tarball.path), false)

  const direct = await main()
  assert.equal(direct.exitCode, 0)
})

test('npmScanSourceBuildEnvironment strips credential, git config, and npm auth variables', () => {
  const sanitized = npmScanSourceBuildEnvironment({
    GITHUB_TOKEN: 'secret-gh',
    github_token: 'secret-gh-lower',
    NPM_TOKEN: 'secret-npm',
    SOCKET_API_TOKEN: 'secret-socket',
    SOCKET_API_KEY: 'legacy-socket',
    VOWEN_RELEASE_APP_PRIVATE_KEY: 'pem',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.extraheader',
    GIT_CONFIG_VALUE_0: 'Authorization: basic xxx',
    NPM_CONFIG_USERCONFIG: '/tmp/npmrc',
    NPM_CONFIG_REGISTRY_AUTHTOKEN: 'tok',
    NPM_CONFIG_FOO_PASSWORD: 'pw',
    NPM_CONFIG_REGISTRY: 'https://registry.npmjs.org/',
    SAFE_VAR: 'keep',
  })

  for (const key of [
    'GITHUB_TOKEN',
    'github_token',
    'NPM_TOKEN',
    'SOCKET_API_TOKEN',
    'SOCKET_API_KEY',
    'VOWEN_RELEASE_APP_PRIVATE_KEY',
    'GIT_CONFIG_COUNT',
    'GIT_CONFIG_KEY_0',
    'GIT_CONFIG_VALUE_0',
    'NPM_CONFIG_USERCONFIG',
    'NPM_CONFIG_REGISTRY_AUTHTOKEN',
    'NPM_CONFIG_FOO_PASSWORD',
  ]) {
    assert.equal(sanitized[key], undefined)
  }
  assert.equal(sanitized['NPM_CONFIG_REGISTRY'], 'https://registry.npmjs.org/')
  assert.equal(sanitized['SAFE_VAR'], 'keep')
})

test('readScanCiConfig parses valid env and rejects missing or malformed inputs', () => {
  const sha1 = 'b'.repeat(40)
  const parsed = readScanCiConfig(makeEnv(sha1))
  assert.deepEqual(parsed, {
    currentRunAttempt: 2,
    currentRunId: 9001,
    originalPublishRunId: 777,
    packageName: '@vowen/pkg',
    packageVersion: '1.2.3',
    repository: 'vowen-org/vowen',
    sourceSha: SOURCE_SHA,
    stageId: STAGE_ID,
    stageSha1: sha1,
  })

  const missingEnv = makeEnv(sha1)
  missingEnv['SCAN_PACKAGE'] = '   '
  assert.throws(() => readScanCiConfig(missingEnv), /Missing CI scan input\./)

  const badShaEnv = makeEnv(sha1)
  badShaEnv['SCAN_SOURCE_SHA'] = 'not-a-sha'
  assert.throws(() => readScanCiConfig(badShaEnv), /Invalid CI scan identity\./)

  const badStageIdEnv = makeEnv(sha1)
  badStageIdEnv['SCAN_STAGE_ID'] = 'invalid-id'
  assert.throws(
    () => readScanCiConfig(badStageIdEnv),
    /Invalid CI scan identity\./,
  )

  for (const badInt of ['0', '-5', '1.5', 'abc']) {
    const env = makeEnv(sha1)
    env['GITHUB_RUN_ID'] = badInt
    assert.throws(() => readScanCiConfig(env), /Invalid CI scan input\./)
  }
})

test('runScanCi enforces checkout SHA, subject match, tarball availability, sha1 match, and verdict', async () => {
  const sha1 = 'c'.repeat(40)
  const config = readScanCiConfig(makeEnv(sha1))

  await assert.rejects(
    () =>
      runScanCi(config, {
        deps: {
          headSha: async () => '',
          download: async () => undefined,
          pack: async () => undefined,
          scan: async () => mockState.scanVerdict,
          subject: () => ({ name: '@vowen/pkg', version: '1.2.3' }),
          writeReceipt: async () => undefined,
        },
      }),
    /Saw: <unreadable>; wanted/,
  )

  await assert.rejects(
    () =>
      runScanCi(config, {
        deps: {
          headSha: async () => SOURCE_SHA,
          download: async () => undefined,
          pack: async () => undefined,
          scan: async () => mockState.scanVerdict,
          subject: () => ({ name: '@vowen/other', version: '1.2.3' }),
          writeReceipt: async () => undefined,
        },
      }),
    /Package mismatch\./,
  )

  let cleaned = 0
  await assert.rejects(
    () =>
      runScanCi(config, {
        deps: {
          headSha: async () => SOURCE_SHA,
          download: async () => undefined,
          pack: async () => undefined,
          cleanupPack: async () => {
            cleaned += 1
          },
          scan: async () => mockState.scanVerdict,
          subject: () => ({ name: '@vowen/pkg', version: '1.2.3' }),
          writeReceipt: async () => undefined,
        },
      }),
    /Staged tarball unavailable\./,
  )
  assert.equal(cleaned, 1)

  const mismatched = makeTarball('mismatch.tgz', 'wrong-bytes')
  await assert.rejects(
    () =>
      runScanCi(config, {
        deps: {
          headSha: async () => SOURCE_SHA,
          download: async () => undefined,
          pack: async () => mismatched.path,
          scan: async () => mockState.scanVerdict,
          subject: () => ({ name: '@vowen/pkg', version: '1.2.3' }),
          writeReceipt: async () => undefined,
        },
      }),
    /Source-built tarball mismatch\./,
  )
  assert.equal(existsSync(mismatched.path), false)

  const matched = makeTarball('refused.tgz', 'matched-bytes')
  const matchedConfig = readScanCiConfig(makeEnv(matched.sha1))
  await assert.rejects(
    () =>
      runScanCi(matchedConfig, {
        deps: {
          headSha: async () => SOURCE_SHA,
          download: async () => matched.path,
          pack: async () => undefined,
          scan: async () => ({
            artifactCount: 0,
            blockingAlerts: 0,
            detail: 'policy blocked',
            errorAlerts: [],
            ok: false,
            totalAlerts: 0,
            warnAlerts: [],
          }),
          subject: () => ({ name: '@vowen/pkg', version: '1.2.3' }),
          writeReceipt: async () => undefined,
        },
      }),
    /Vowen scan refused\./,
  )
  assert.equal(existsSync(matched.path), false)
})

test('runScanCi runtimeDeps handles prepared artifact fallback, source build fallback, and multi-package layout', async () => {
  const artifactTarball = makeTarball('artifact-fallback.tgz', 'artifact-bytes')
  const config = readScanCiConfig(makeEnv(artifactTarball.sha1))
  resetRuntimeMocks(artifactTarball.sha1)

  let artifactCleaned = 0
  mockState.workspaceLayout = {
    kind: 'multi',
    packages: [{ name: '@vowen/pkg', version: '1.2.3' }],
  }
  mockState.preparedArtifact = {
    packTarball: async () => artifactTarball.path,
    cleanup: async () => {
      artifactCleaned += 1
    },
  }

  const receipt = await runScanCi(config)
  assert.equal(receipt.packageName, '@vowen/pkg')
  assert.equal(artifactCleaned, 1)
  assert.equal(existsSync(artifactTarball.path), false)

  // Source-build fallback succeeds when preparedArtifact is undefined
  const builtTarball = makeTarball('source-built.tgz', 'built-bytes')
  const builtConfig = readScanCiConfig(makeEnv(builtTarball.sha1))
  resetRuntimeMocks(builtTarball.sha1)
  mockState.defaultPackResult = builtTarball.path

  const builtReceipt = await runScanCi(builtConfig)
  assert.equal(builtReceipt.stageSha1, builtTarball.sha1)
  assert.equal(mockState.defaultPackCalls.length, 1)
  assert.equal(
    mockState.runCaptureCalls.some(
      c => c.command === 'pnpm' && c.args.includes('build:publish'),
    ),
    true,
  )
  assert.equal(existsSync(builtTarball.path), false)

  // Source-build failure throws
  resetRuntimeMocks(builtTarball.sha1)
  mockState.runCaptureHandler = async command =>
    command === 'git'
      ? { code: 0, stdout: `${SOURCE_SHA}\n`, stderr: '' }
      : { code: 2, stdout: '', stderr: 'build error' }
  await assert.rejects(
    () => runScanCi(builtConfig),
    /Scan artifact build failed\./,
  )

  // Git rev-parse failure yields <unreadable>
  resetRuntimeMocks(builtTarball.sha1)
  mockState.runCaptureHandler = async () => ({
    code: 1,
    stdout: '',
    stderr: 'not a git repo',
  })
  await assert.rejects(() => runScanCi(builtConfig), /Saw: <unreadable>/)

  // Multi layout missing package throws
  resetRuntimeMocks(builtTarball.sha1)
  mockState.workspaceLayout = {
    kind: 'multi',
    packages: [{ name: '@vowen/other', version: '1.2.3' }],
  }
  await assert.rejects(
    () => runScanCi(builtConfig),
    /Scan package is absent from the release workspace\./,
  )
})

test('answers --describe --json and --help via CLI entrypoint without running scan', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-scan-staged-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const hookPath = path.join(dir, 'hooks.mjs')
  writeFileSync(
    hookPath,
    `import { registerHooks } from 'node:module'

registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context)
    if (resolved.url.endsWith('/.vowen/scripts/registry/npm/scan/run.mts')) {
      return { shortCircuit: true, url: 'mock:scan-run-cli' }
    }
    return resolved
  },
  load(url, context, nextLoad) {
    if (url === 'mock:scan-run-cli') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export const VOWEN_TOKEN_ENV_VAR = "SOCKET_API_TOKEN"; export async function scanStagedEntryDetailed() { throw new Error("unexpected scan") }',
      }
    }
    return nextLoad(url, context)
  },
})
`,
    'utf8',
  )

  const describeResult = spawnSync(
    process.execPath,
    ['--import', hookPath, STAGED_SCAN_PATH, '--describe', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(describeResult.status, 0)
  const manifest = JSON.parse(describeResult.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'staged.mts')
  assert.equal(
    manifest.description,
    'scans npm staged bytes or a source-built SHA-1 match in CI',
  )

  const helpResult = spawnSync(
    process.execPath,
    ['--import', hookPath, STAGED_SCAN_PATH, '--help'],
    { encoding: 'utf8' },
  )
  assert.equal(helpResult.status, 0)
  assert.match(helpResult.stdout, /Usage: pnpm run npm:scan:ci/)
})
