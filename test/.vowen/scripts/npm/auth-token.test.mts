import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { withEnv } from '../../../../.vowen/scripts/env/rewire.mts'

const MOCK_KEY = Symbol.for('vowen.test.npmAuthTokenMocks')

interface AuthTokenMockState {
  win32: boolean
}

const mockState: AuthTokenMockState = {
  win32: false,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const TARGET_URL = pathToFileURL(
  fileURLToPath(
    new URL('../../../../.vowen/scripts/npm/auth-token.mts', import.meta.url),
  ),
).href
const PLATFORM_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../.vowen/scripts/constants/platform.mts',
      import.meta.url,
    ),
  ),
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:auth-token-platform') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmAuthTokenMocks')]
          export function isWin32() {
            return state.win32
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === PLATFORM_URL) {
        return { shortCircuit: true, url: 'mock:auth-token-platform' }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
})

const { parsePnpmRegistryToken, readPnpmRegistryToken } =
  await import('../../../../.vowen/scripts/npm/auth-token.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

test('parsePnpmRegistryToken extracts and trims valid tokens and ignores invalid structures', () => {
  const validYaml = [
    '_auth:',
    '  https://registry.npmjs.org/:',
    "    '@':",
    '      authToken: "  npm_token_123  "',
  ].join('\n')
  assert.equal(parsePnpmRegistryToken(validYaml), 'npm_token_123')

  assert.equal(parsePnpmRegistryToken(''), undefined)
  assert.equal(parsePnpmRegistryToken('_auth: {}'), undefined)
  assert.equal(
    parsePnpmRegistryToken(
      '_auth:\n  https://registry.npmjs.org/:\n    "@":\n      authToken: "   "',
    ),
    undefined,
  )
  assert.equal(
    parsePnpmRegistryToken(
      '_auth:\n  https://registry.npmjs.org/:\n    "@":\n      authToken: 12345',
    ),
    undefined,
  )
})

test('readPnpmRegistryToken reads from XDG_CONFIG_HOME when present and returns undefined on ENOENT', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-auth-token-xdg-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  mockState.win32 = false
  await withEnv({ XDG_CONFIG_HOME: dir, LOCALAPPDATA: undefined }, () => {
    assert.equal(readPnpmRegistryToken(), undefined)

    const pnpmDir = path.join(dir, 'pnpm')
    mkdirSync(pnpmDir, { recursive: true })
    writeFileSync(
      path.join(pnpmDir, 'config.yaml'),
      '_auth:\n  https://registry.npmjs.org/:\n    "@":\n      authToken: npm_xdg_tok\n',
      'utf8',
    )
    assert.equal(readPnpmRegistryToken(), 'npm_xdg_tok')
  })
})

test('readPnpmRegistryToken falls back to LOCALAPPDATA on win32 and os.homedir otherwise', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-auth-token-fallback-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const homeDir = path.join(dir, 'home')
  t.mock.method(os, 'homedir', () => homeDir)

  const localAppData = path.join(dir, 'localappdata')
  mockState.win32 = true
  await withEnv(
    { XDG_CONFIG_HOME: undefined, LOCALAPPDATA: localAppData },
    () => {
      assert.equal(readPnpmRegistryToken(), undefined)
    },
  )

  mockState.win32 = false
  await withEnv({ XDG_CONFIG_HOME: undefined, LOCALAPPDATA: undefined }, () => {
    assert.equal(readPnpmRegistryToken(), undefined)
  })
})

test('readPnpmRegistryToken rethrows non-ENOENT filesystem errors', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-auth-token-err-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const configAsDir = path.join(dir, 'pnpm', 'config.yaml')
  mkdirSync(configAsDir, { recursive: true })

  mockState.win32 = false
  await withEnv({ XDG_CONFIG_HOME: dir, LOCALAPPDATA: undefined }, () => {
    assert.throws(() => readPnpmRegistryToken(), { code: 'EISDIR' })
  })
})
