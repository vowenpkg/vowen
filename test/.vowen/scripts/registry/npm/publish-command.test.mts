import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { NPM_PUBLISH_REGISTRY } from '../../../../../.vowen/scripts/constants/npm-registry.mts'
import {
  withEnv,
  withEnvSync,
} from '../../../../../.vowen/scripts/env/rewire.mts'

interface LogEntry {
  level: 'fail' | 'log' | 'warn'
  message: string
}

interface PublishCommandMockState {
  beginCalls: Array<{ identity: Record<string, unknown>; integrity: string }>
  beginResult: Record<string, unknown>
  finishCalls: Array<Record<string, unknown>>
  hashResult: { shasum: string }
  logs: LogEntry[]
  provenanceAllowed: boolean
  runCaptureCalls: Array<{ cmd: string; args: string[]; cwd: string }>
  runCaptureHandler: (
    cmd: string,
    args: string[],
    cwd: string,
  ) => Promise<{ code: number; stdout: string }>
  runInheritTeeCalls: Array<{
    args: string[]
    cmd: string
    cwd: string
    env: NodeJS.ProcessEnv | undefined
  }>
  runInheritTeeHandler: (
    cmd: string,
    args: string[],
    cwd: string,
    env: NodeJS.ProcessEnv | undefined,
  ) => Promise<{ code: number; output: string }>
  sourceShaHandler: (version: string) => Promise<string>
}

const MOCK_KEY = Symbol.for('vowen.test.npmPublishCommandMocks')
const SOURCE_SHA = '0123456789abcdef0123456789abcdef01234567'

const mockState: PublishCommandMockState = {
  beginCalls: [],
  beginResult: { path: 'record.json', record: { state: 'uploading' } },
  finishCalls: [],
  hashResult: { shasum: 'deadbeef1234' },
  logs: [],
  provenanceAllowed: false,
  runCaptureCalls: [],
  runCaptureHandler: async () => ({ code: 0, stdout: `${SOURCE_SHA}\n` }),
  runInheritTeeCalls: [],
  runInheritTeeHandler: async () => ({ code: 0, output: '' }),
  sourceShaHandler: async () => SOURCE_SHA,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:publish-command-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmPublishCommandMocks')]
          export const logger = {
            log: message => state.logs.push({ level: 'log', message }),
            warn: message => state.logs.push({ level: 'warn', message }),
            fail: message => state.logs.push({ level: 'fail', message }),
          }
          export function provenanceAllowed() {
            return state.provenanceAllowed
          }
          export async function runCapture(cmd, args, cwd) {
            state.runCaptureCalls.push({ cmd, args, cwd })
            return state.runCaptureHandler(cmd, args, cwd)
          }
          export async function runInheritTee(cmd, args, cwd, env) {
            state.runInheritTeeCalls.push({ cmd, args, cwd, env })
            return state.runInheritTeeHandler(cmd, args, cwd, env)
          }
        `,
      }
    }
    if (url === 'mock:publish-command-release-record') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmPublishCommandMocks')]
          export async function npmReleaseSourceSha(version) {
            return state.sourceShaHandler(version)
          }
          export async function beginNpmReleaseUpload(identity, integrity) {
            state.beginCalls.push({ identity, integrity })
            return state.beginResult
          }
          export async function finishNpmReleaseUpload(snapshot) {
            state.finishCalls.push(snapshot)
          }
        `,
      }
    }
    if (url === 'mock:publish-command-hashes') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmPublishCommandMocks')]
          export function hashTarball() {
            return state.hashResult
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    const parent = context.parentURL ?? ''
    if (
      (parent.endsWith('/.vowen/scripts/registry/npm/publish-command.mts') ||
        parent.endsWith('/.vowen/scripts/registry/npm/auth-posture.mts')) &&
      specifier === '../shared.mts'
    ) {
      return { shortCircuit: true, url: 'mock:publish-command-shared' }
    }
    if (parent.endsWith('/.vowen/scripts/registry/npm/publish-command.mts')) {
      if (specifier === '../../release/record/npm.mts') {
        return {
          shortCircuit: true,
          url: 'mock:publish-command-release-record',
        }
      }
      if (specifier === '../../lib/verify-release-hashes.mts') {
        return { shortCircuit: true, url: 'mock:publish-command-hashes' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  npmUploadArgs,
  readPublishVersion,
  resolvePnpmPublishChildEnv,
  resolveUploadProvenance,
  uploadNpmPackage,
} =
  await import('../../../../../.vowen/scripts/registry/npm/publish-command.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.beginCalls.length = 0
  mockState.beginResult = {
    path: 'record.json',
    record: { state: 'uploading' },
  }
  mockState.finishCalls.length = 0
  mockState.hashResult = { shasum: 'deadbeef1234' }
  mockState.logs.length = 0
  mockState.provenanceAllowed = false
  mockState.runCaptureCalls.length = 0
  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: `${SOURCE_SHA}\n`,
  })
  mockState.runInheritTeeCalls.length = 0
  mockState.runInheritTeeHandler = async () => ({ code: 0, output: '' })
  mockState.sourceShaHandler = async () => SOURCE_SHA
}

const CLEAN_PUBLISH_ENV: Record<string, string | undefined> = {
  CI: undefined,
  GITHUB_ACTIONS: undefined,
  NODE_AUTH_TOKEN: undefined,
  NPM_AUTH_TOKEN: undefined,
  NPM_TOKEN: undefined,
  VPG_SHIM_DIR: undefined,
}

test('resolvePnpmPublishChildEnv handles dryRun, absent shim, and shim bypass errors', () => {
  assert.deepEqual(resolvePnpmPublishChildEnv({ dryRun: true }), {
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: undefined,
    ACTIONS_ID_TOKEN_REQUEST_URL: undefined,
    GITHUB_ACTIONS: undefined,
  })

  withEnvSync({ VPG_SHIM_DIR: undefined }, () => {
    assert.equal(resolvePnpmPublishChildEnv(), undefined)
  })

  withEnvSync({ PATH: undefined, VPG_SHIM_DIR: '/tmp/vpg-shim' }, () => {
    assert.throws(
      () => resolvePnpmPublishChildEnv(),
      /Saw no PATH; wanted the configured PURL Guard shim entry/,
    )
  })

  withEnvSync(
    {
      PATH: ['/usr/bin', '/bin'].join(path.delimiter),
      VPG_SHIM_DIR: '/tmp/vpg-shim',
    },
    () => {
      assert.throws(
        () => resolvePnpmPublishChildEnv(),
        /wanted that exact shim entry removed with another PATH entry remaining/,
      )
    },
  )

  withEnvSync({ PATH: '/tmp/vpg-shim', VPG_SHIM_DIR: '/tmp/vpg-shim' }, () => {
    assert.throws(
      () => resolvePnpmPublishChildEnv(),
      /wanted that exact shim entry removed with another PATH entry remaining/,
    )
  })

  withEnvSync(
    {
      PATH: ['/tmp/vpg-shim', '/usr/bin', '/bin'].join(path.delimiter),
      VPG_SHIM_DIR: '/tmp/vpg-shim',
    },
    () => {
      assert.deepEqual(resolvePnpmPublishChildEnv(), {
        PATH: ['/usr/bin', '/bin'].join(path.delimiter),
      })
    },
  )
})

test('npmUploadArgs builds argv for staged and direct uploads', () => {
  assert.deepEqual(npmUploadArgs({}), [
    'stage',
    'publish',
    '--registry',
    NPM_PUBLISH_REGISTRY,
    '--access',
    'public',
    '--tag',
    'latest',
    '--no-git-checks',
    '--ignore-scripts',
  ])

  assert.deepEqual(
    npmUploadArgs({
      dryRun: true,
      mode: 'direct',
      provenance: true,
      tag: 'next',
      tarball: '/tmp/pkg.tgz',
    }),
    [
      'publish',
      '/tmp/pkg.tgz',
      '--registry',
      NPM_PUBLISH_REGISTRY,
      '--access',
      'public',
      '--tag',
      'next',
      '--no-git-checks',
      '--ignore-scripts',
      '--provenance',
      '--dry-run',
    ],
  )
})

test('resolveUploadProvenance gates on GITHUB_ACTIONS and provenanceAllowed', () => {
  resetMocks()
  withEnvSync({ GITHUB_ACTIONS: undefined }, () => {
    assert.equal(resolveUploadProvenance(), false)
    assert.equal(mockState.logs.length, 0)
  })

  withEnvSync({ GITHUB_ACTIONS: 'true' }, () => {
    mockState.provenanceAllowed = true
    assert.equal(resolveUploadProvenance(), true)
    assert.equal(mockState.logs.length, 0)

    mockState.provenanceAllowed = false
    assert.equal(resolveUploadProvenance(), false)
    assert.equal(mockState.logs.length, 1)
    assert.equal(mockState.logs[0]?.level, 'warn')
    assert.match(mockState.logs[0]?.message ?? '', /Provenance skipped/)
  })
})

test('readPublishVersion reads valid manifests and fails closed otherwise', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pub-cmd-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.equal(readPublishVersion(path.join(dir, 'missing.json')), undefined)

  const badJson = path.join(dir, 'bad.json')
  writeFileSync(badJson, '{')
  assert.equal(readPublishVersion(badJson), undefined)

  const nullJson = path.join(dir, 'null.json')
  writeFileSync(nullJson, 'null')
  assert.equal(readPublishVersion(nullJson), undefined)

  const nonString = path.join(dir, 'num.json')
  writeFileSync(nonString, JSON.stringify({ version: 123 }))
  assert.equal(readPublishVersion(nonString), undefined)

  const valid = path.join(dir, 'valid.json')
  writeFileSync(valid, JSON.stringify({ name: 'pkg', version: '1.2.3' }))
  assert.equal(readPublishVersion(valid), '1.2.3')
})

test('uploadNpmPackage refuses on preflight failure and runs dryRun without reservation', async t => {
  resetMocks()
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pub-cmd-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: '@vowen/test', version: '1.2.3' }),
  )

  await withEnv(CLEAN_PUBLISH_ENV, async () => {
    const refused = await uploadNpmPackage({ cwd: dir, mode: 'direct' })
    assert.deepEqual(refused, {
      code: 0,
      output: '',
      postureOk: false,
      ran: false,
    })
    assert.equal(mockState.runInheritTeeCalls.length, 0)

    const dry = await uploadNpmPackage({ cwd: dir, dryRun: true })
    assert.deepEqual(dry, {
      code: 0,
      output: '',
      postureOk: true,
      ran: true,
    })
    assert.equal(mockState.beginCalls.length, 0)
    assert.equal(mockState.runInheritTeeCalls.length, 1)
    assert.deepEqual(mockState.runInheritTeeCalls[0]?.env, {
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: undefined,
      ACTIONS_ID_TOKEN_REQUEST_URL: undefined,
      GITHUB_ACTIONS: undefined,
    })
  })
})

test('uploadNpmPackage validates staged tarball, manifest, and release SHA before upload', async t => {
  resetMocks()
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pub-cmd-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  await withEnv(CLEAN_PUBLISH_ENV, async () => {
    writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: '@vowen/test', version: '1.2.3' }),
    )
    await assert.rejects(
      () => uploadNpmPackage({ cwd: dir }),
      /Release upload requires a reserved staged tarball/,
    )

    const customManifest = path.join(dir, 'custom.json')
    writeFileSync(customManifest, JSON.stringify({ version: '1.2.3' }))
    await assert.rejects(
      () =>
        uploadNpmPackage({
          cwd: dir,
          manifestPath: customManifest,
          tarball: path.join(dir, 'pkg.tgz'),
        }),
      /Release upload requires a package name and reserved version/,
    )

    writeFileSync(
      customManifest,
      JSON.stringify({ name: '@vowen/test', version: '1.2.3' }),
    )
    mockState.runCaptureHandler = async () => ({
      code: 0,
      stdout: 'deadbeef00000000000000000000000000000000\n',
    })
    await assert.rejects(
      () =>
        uploadNpmPackage({
          cwd: dir,
          manifestPath: customManifest,
          tarball: path.join(dir, 'pkg.tgz'),
        }),
      /Upload checkout differs from the reserved release tag/,
    )

    mockState.runCaptureHandler = async () => ({
      code: 1,
      stdout: `${SOURCE_SHA}\n`,
    })
    await assert.rejects(
      () =>
        uploadNpmPackage({
          cwd: dir,
          manifestPath: customManifest,
          tarball: path.join(dir, 'pkg.tgz'),
        }),
      /Upload checkout differs from the reserved release tag/,
    )
  })
})

test('uploadNpmPackage reserves, uploads, invokes onUploaded, and finishes on success', async t => {
  resetMocks()
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pub-cmd-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: '@vowen/test', version: '1.2.3' }),
  )
  const tarball = path.join(dir, 'pkg.tgz')

  await withEnv(CLEAN_PUBLISH_ENV, async () => {
    const callbackResults: unknown[] = []
    mockState.runInheritTeeHandler = async () => ({
      code: 0,
      output: '+ @vowen/test@1.2.3\n',
    })
    const okResult = await uploadNpmPackage({
      cwd: dir,
      tarball,
      onUploaded: result => {
        callbackResults.push(result)
      },
    })
    assert.deepEqual(okResult, {
      code: 0,
      output: '+ @vowen/test@1.2.3\n',
      postureOk: true,
      ran: true,
    })
    assert.deepEqual(mockState.beginCalls, [
      {
        identity: {
          registry: 'npm',
          name: '@vowen/test',
          version: '1.2.3',
          sourceSha: SOURCE_SHA,
        },
        integrity: 'sha1-deadbeef1234',
      },
    ])
    assert.deepEqual(callbackResults, [okResult])
    assert.deepEqual(mockState.finishCalls, [mockState.beginResult])

    // Postflight failure (Skipped OIDC despite code 0) skips onUploaded and finish.
    resetMocks()
    mockState.runInheritTeeHandler = async () => ({
      code: 0,
      output: 'Skipped OIDC: ERR_PNPM_AUTH_TOKEN_EXCHANGE 404\n',
    })
    const oidcFailResult = await uploadNpmPackage({
      cwd: dir,
      tarball,
      onUploaded: () => {
        throw new Error('should not be called')
      },
    })
    assert.equal(oidcFailResult.code, 0)
    assert.equal(oidcFailResult.postureOk, false)
    assert.equal(oidcFailResult.ran, true)
    assert.equal(mockState.finishCalls.length, 0)

    // Non-zero command exit also skips onUploaded and finish.
    resetMocks()
    mockState.runInheritTeeHandler = async () => ({
      code: 1,
      output: 'E403 forbidden\n',
    })
    const failedRun = await uploadNpmPackage({ cwd: dir, tarball })
    assert.equal(failedRun.code, 1)
    assert.equal(failedRun.postureOk, true)
    assert.equal(failedRun.ran, true)
    assert.equal(mockState.finishCalls.length, 0)
  })
})
