import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { CredentialKeychainPromptCoordinationError } from '../../../../../.vowen/scripts/auth/keychain/prompt/client.mts'
import { CredentialKeychainReadError } from '../../../../../.vowen/scripts/auth/keychain/store.mts'

interface GhKeyringMockState {
  env: Record<string, string | undefined> | undefined
  importOutcome: () => { ok: boolean }
  removeCalls: number
  removeOutcome: () => { ok: boolean }
  keychainPromptRead: (
    key: string,
    operation: () => Promise<string | undefined>,
  ) => Promise<string | undefined>
  reachable: (token: string) => boolean
  spawnCalls: Array<{
    args: string[]
    command: string
    config: Record<string, unknown>
  }>
  spawnDeviceFlow: (
    spawnFn: (
      command: string,
      args: string[],
      config: Record<string, unknown>,
    ) => Promise<unknown>,
  ) => Promise<number>
  spawnSyncCalls: Array<{
    args: string[]
    command: string
    options: Record<string, unknown>
  }>
  spawnSyncResult: () => {
    error?: Error | undefined
    status: number | null
    stdout?: string | null | undefined
  }
}

const MOCK_KEY = Symbol.for('vowen.auth.gh-keyring.test.mocks')
const mockState: GhKeyringMockState = {
  env: { GH_TOKEN: 'leaked', GITHUB_TOKEN: 'leaked-2', PATH: '/usr/bin' },
  importOutcome: () => ({ ok: true }),
  removeCalls: 0,
  removeOutcome: () => ({ ok: true }),
  keychainPromptRead: async (_key, operation) => await operation(),
  reachable: () => true,
  spawnCalls: [],
  spawnDeviceFlow: async () => 0,
  spawnSyncCalls: [],
  spawnSyncResult: () => ({ status: 0, stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const GH_KEYRING_PATH = path.join(SCRIPTS_DIR, 'auth/capture/gh-keyring.mts')
const TARGET_URL = pathToFileURL(GH_KEYRING_PATH).href

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

const MOCK_QUERY = '?gh-keyring-mock=1'

const WRAPPER_SOURCES = new Map<string, string>([
  [
    `${scriptUrl('process/safe-env.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.auth.gh-keyring.test.mocks')]
export function safeProcessEnv() {
  return state.env
}
`,
  ],
  [
    `${scriptUrl('process/child-process.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.auth.gh-keyring.test.mocks')]
export async function spawn(command, args = [], config = {}) {
  state.spawnCalls.push({ command, args: [...args], config })
  return { code: 0, stdout: '', stderr: '' }
}
export function spawnSync(command, args = [], options = {}) {
  state.spawnSyncCalls.push({ command, args: [...args], options })
  return state.spawnSyncResult()
}
`,
  ],
  [
    `${scriptUrl('registry/gh-device-flow.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.auth.gh-keyring.test.mocks')]
export async function spawnGhDeviceFlowWith(spawnFn) {
  return await state.spawnDeviceFlow(spawnFn)
}
`,
  ],
  [
    `${scriptUrl('auth/keychain-prompt.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.auth.gh-keyring.test.mocks')]
export async function withCredentialKeychainRead(key, operation) {
  return await state.keychainPromptRead(key, operation)
}
`,
  ],
  [
    `${scriptUrl('auth/gh/org-reach.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.auth.gh-keyring.test.mocks')]
export function orgReposReachable(token) {
  return state.reachable(token)
}
`,
  ],
  [
    `${scriptUrl('auth/gh/fnox.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.auth.gh-keyring.test.mocks')]
export function importGhTokenIntoFnox(token) {
  return state.importOutcome(token)
}
export function removeGhTokenFromFnox() {
  state.removeCalls += 1
  return state.removeOutcome()
}
`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (WRAPPER_SOURCES.has(`${resolved.url}${MOCK_QUERY}`)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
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

const ghKeyring =
  await import('../../../../../.vowen/scripts/auth/capture/gh-keyring.mts')

const VALID_TOKEN = 'gho_1234567890abcdefghij'
const EXPIRING_TOKEN = 'ghu_1234567890abcdefghij'

test.beforeEach(() => {
  mockState.env = {
    GH_TOKEN: 'leaked',
    GITHUB_TOKEN: 'leaked-2',
    PATH: '/usr/bin',
  }
  mockState.importOutcome = () => ({ ok: true })
  mockState.removeCalls = 0
  mockState.removeOutcome = () => ({ ok: true })
  mockState.keychainPromptRead = async (_key, operation) => await operation()
  mockState.reachable = () => true
  mockState.spawnCalls.length = 0
  mockState.spawnDeviceFlow = async () => 0
  mockState.spawnSyncCalls.length = 0
  mockState.spawnSyncResult = () => ({ status: 0, stdout: '' })
})

test('storeCaptured validates usability, reachability, and fnox storage outcomes', async () => {
  assert.deepEqual(await ghKeyring.storeCaptured(undefined), {
    reason: 'token absent or too short',
    stage: 'candidate',
    stored: false,
  })
  assert.deepEqual(await ghKeyring.storeCaptured('too-short'), {
    reason: 'token absent or too short',
    stage: 'candidate',
    stored: false,
  })

  mockState.reachable = () => false
  assert.deepEqual(await ghKeyring.storeCaptured(VALID_TOKEN), {
    reason: 'candidate cannot read the required repository',
    stage: 'candidate',
    stored: false,
  })

  mockState.reachable = () => true
  mockState.importOutcome = () => ({ ok: false })
  const failedImport = await ghKeyring.storeCaptured(VALID_TOKEN)
  assert.equal(failedImport.stored, false)
  if (!failedImport.stored) {
    assert.equal(failedImport.stage, 'storage')
  }

  mockState.importOutcome = () => {
    throw new Error('fnox missing')
  }
  const thrownImport = await ghKeyring.storeCaptured(VALID_TOKEN)
  assert.equal(thrownImport.stored, false)
  if (!thrownImport.stored) {
    assert.equal(thrownImport.stage, 'storage')
  }

  mockState.importOutcome = () => ({ ok: true })
  mockState.removeCalls = 0
  mockState.removeOutcome = () => ({ ok: true })
  assert.deepEqual(await ghKeyring.storeCaptured(VALID_TOKEN), {
    length: VALID_TOKEN.length,
    stored: true,
  })

  // Expiring ghu_* tokens stay in gh's native keyring instead of copying a static snapshot to Fnox.
  let fnoxCalled = false
  mockState.importOutcome = () => {
    fnoxCalled = true
    return { ok: true }
  }
  assert.deepEqual(await ghKeyring.storeCaptured(EXPIRING_TOKEN), {
    expiring: true,
    length: EXPIRING_TOKEN.length,
    storage: 'native-cli',
    stored: true,
  })
  assert.equal(fnoxCalled, false)
  assert.equal(mockState.removeCalls, 1)

  // Stale Fnox removal errors are ignored when preserving native expiring tokens.
  mockState.removeOutcome = () => {
    throw new Error('fnox missing')
  }
  assert.deepEqual(await ghKeyring.storeCaptured(EXPIRING_TOKEN), {
    expiring: true,
    length: EXPIRING_TOKEN.length,
    storage: 'native-cli',
    stored: true,
  })

  // Non-expiring tokens surface fnox-unavailable throws cleanly as storage failures.
  mockState.importOutcome = () => {
    throw new Error(
      'fnox is unavailable. Install it with `pnpm run setup:security-tools` and retry.',
    )
  }
  const missingFnox = await ghKeyring.storeCaptured(VALID_TOKEN)
  assert.equal(missingFnox.stored, false)
  if (!missingFnox.stored) {
    assert.equal(missingFnox.stage, 'storage')
    assert.match(missingFnox.reason, /fnox is unavailable/u)
  }
})

test('readNativeGhCredential strips GH tokens, handles stdout, and maps read failures', async () => {
  mockState.spawnSyncResult = () => ({
    status: 0,
    stdout: `  ${VALID_TOKEN}  \n`,
  })
  assert.equal(await ghKeyring.readNativeGhCredential(), VALID_TOKEN)
  const passedEnv = mockState.spawnSyncCalls[0]!.options['env'] as Record<
    string,
    string | undefined
  >
  assert.equal(passedEnv['GH_TOKEN'], undefined)
  assert.equal(passedEnv['GITHUB_TOKEN'], undefined)
  assert.equal(passedEnv['GH_PROMPT_DISABLED'], '1')
  assert.equal(passedEnv['PATH'], '/usr/bin')

  mockState.env = undefined
  mockState.spawnSyncResult = () => ({ status: 0, stdout: null })
  assert.equal(await ghKeyring.readNativeGhCredential(), undefined)

  mockState.spawnSyncResult = () => ({ status: 128, stdout: '' })
  await assert.rejects(
    () => ghKeyring.readNativeGhCredential(),
    error =>
      error instanceof CredentialKeychainReadError &&
      error.reason === 'cancelled' &&
      error.status === 128,
  )

  mockState.spawnSyncResult = () => ({
    error: new Error('spawn failed'),
    status: 1,
    stdout: '',
  })
  await assert.rejects(
    () => ghKeyring.readNativeGhCredential(),
    error =>
      error instanceof CredentialKeychainReadError &&
      error.reason === 'uncertain-failure' &&
      error.status === 1,
  )

  mockState.spawnSyncResult = () => {
    throw new Error('unexpected throw')
  }
  await assert.rejects(
    () => ghKeyring.readNativeGhCredential(),
    error =>
      error instanceof CredentialKeychainReadError &&
      error.reason === 'uncertain-failure' &&
      error.status === null,
  )
})

test('captureFromGh handles initial read errors, browser login flow, and second read errors', async () => {
  // 1. Initial read throws prompt coordination error, read error, generic error.
  mockState.keychainPromptRead = async () => {
    throw new CredentialKeychainPromptCoordinationError()
  }
  const coordErr = await ghKeyring.captureFromGh()
  assert.equal(coordErr.stored, false)
  if (!coordErr.stored) {
    assert.equal(coordErr.stage, 'attention')
    assert.match(coordErr.reason, /ERR_CREDENTIAL_PROMPT_ATTENTION/u)
  }

  mockState.keychainPromptRead = async () => {
    throw new CredentialKeychainReadError('cancelled', 128)
  }
  const readErr = await ghKeyring.captureFromGh()
  assert.equal(readErr.stored, false)
  if (!readErr.stored) {
    assert.equal(readErr.stage, 'attention')
    assert.match(readErr.reason, /native Keychain read cancelled/u)
  }

  mockState.keychainPromptRead = async () => {
    throw new Error('boom')
  }
  const genericErr = await ghKeyring.captureFromGh()
  assert.equal(genericErr.stored, false)
  if (!genericErr.stored) {
    assert.equal(genericErr.stage, 'attention')
    assert.match(genericErr.reason, /needs attention/u)
  }

  // 2. Initial read succeeds and is reachable -> stores directly without device flow.
  let deviceFlowCalled = false
  mockState.keychainPromptRead = async (_key, op) => await op()
  mockState.spawnSyncResult = () => ({ status: 0, stdout: VALID_TOKEN })
  mockState.reachable = () => true
  mockState.spawnDeviceFlow = async () => {
    deviceFlowCalled = true
    return 0
  }
  assert.deepEqual(await ghKeyring.captureFromGh(), {
    length: VALID_TOKEN.length,
    stored: true,
  })
  assert.equal(deviceFlowCalled, false)

  // 3. Initial read absent -> browser flow fails -> candidate error.
  mockState.spawnSyncResult = () => ({ status: 0, stdout: '' })
  mockState.spawnDeviceFlow = async () => {
    throw new Error('browser failed')
  }
  const browserErr = await ghKeyring.captureFromGh()
  assert.deepEqual(browserErr, {
    reason: 'browser login could not complete; retry capture',
    stage: 'candidate',
    stored: false,
  })

  // 4. Browser flow runs spawnNativeGhLogin and strips GH_TOKEN/GITHUB_TOKEN, then second read succeeds.
  let readAttempt = 0
  mockState.spawnSyncResult = () => {
    readAttempt += 1
    return readAttempt === 1
      ? { status: 0, stdout: '' }
      : { status: 0, stdout: VALID_TOKEN }
  }
  mockState.spawnDeviceFlow = async spawnFn => {
    await spawnFn('gh', ['auth', 'login'], {
      env: { GH_TOKEN: 'bad', GITHUB_TOKEN: 'bad2', PATH: '/usr/bin' },
    })
    return 0
  }
  assert.deepEqual(await ghKeyring.captureFromGh(), {
    length: VALID_TOKEN.length,
    stored: true,
  })
  assert.equal(mockState.spawnCalls.length, 1)
  const loginEnv = mockState.spawnCalls[0]!.config['env'] as Record<
    string,
    string | undefined
  >
  assert.equal(loginEnv['GH_TOKEN'], undefined)
  assert.equal(loginEnv['GITHUB_TOKEN'], undefined)
  assert.equal(loginEnv['PATH'], '/usr/bin')

  // 5. Second read throws each attention error variant.
  let promptAttempt = 0
  mockState.spawnDeviceFlow = async () => 0
  mockState.spawnSyncResult = () => ({ status: 0, stdout: '' })
  for (const thrown of [
    new CredentialKeychainPromptCoordinationError(),
    new CredentialKeychainReadError('uncertain-failure', 1),
    new Error('second boom'),
  ]) {
    promptAttempt = 0
    mockState.keychainPromptRead = async (_key, op) => {
      promptAttempt += 1
      if (promptAttempt === 1) {
        return await op()
      }
      throw thrown
    }
    const secondErr = await ghKeyring.captureFromGh()
    assert.equal(secondErr.stored, false)
    if (!secondErr.stored) {
      assert.equal(secondErr.stage, 'attention')
    }
  }
})

test('CLI entrypoint executes main under isMainModule for stored and failed outcomes', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-auth-gh-keyring-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  const preloadPath = path.join(dir, 'preload.mjs')
  const childProcessUrl = scriptUrl('process/child-process.mts')
  const promptUrl = scriptUrl('auth/keychain-prompt.mts')
  const orgReachUrl = scriptUrl('auth/gh/org-reach.mts')
  const fnoxUrl = scriptUrl('auth/gh/fnox.mts')
  const deviceFlowUrl = scriptUrl('registry/gh-device-flow.mts')
  const q = '?cli-mock=1'

  writeFileSync(
    preloadPath,
    `
import { registerHooks } from 'node:module'
const targetUrl = ${JSON.stringify(TARGET_URL)}
const mocks = new Map([
  [${JSON.stringify(`${childProcessUrl}${q}`)}, \`
    export async function spawn() { return { code: 0, stdout: '', stderr: '' } }
    export function spawnSync() {
      return { status: 0, stdout: process.env.MOCK_TOKEN ?? '' }
    }
  \`],
  [${JSON.stringify(`${promptUrl}${q}`)}, \`
    export async function withCredentialKeychainRead(_key, op) { return await op() }
  \`],
  [${JSON.stringify(`${orgReachUrl}${q}`)}, \`
    export function orgReposReachable() { return process.env.MOCK_REACHABLE === '1' }
  \`],
  [${JSON.stringify(`${fnoxUrl}${q}`)}, \`
    export function importGhTokenIntoFnox() { return { ok: true } }
    export function removeGhTokenFromFnox() { return { ok: true } }
  \`],
  [${JSON.stringify(`${deviceFlowUrl}${q}`)}, \`
    export async function spawnGhDeviceFlowWith() { return 0 }
  \`],
])
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetUrl) {
      const resolved = nextResolve(specifier, context)
      const mockUrl = resolved.url + ${JSON.stringify(q)}
      if (mocks.has(mockUrl)) {
        return { ...resolved, url: mockUrl }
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
    ['--import', preloadPath, GH_KEYRING_PATH],
    {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, MOCK_REACHABLE: '1', MOCK_TOKEN: VALID_TOKEN },
      timeout: 15_000,
    },
  )
  assert.equal(okRun.status, 0, okRun.stderr)
  assert.deepEqual(JSON.parse(okRun.stdout), {
    length: VALID_TOKEN.length,
    stored: true,
  })

  const failRun = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, GH_KEYRING_PATH],
    {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, MOCK_REACHABLE: '0', MOCK_TOKEN: '' },
      timeout: 15_000,
    },
  )
  assert.equal(failRun.status, 1, failRun.stderr)
  assert.equal(
    (JSON.parse(failRun.stdout) as { stored: boolean }).stored,
    false,
  )
})
