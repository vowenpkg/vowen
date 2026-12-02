import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const platformUrl = new URL(
  '../../../../../../../../template/base/universal/.github/actions/vowen/_shared/platform.mts',
  import.meta.url,
).href
const platformPath = fileURLToPath(platformUrl)

interface PlatformMockState {
  arch: string
  existsSync: (target: string) => boolean
  platform: string
  readdirSync: (target: string) => string[]
  report:
    | { getReport?: () => { header: { glibcVersionRuntime?: string } } }
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.platformMocks')
const mockState: PlatformMockState = {
  arch: process.arch,
  existsSync: () => false,
  platform: process.platform,
  readdirSync: () => [],
  report: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.includes(
        '/template/base/universal/.github/actions/vowen/_shared/platform.mts',
      )
    ) {
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: 'mock:platform-fs' }
      }
      if (specifier === 'node:process') {
        return { shortCircuit: true, url: 'mock:platform-process' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:platform-fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { realpathSync as realRealpathSync } from 'node:fs'
          const state = globalThis[Symbol.for('vowen.test.platformMocks')]
          export function existsSync(target) {
            return state.existsSync(target)
          }
          export function readdirSync(target) {
            return state.readdirSync(target)
          }
          export function realpathSync(target) {
            return realRealpathSync(target)
          }
        `,
      }
    }
    if (url === 'mock:platform-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import realProcess from 'node:process'
          const state = globalThis[Symbol.for('vowen.test.platformMocks')]
          export default {
            get arch() {
              return state.arch
            },
            get argv() {
              return realProcess.argv
            },
            exit(code) {
              return realProcess.exit(code)
            },
            get platform() {
              return state.platform
            },
            get report() {
              return state.report
            },
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { canonicalPlatform } =
  await import('../../../../../../../../template/base/universal/.github/actions/vowen/_shared/platform.mts')

test('canonicalPlatform maps supported platforms and architectures', () => {
  mockState.platform = 'darwin'
  mockState.arch = 'arm64'
  assert.equal(canonicalPlatform(), 'darwin-arm64')

  mockState.arch = 'x64'
  assert.equal(canonicalPlatform(), 'darwin-x64')

  mockState.platform = 'win32'
  mockState.arch = 'x64'
  assert.equal(canonicalPlatform(), 'win-x64')

  mockState.arch = 'arm64'
  assert.equal(canonicalPlatform(), 'win-arm64')
})

test('canonicalPlatform throws on unsupported platform or architecture', () => {
  mockState.platform = 'aix'
  mockState.arch = 'x64'
  assert.throws(() => canonicalPlatform(), /unsupported runner: aix-x64/)

  mockState.platform = 'linux'
  mockState.arch = 'ia32'
  assert.throws(() => canonicalPlatform(), /unsupported runner: linux-ia32/)
})

test('canonicalPlatform detects glibc vs musl on linux via report and /lib probe', () => {
  mockState.platform = 'linux'
  mockState.arch = 'x64'
  mockState.report = {
    getReport: () => ({ header: { glibcVersionRuntime: '2.39' } }),
  }
  assert.equal(canonicalPlatform(), 'linux-x64')

  mockState.report = {
    getReport: () => ({ header: { glibcVersionRuntime: 'musl' } }),
  }
  assert.equal(canonicalPlatform(), 'linux-x64-musl')

  mockState.report = undefined
  mockState.existsSync = () => false
  assert.equal(canonicalPlatform(), 'linux-x64')

  mockState.arch = 'arm64'
  mockState.existsSync = d => d === '/lib' || d === '/lib64'
  mockState.readdirSync = d => {
    if (d === '/lib') {
      throw new Error('EACCES')
    }
    return ['ld-musl-aarch64.so.1']
  }
  assert.equal(canonicalPlatform(), 'linux-arm64-musl')
})

test('CLI entrypoint prints canonical platform, exits 1 on unsupported runner, and skips when imported', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-platform-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const okRun = spawnSync(process.execPath, [platformPath], {
    encoding: 'utf8',
  })
  assert.equal(okRun.status, 0, okRun.stderr)
  assert.match(okRun.stdout.trim(), /^(darwin|linux|win)-(arm64|x64)(-musl)?$/u)

  const failPreload = path.join(dir, 'fail-preload.mjs')
  writeFileSync(
    failPreload,
    "Object.defineProperty(process, 'platform', { value: 'aix' })\n",
    'utf8',
  )
  const failRun = spawnSync(
    process.execPath,
    ['--import', pathToFileURL(failPreload).href, platformPath],
    { encoding: 'utf8' },
  )
  assert.equal(failRun.status, 1)
  assert.match(failRun.stderr, /× unsupported runner: aix-/)

  const noArgvRun = spawnSync(
    process.execPath,
    ['-e', `await import(${JSON.stringify(platformUrl)})`],
    { encoding: 'utf8' },
  )
  assert.equal(noArgvRun.status, 0, noArgvRun.stderr)
  assert.equal(noArgvRun.stdout, '')

  const badArgvRun = spawnSync(
    process.execPath,
    [
      '-e',
      `process.argv[1] = ${JSON.stringify(path.join(dir, 'missing.mjs'))}; await import(${JSON.stringify(platformUrl)})`,
    ],
    { encoding: 'utf8' },
  )
  assert.equal(badArgvRun.status, 0, badArgvRun.stderr)
  assert.equal(badArgvRun.stdout, '')
})
