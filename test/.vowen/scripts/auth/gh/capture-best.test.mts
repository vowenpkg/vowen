import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { CaptureOutcome } from '../../../../../.vowen/scripts/auth/capture/gh-keyring.mts'

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/auth/gh/capture-best.mts',
    import.meta.url,
  ),
)

interface CaptureBestMockState {
  ghCalls: number
  ghOutcome: CaptureOutcome
  osxCalls: number
  osxOutcome: CaptureOutcome
}

const MOCK_KEY = Symbol.for('vowen.test.ghCaptureBestMocks')
const mockState: CaptureBestMockState = {
  ghCalls: 0,
  ghOutcome: { stored: false, stage: 'candidate', reason: 'unset' },
  osxCalls: 0,
  osxOutcome: { stored: false, stage: 'candidate', reason: 'unset' },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:capture-best-gh-keyring') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghCaptureBestMocks')]
          export async function captureFromGh() {
            state.ghCalls += 1
            return state.ghOutcome
          }
        `,
      }
    }
    if (url === 'mock:capture-best-osxkeychain') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghCaptureBestMocks')]
          export async function captureFromOsxKeychain() {
            state.osxCalls += 1
            return state.osxOutcome
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/auth/gh/capture-best.mts')
    ) {
      if (specifier === '../capture/gh-keyring.mts') {
        return { shortCircuit: true, url: 'mock:capture-best-gh-keyring' }
      }
      if (specifier === '../capture/osxkeychain.mts') {
        return { shortCircuit: true, url: 'mock:capture-best-osxkeychain' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { SCRIPT_META, captureBest } =
  await import('../../../../../.vowen/scripts/auth/gh/capture-best.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMockState(): void {
  mockState.ghCalls = 0
  mockState.ghOutcome = { stored: false, stage: 'candidate', reason: 'unset' }
  mockState.osxCalls = 0
  mockState.osxOutcome = { stored: false, stage: 'candidate', reason: 'unset' }
}

test('SCRIPT_META exposes result JSON metadata', () => {
  assert.equal(SCRIPT_META.json, 'result')
  assert.match(SCRIPT_META.describe, /GitHub credential/)
  assert.match(SCRIPT_META.help, /capture-best\.mts/)
})

test('captureBest returns gh-keyring outcome directly when stored', async () => {
  resetMockState()
  mockState.ghOutcome = { stored: true, length: 40 }
  const outcome = await captureBest()
  assert.deepEqual(outcome, {
    stored: true,
    length: 40,
    source: 'gh-keyring',
    orgRepos: true,
  })
  assert.equal(mockState.ghCalls, 1)
  assert.equal(mockState.osxCalls, 0)
})

test('captureBest short-circuits on gh attention and storage failures', async () => {
  for (const stage of ['attention', 'storage'] as const) {
    resetMockState()
    mockState.ghOutcome = {
      stored: false,
      stage,
      reason: `${stage} failure`,
    }
    const outcome = await captureBest()
    assert.deepEqual(outcome, {
      stored: false,
      stage,
      reason: `${stage} failure`,
    })
    assert.equal(mockState.ghCalls, 1)
    assert.equal(mockState.osxCalls, 0)
  }
})

test('captureBest falls back to osxkeychain when gh candidate fails', async () => {
  resetMockState()
  mockState.ghOutcome = {
    stored: false,
    stage: 'candidate',
    reason: 'missing login',
  }
  mockState.osxOutcome = { stored: true, length: 44 }
  const outcome = await captureBest()
  assert.deepEqual(outcome, {
    stored: true,
    length: 44,
    source: 'osxkeychain',
    orgRepos: true,
  })
  assert.equal(mockState.ghCalls, 1)
  assert.equal(mockState.osxCalls, 1)
})

test('captureBest combines reasons when both gh and osxkeychain fail', async () => {
  resetMockState()
  mockState.ghOutcome = {
    stored: false,
    stage: 'candidate',
    reason: 'no gh token',
  }
  mockState.osxOutcome = {
    stored: false,
    stage: 'candidate',
    reason: 'no keychain entry',
  }
  const outcome = await captureBest()
  assert.deepEqual(outcome, {
    stored: false,
    reason: 'gh: no gh token; osxkeychain: no keychain entry',
  })
  assert.equal(mockState.ghCalls, 1)
  assert.equal(mockState.osxCalls, 1)
})

test('CLI entrypoint executes main under isMainModule for success and failure', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gh-capture-best-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const ghMockPath = path.join(dir, 'gh-keyring.mjs')
  const osxMockPath = path.join(dir, 'osxkeychain.mjs')
  const preloadPath = path.join(dir, 'preload.mjs')

  writeFileSync(
    ghMockPath,
    `import process from 'node:process'
export async function captureFromGh() {
  if (process.env.MOCK_GH_STORED === '1') {
    return { stored: true, length: 36 }
  }
  return { stored: false, stage: 'candidate', reason: 'gh missing' }
}
`,
  )
  writeFileSync(
    osxMockPath,
    `export async function captureFromOsxKeychain() {
  return { stored: false, stage: 'candidate', reason: 'osx missing' }
}
`,
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/.vowen/scripts/auth/gh/capture-best.mts')) {
      if (specifier === '../capture/gh-keyring.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(ghMockPath).href)} }
      }
      if (specifier === '../capture/osxkeychain.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(osxMockPath).href)} }
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const describeResult = nodeSpawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeResult.status, 0, describeResult.stderr)
  assert.match(describeResult.stdout, /capture a verified GitHub credential/)

  const successResult = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH],
    {
      encoding: 'utf8',
      env: { ...process.env, MOCK_GH_STORED: '1' },
    },
  )
  assert.equal(successResult.status, 0, successResult.stderr)
  assert.deepEqual(JSON.parse(successResult.stdout.trim()), {
    stored: true,
    length: 36,
    source: 'gh-keyring',
    orgRepos: true,
  })

  const failureResult = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH],
    {
      encoding: 'utf8',
      env: { ...process.env, MOCK_GH_STORED: '0' },
    },
  )
  assert.equal(failureResult.status, 1, failureResult.stderr)
  assert.deepEqual(JSON.parse(failureResult.stdout.trim()), {
    stored: false,
    reason: 'gh: gh missing; osxkeychain: osx missing',
  })
})
