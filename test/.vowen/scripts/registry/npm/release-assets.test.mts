import assert from 'node:assert/strict'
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
import test from 'node:test'

interface LogCall {
  level: 'log' | 'warn'
  message: string
}

interface RunCaptureCall {
  args: string[]
  cmd: string
  cwd: string
  options?: { captureStderr?: boolean | undefined } | undefined
}

interface ReleaseAssetsMockState {
  logs: LogCall[]
  runCaptureCalls: RunCaptureCall[]
  runCaptureHandler: (
    cmd: string,
    args: string[],
    cwd: string,
    options?: { captureStderr?: boolean | undefined },
  ) => Promise<{ code: number; stderr?: string | undefined; stdout: string }>
  setRootPath: (nextRoot: string) => void
}

const MOCK_KEY = Symbol.for('vowen.test.releaseAssetsMocks')

const mockState: ReleaseAssetsMockState = {
  logs: [],
  runCaptureCalls: [],
  runCaptureHandler: async () => ({ code: 0, stdout: '' }),
  setRootPath: () => {},
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:release-assets-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseAssetsMocks')]
          export let rootPath = ''
          state.setRootPath = nextRoot => {
            rootPath = nextRoot
          }
          export const logger = {
            log: message => state.logs.push({ level: 'log', message }),
            warn: message => state.logs.push({ level: 'warn', message }),
          }
          export async function runCapture(cmd, args, cwd, options) {
            state.runCaptureCalls.push({ cmd, args, cwd, options })
            return await state.runCaptureHandler(cmd, args, cwd, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      specifier === '../shared.mts' &&
      (context.parentURL?.endsWith(
        '/.vowen/scripts/registry/npm/release-assets.mts',
      ) ||
        context.parentURL?.endsWith(
          '/.vowen/scripts/registry/npm/pack-bin-attributes.mts',
        ) ||
        context.parentURL?.endsWith(
          '/.vowen/scripts/registry/npm/pack-manifest.mts',
        ))
    ) {
      return { shortCircuit: true, url: 'mock:release-assets-shared' }
    }
    return nextResolve(specifier, context)
  },
})

const { packNpmReleaseAssets } =
  await import('../../../../../.vowen/scripts/registry/npm/release-assets.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function setupTempRoot(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-release-assets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mockState.logs.length = 0
  mockState.runCaptureCalls.length = 0
  mockState.runCaptureHandler = async () => ({ code: 0, stdout: '' })
  mockState.setRootPath(dir)
  return dir
}

test('packNpmReleaseAssets skips when manifest is unreadable (falsy JSON)', async t => {
  const dir = setupTempRoot(t)
  writeFileSync(path.join(dir, 'package.json'), 'false')

  const assets = await packNpmReleaseAssets({ name: 'demo', version: '1.0.0' })
  assert.deepEqual(assets, [])
  assert.deepEqual(mockState.logs, [
    {
      level: 'warn',
      message: 'Release assets skipped: package.json is unreadable.',
    },
  ])
})

test('packNpmReleaseAssets skips when package bin entries fail eol=lf check', async t => {
  const dir = setupTempRoot(t)
  writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({
      bin: { cli: 'bin/cli.js' },
      name: 'demo',
      version: '1.0.0',
    }),
  )
  mockState.runCaptureHandler = async cmd => {
    assert.equal(cmd, 'git')
    return { code: 0, stdout: 'bin/cli.js\0eol\0crlf\0' }
  }

  const assets = await packNpmReleaseAssets({ name: 'demo', version: '1.0.0' })
  assert.deepEqual(assets, [])
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]?.level, 'warn')
  assert.match(
    mockState.logs[0]?.message ?? '',
    /Release assets skipped: package bin entries must resolve to eol=lf in \.gitattributes \("bin\/cli\.js"\)\./u,
  )
})

test('packNpmReleaseAssets skips when pnpm pack exits non-zero or tarball is missing', async t => {
  const dir = setupTempRoot(t)
  writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'demo', version: '1.0.0' }),
  )

  mockState.runCaptureHandler = async () => ({ code: 2, stdout: '' })
  assert.deepEqual(
    await packNpmReleaseAssets({ name: 'demo', version: '1.0.0' }),
    [],
  )
  assert.deepEqual(mockState.logs, [
    {
      level: 'warn',
      message: 'pnpm pack failed (2); releasing without assets.',
    },
  ])

  mockState.logs.length = 0
  mockState.runCaptureHandler = async () => ({ code: 0, stdout: '' })
  assert.deepEqual(
    await packNpmReleaseAssets({ name: 'demo', version: '1.0.0' }),
    [],
  )
  assert.deepEqual(mockState.logs, [
    {
      level: 'warn',
      message: 'pnpm pack failed (0); releasing without assets.',
    },
  ])
})

test('packNpmReleaseAssets packs unscoped package and writes checksums.txt', async t => {
  const dir = setupTempRoot(t)
  writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'demo', version: '1.2.3' }),
  )
  const tarballBytes = Buffer.from('tarball-payload-bytes')
  const expectedTarballPath = path.join(dir, 'demo-1.2.3.tgz')
  mockState.runCaptureHandler = async (cmd, args, cwd) => {
    assert.equal(cmd, 'pnpm')
    assert.deepEqual(args, ['pack'])
    assert.equal(cwd, dir)
    writeFileSync(expectedTarballPath, tarballBytes)
    return { code: 0, stdout: '' }
  }

  const assets = await packNpmReleaseAssets({ name: 'demo', version: '1.2.3' })
  const expectedChecksumsPath = path.join(dir, 'checksums.txt')
  assert.deepEqual(assets, [expectedTarballPath, expectedChecksumsPath])

  const sha1 = crypto.createHash('sha1').update(tarballBytes).digest('hex')
  const sha512 = crypto
    .createHash('sha512')
    .update(tarballBytes)
    .digest('base64')
  assert.equal(
    readFileSync(expectedChecksumsPath, 'utf8'),
    `sha1: ${sha1}  demo-1.2.3.tgz\nsha512-base64: ${sha512}  demo-1.2.3.tgz\n`,
  )
  assert.deepEqual(mockState.logs, [
    {
      level: 'log',
      message: `Tarball sha1 ${sha1} (compare with the npm staged shasum).`,
    },
  ])
})

test('packNpmReleaseAssets resolves scoped packages and redirected publishConfig.directory', async t => {
  const dir = setupTempRoot(t)
  const subDir = path.join(dir, 'packages', 'sub')
  mkdirSync(subDir, { recursive: true })
  writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({
      name: 'root-monorepo',
      private: true,
      publishConfig: { directory: 'packages/sub' },
    }),
  )
  writeFileSync(
    path.join(subDir, 'package.json'),
    JSON.stringify({
      bin: 'bin/cli.js',
      name: '@scope/pkg-name',
      version: '2.0.0',
    }),
  )
  const tarballBytes = Buffer.from('scoped-tarball-bytes')
  const expectedTarballPath = path.join(subDir, 'scope-pkg-name-2.0.0.tgz')
  mockState.runCaptureHandler = async (cmd, args, cwd) => {
    if (cmd === 'git') {
      assert.equal(cwd, subDir)
      return { code: 0, stdout: 'bin/cli.js\0eol\0lf\0' }
    }
    assert.equal(cmd, 'pnpm')
    assert.deepEqual(args, ['pack'])
    assert.equal(cwd, dir)
    writeFileSync(expectedTarballPath, tarballBytes)
    return { code: 0, stdout: '' }
  }

  const assets = await packNpmReleaseAssets({
    name: '@scope/pkg-name',
    version: '2.0.0',
  })
  const expectedChecksumsPath = path.join(dir, 'checksums.txt')
  assert.deepEqual(assets, [expectedTarballPath, expectedChecksumsPath])
  const sha1 = crypto.createHash('sha1').update(tarballBytes).digest('hex')
  assert.match(
    readFileSync(expectedChecksumsPath, 'utf8'),
    new RegExp(`^sha1: ${sha1}  scope-pkg-name-2\\.0\\.0\\.tgz\\n`, 'u'),
  )
})
