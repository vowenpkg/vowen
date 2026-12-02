import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it, mock } from 'node:test'

import { withEnv } from '../../../../.vowen/scripts/env/rewire.mts'
import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface SpawnSyncResult {
  stdout?: unknown
}

const MOCK_KEY = Symbol.for('vowen.test.gitCredentialsAmbientMocks')
const mockState = {
  debugCalls: [] as Array<{ args: unknown[]; ns: string }>,
  fails: [] as string[],
  runMainCalls: [] as Array<{
    fn: () => Promise<number>
    meta: ScriptMeta
  }>,
  spawnCalls: [] as Array<{ args: string[]; cmd: string; opts: unknown }>,
  spawnSyncHandler: ((_cmd, _args, _opts) => ({
    stdout: '',
  })) as (cmd: string, args: string[], opts: unknown) => SpawnSyncResult,
  warns: [] as string[],
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:git-creds-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.gitCredentialsAmbientMocks')]
          export function spawnSync(cmd, args, opts) {
            state.spawnCalls.push({ cmd, args, opts })
            return state.spawnSyncHandler(cmd, args, opts)
          }
        `,
      }
    }
    if (url === 'mock:git-creds-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.gitCredentialsAmbientMocks')]
          export function getScriptLogger() {
            return {
              fail: message => state.fails.push(message),
              warn: message => state.warns.push(message),
            }
          }
        `,
      }
    }
    if (url === 'mock:git-creds-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.gitCredentialsAmbientMocks')]
          export function debugNs(ns, ...args) {
            state.debugCalls.push({ ns, args })
          }
        `,
      }
    }
    if (url === 'mock:git-creds-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:git-creds-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.gitCredentialsAmbientMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/git-credentials-are-not-ambient.mts',
      )
    ) {
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:git-creds-child-process' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:git-creds-script-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:git-creds-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:git-creds-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:git-creds-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  CREDENTIAL_HOST,
  GH_HELPER_RE,
  OAUTH_HELPER_RE,
  PLAINTEXT_HELPER_RE,
  SCRIPT_META,
  assessCredentialPosture,
  main,
  readConfiguredHelpers,
  readCredentialPosture,
  readOauthSecretKeys,
} =
  await import('../../../../.vowen/scripts/check/git-credentials-are-not-ambient.mts')

after(() => {
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.debugCalls.length = 0
  mockState.fails.length = 0
  mockState.spawnCalls.length = 0
  mockState.warns.length = 0
  mockState.spawnSyncHandler = () => ({ stdout: '' })
}

describe('git-credentials-are-not-ambient', () => {
  it('exports expected host and helper regexes', () => {
    assert.equal(CREDENTIAL_HOST, 'github.com')
    assert.equal(PLAINTEXT_HELPER_RE.test('store'), true)
    assert.equal(PLAINTEXT_HELPER_RE.test('/usr/bin/store --file /tmp/c'), true)
    assert.equal(PLAINTEXT_HELPER_RE.test('osxkeychain'), false)
    assert.equal(GH_HELPER_RE.test('/usr/bin/gh auth git-credential'), true)
    assert.equal(OAUTH_HELPER_RE.test('git-credential-oauth'), true)
    assert.equal(
      OAUTH_HELPER_RE.test('/opt/homebrew/bin/git-credential-oauth'),
      true,
    )
  })

  it('assesses clean, blocking, and advisory credential postures', () => {
    assert.deepEqual(
      assessCredentialPosture({
        helpers: [],
        oauthSecretKeys: [],
        plaintextStoreExists: false,
      }),
      [],
    )

    const findings = assessCredentialPosture({
      helpers: [
        'osxkeychain',
        'store --file /tmp/git-creds',
        '/opt/homebrew/bin/git-credential-oauth',
        '!/usr/bin/gh auth git-credential',
      ],
      oauthSecretKeys: ['credential.oauthclientsecret'],
      plaintextStoreExists: true,
    })

    assert.equal(findings.length, 5)
    assert.equal(findings[0]?.severity, 'blocking')
    assert.equal(findings[0]?.hazard, '~/.git-credentials exists')
    assert.equal(findings[1]?.severity, 'blocking')
    assert.equal(
      findings[1]?.hazard,
      'credential.helper = store --file /tmp/git-creds',
    )
    assert.equal(findings[2]?.severity, 'advisory')
    assert.equal(
      findings[2]?.hazard,
      'credential.helper = /opt/homebrew/bin/git-credential-oauth',
    )
    assert.equal(findings[3]?.severity, 'advisory')
    assert.equal(
      findings[3]?.hazard,
      'credential.helper = !/usr/bin/gh auth git-credential',
    )
    assert.equal(findings[4]?.severity, 'blocking')
    assert.equal(
      findings[4]?.hazard,
      'credential.oauthclientsecret is set in git config',
    )
  })

  it('reads configured helpers across global and host keys and handles non-string stdout', t => {
    t.after(resetMocks)
    resetMocks()

    mockState.spawnSyncHandler = (_cmd, args) => {
      if (args[2] === 'credential.helper') {
        return { stdout: '  osxkeychain \r\n\n  store  \n' }
      }
      if (args[2] === 'credential.https://github.com.helper') {
        return { stdout: '!/usr/bin/gh auth git-credential\n' }
      }
      return { stdout: '' }
    }

    assert.deepEqual(readConfiguredHelpers(), [
      'osxkeychain',
      'store',
      '!/usr/bin/gh auth git-credential',
    ])
    assert.equal(mockState.spawnCalls.length, 2)

    mockState.spawnSyncHandler = () => ({ stdout: undefined })
    assert.deepEqual(readConfiguredHelpers(), [])
  })

  it('reads oauth secret keys without returning secret values and handles malformed lines', t => {
    t.after(resetMocks)
    resetMocks()

    mockState.spawnSyncHandler = () => ({
      stdout: [
        'no-separator-line',
        ' leading-space-only',
        'credential.empty   ',
        'credential.oauthclientsecret super-secret-value\r',
        'github.oauthclientsecret   another-secret  ',
      ].join('\n'),
    })

    const keys = readOauthSecretKeys()
    assert.deepEqual(keys, [
      'credential.oauthclientsecret',
      'github.oauthclientsecret',
    ])
    assert.equal(keys.join(' ').includes('super-secret-value'), false)

    mockState.spawnSyncHandler = () => ({ stdout: null })
    assert.deepEqual(readOauthSecretKeys(), [])
  })

  it('reads full credential posture using mocked homedir', t => {
    const tmpHome = mkdtempSync(path.join(os.tmpdir(), 'vowen-git-creds-'))
    t.after(() => {
      rmSync(tmpHome, { recursive: true, force: true })
      resetMocks()
    })
    resetMocks()

    mock.method(os, 'homedir', () => tmpHome)
    mockState.spawnSyncHandler = (_cmd, args) => {
      if (args[1] === '--get-all' && args[2] === 'credential.helper') {
        return { stdout: 'osxkeychain\n' }
      }
      return { stdout: '' }
    }

    assert.deepEqual(readCredentialPosture(), {
      helpers: ['osxkeychain'],
      oauthSecretKeys: [],
      plaintextStoreExists: false,
    })

    writeFileSync(
      path.join(tmpHome, '.git-credentials'),
      'https://user:tok@github.com\n',
    )
    assert.deepEqual(readCredentialPosture(), {
      helpers: ['osxkeychain'],
      oauthSecretKeys: [],
      plaintextStoreExists: true,
    })
  })

  it('skips checks under CI and handles clean, advisory, blocking, and --quiet modes in main()', async t => {
    const tmpHome = mkdtempSync(path.join(os.tmpdir(), 'vowen-git-creds-main-'))
    const prevArgv = process.argv
    t.after(() => {
      process.argv = prevArgv
      rmSync(tmpHome, { recursive: true, force: true })
      resetMocks()
    })

    mock.method(os, 'homedir', () => tmpHome)

    // CI short-circuit
    resetMocks()
    process.argv = ['node', 'script.mts']
    const ciExit = await withEnv({ CI: '1' }, () => main())
    assert.equal(ciExit, 0)
    assert.equal(mockState.spawnCalls.length, 0)

    // Clean posture, normal output (logs debugNs)
    resetMocks()
    const cleanExit = await withEnv({ CI: undefined }, () => main())
    assert.equal(cleanExit, 0)
    assert.equal(mockState.fails.length, 0)
    assert.equal(mockState.warns.length, 0)
    assert.equal(mockState.debugCalls.length, 1)
    assert.equal(mockState.debugCalls[0]?.ns, 'vowen:check')

    // Clean posture, --quiet suppresses debugNs
    resetMocks()
    process.argv = ['node', 'script.mts', '--quiet']
    const quietCleanExit = await withEnv({ CI: undefined }, () => main())
    assert.equal(quietCleanExit, 0)
    assert.equal(mockState.debugCalls.length, 0)

    // Advisory only, non-quiet warns and skips debugNs
    resetMocks()
    process.argv = ['node', 'script.mts']
    mockState.spawnSyncHandler = (_cmd, args) => {
      if (args[1] === '--get-all' && args[2] === 'credential.helper') {
        return { stdout: '!/usr/bin/gh auth git-credential\n' }
      }
      return { stdout: '' }
    }
    const advisoryExit = await withEnv({ CI: undefined }, () => main())
    assert.equal(advisoryExit, 0)
    assert.equal(mockState.warns.length, 1)
    assert.equal(mockState.debugCalls.length, 0)

    // Advisory only, --quiet suppresses warn
    resetMocks()
    process.argv = ['node', 'script.mts', '--quiet']
    const quietAdvisoryExit = await withEnv({ CI: undefined }, () => main())
    assert.equal(quietAdvisoryExit, 0)
    assert.equal(mockState.warns.length, 0)

    // Blocking + advisory, non-quiet reports fail and warn and returns 1
    resetMocks()
    process.argv = ['node', 'script.mts']
    mockState.spawnSyncHandler = (_cmd, args) => {
      if (args[1] === '--get-all' && args[2] === 'credential.helper') {
        return { stdout: 'store\n!/usr/bin/gh auth git-credential\n' }
      }
      return { stdout: '' }
    }
    const blockingExit = await withEnv({ CI: undefined }, () => main())
    assert.equal(blockingExit, 1)
    assert.equal(mockState.fails.length, 1)
    assert.equal(mockState.warns.length, 1)
  })

  it('registers entrypoint with runMain and SCRIPT_META', async t => {
    const tmpHome = mkdtempSync(
      path.join(os.tmpdir(), 'vowen-git-creds-entry-'),
    )
    t.after(() => {
      rmSync(tmpHome, { recursive: true, force: true })
      resetMocks()
    })
    resetMocks()
    mock.method(os, 'homedir', () => tmpHome)

    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta, SCRIPT_META)
    assert.equal(SCRIPT_META.json, 'result')

    const code = await withEnv({ CI: '1' }, () =>
      mockState.runMainCalls[0]!.fn(),
    )
    assert.equal(code, 0)
  })
})
