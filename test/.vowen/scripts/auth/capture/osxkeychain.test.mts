import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type { CaptureOutcome } from '../../../../../.vowen/scripts/auth/capture/gh-keyring.mts'

interface OsxKeychainMockState {
  readToken: () => Promise<string | undefined>
  storeToken: (token: string | undefined) => Promise<CaptureOutcome>
}

const MOCK_KEY = Symbol.for('vowen.auth.osxkeychain.test.mocks')
const mockState: OsxKeychainMockState = {
  readToken: async () => undefined,
  storeToken: async token =>
    token
      ? { length: token.length, stored: true }
      : { reason: 'token absent', stage: 'candidate', stored: false },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const OSX_KEYRING_PATH = path.join(SCRIPTS_DIR, 'auth/capture/osxkeychain.mts')
const TARGET_URL = pathToFileURL(OSX_KEYRING_PATH).href

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

const WRAPPER_SOURCES = new Map<string, string>([
  [
    'vowen-mock:///osxkeychain/keychain-sources.mjs',
    `
const state = globalThis[Symbol.for('vowen.auth.osxkeychain.test.mocks')]
export async function readOsxKeychainGithubCredential() {
  return await state.readToken()
}
`,
  ],
  [
    'vowen-mock:///osxkeychain/gh-keyring.mjs',
    `
const state = globalThis[Symbol.for('vowen.auth.osxkeychain.test.mocks')]
export async function storeCaptured(token) {
  return await state.storeToken(token)
}
`,
  ],
])

const MOCK_BY_REAL_URL = new Map<string, string>([
  [
    scriptUrl('auth/capture/keychain-sources.mts'),
    'vowen-mock:///osxkeychain/keychain-sources.mjs',
  ],
  [
    scriptUrl('auth/capture/gh-keyring.mts'),
    'vowen-mock:///osxkeychain/gh-keyring.mjs',
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      const mockUrl = MOCK_BY_REAL_URL.get(resolved.url)
      if (mockUrl !== undefined) {
        return { shortCircuit: true, url: mockUrl }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const wrapperSource = WRAPPER_SOURCES.get(url)
    if (wrapperSource !== undefined) {
      return {
        format: 'module',
        shortCircuit: true,
        source: wrapperSource,
      }
    }
    return nextLoad(url, context)
  },
})

const osxKeychain =
  await import('../../../../../.vowen/scripts/auth/capture/osxkeychain.mts')

test('captureFromOsxKeychain returns stored outcome and catches read errors', async () => {
  mockState.readToken = async () => 'gho_1234567890abcdefghij'
  assert.deepEqual(await osxKeychain.captureFromOsxKeychain(), {
    length: 24,
    stored: true,
  })

  mockState.readToken = async () => {
    throw new Error('keychain locked')
  }
  assert.deepEqual(await osxKeychain.captureFromOsxKeychain(), {
    reason: 'osxkeychain credential unavailable',
    stage: 'candidate',
    stored: false,
  })
})

test('CLI entrypoint executes main under isMainModule for stored and failed outcomes', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-auth-osxkeychain-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  const preloadPath = path.join(dir, 'preload.mjs')
  const sourcesUrl = scriptUrl('auth/capture/keychain-sources.mts')
  const keyringUrl = scriptUrl('auth/capture/gh-keyring.mts')

  writeFileSync(
    preloadPath,
    `
import { registerHooks } from 'node:module'
const targetUrl = ${JSON.stringify(TARGET_URL)}
const mockByRealUrl = new Map([
  [${JSON.stringify(sourcesUrl)}, 'vowen-mock:///osxkeychain-cli/keychain-sources.mjs'],
  [${JSON.stringify(keyringUrl)}, 'vowen-mock:///osxkeychain-cli/gh-keyring.mjs'],
])
const mocks = new Map([
  ['vowen-mock:///osxkeychain-cli/keychain-sources.mjs', \`
    export async function readOsxKeychainGithubCredential() {
      return process.env.MOCK_TOKEN || undefined
    }
  \`],
  ['vowen-mock:///osxkeychain-cli/gh-keyring.mjs', \`
    export async function storeCaptured(token) {
      return token
        ? { stored: true, length: token.length }
        : { stored: false, reason: 'missing', stage: 'candidate' }
    }
  \`],
])
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetUrl) {
      const resolved = nextResolve(specifier, context)
      const mockUrl = mockByRealUrl.get(resolved.url)
      if (mockUrl !== undefined) {
        return { shortCircuit: true, url: mockUrl }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const source = mocks.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
})
`,
  )

  const okRun = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, OSX_KEYRING_PATH],
    {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, MOCK_TOKEN: 'gho_1234567890abcdefghij' },
      timeout: 15_000,
    },
  )
  assert.equal(okRun.status, 0, okRun.stderr)
  assert.deepEqual(JSON.parse(okRun.stdout), { length: 24, stored: true })

  const failRun = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, OSX_KEYRING_PATH],
    {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, MOCK_TOKEN: '' },
      timeout: 15_000,
    },
  )
  assert.equal(failRun.status, 1, failRun.stderr)
  assert.deepEqual(JSON.parse(failRun.stdout), {
    reason: 'missing',
    stage: 'candidate',
    stored: false,
  })
})
