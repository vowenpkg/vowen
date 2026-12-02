import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface KeychainMockState {
  debugs: Array<[string, string]>
  fails: string[]
  globFiles: string[]
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
}

const MOCK_KEY = Symbol.for('vowen.test.keychainReadsAreTestSafe')
const globals = globalThis as Record<PropertyKey, unknown>

const tempRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-keychain-safe-root-'),
)

const state: KeychainMockState = {
  debugs: [],
  fails: [],
  globFiles: [],
  isMain: true,
  repoRoot: tempRepoRoot,
  runMainCalls: [],
}
globals[MOCK_KEY] = state

const TARGET_URL = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../.vowen/scripts/check/keychain-reads-are-test-safe.mts',
  ),
).href

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === './_shared/utils.mts') {
        return { shortCircuit: true, url: 'mock:keychain-safe-utils' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:keychain-safe-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:keychain-safe-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:keychain-safe-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:keychain-safe-logger' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:keychain-safe-paths' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:keychain-safe-utils') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.keychainReadsAreTestSafe')]
          export function globSync() { return s.globFiles }
          export function normalizePath(value) { return value.replaceAll('\\\\', '/') }
        `,
      }
    }
    if (url === 'mock:keychain-safe-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.keychainReadsAreTestSafe')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === 'mock:keychain-safe-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.keychainReadsAreTestSafe')].isMain
          }
        `,
      }
    }
    if (url === 'mock:keychain-safe-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.keychainReadsAreTestSafe')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    if (url === 'mock:keychain-safe-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.keychainReadsAreTestSafe')]
          export function getScriptLogger() {
            return {
              fail: msg => s.fails.push(String(msg)),
              error: msg => s.fails.push(String(msg)),
            }
          }
        `,
      }
    }
    if (url === 'mock:keychain-safe-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.keychainReadsAreTestSafe')]
          export const REPO_ROOT = s.repoRoot
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  GH_CAPTURE_READER,
  GIT_CAPTURE_READER,
  KEYCHAIN_MACOS,
  KEYCHAIN_READ,
  SANCTIONED_READER,
  SANCTIONED_WRITER,
  SCRIPT_META,
  SELF_PATH,
  TEST_ESCAPE,
  findKeychainReads,
  main,
} =
  await import('../../../../.vowen/scripts/check/keychain-reads-are-test-safe.mts')

after(() => {
  hook.deregister()
  rmSync(tempRepoRoot, { recursive: true, force: true })
  delete globals[MOCK_KEY]
})

beforeEach(() => {
  state.debugs = []
  state.fails = []
  state.globFiles = []
})

function fromMap(entries: Record<string, string>): {
  files: string[]
  read: (file: string) => string
} {
  return {
    files: Object.keys(entries),
    read: file => entries[file] ?? '',
  }
}

describe('findKeychainReads', () => {
  it('skips scanning its own checker path', () => {
    const { files, read } = fromMap({
      [`/repo/${SELF_PATH}`]: `import '${KEYCHAIN_READ}'; ['find-generic-password', '-w']`,
    })
    assert.deepEqual(findKeychainReads(files, read), [])
  })

  it('flags backend imports, native reads/writes/deletes, gh/git reads, and 1Password calls outside boundaries', () => {
    const { files, read } = fromMap({
      'src/backend-from.mts': `import { read } from './${KEYCHAIN_READ}'`,
      'src/backend-dyn.mts': `const m = await import('./${KEYCHAIN_MACOS}')`,
      'src/pw-read.mts': `const args = ['find-generic-password', '-s', 'svc', '-w']`,
      'src/pw-write-cmd.mts': 'const command = `add-generic-password -s svc`',
      'src/pw-write-argv.mts': `const args = ['add-generic-password', '-s', 'svc']`,
      'src/pw-delete.mts': `const args = ['delete-generic-password', '-s', 'svc']`,
      'src/gh.mts': `const args = ['auth', 'token']`,
      'src/git.mts': `const args = ['credential', 'fill']`,
      'src/op-call.mts': `run('op', ['read', 'op://vault/item'])`,
      'src/op-auth.mts': `authorizeOnePasswordTerminal()`,
      'src/op-safe.mts': `withOnePasswordRead(() => run('op', ['read']))`,
      'src/clean.mts': `export const ok = true`,
    })

    const findings = findKeychainReads(files, read)
    assert.deepEqual(
      findings.map(f => [f.file, f.reason]),
      [
        [
          'src/backend-from.mts',
          `imports a Keychain backend outside the shared store. Fix: import from ${SANCTIONED_READER}.`,
        ],
        [
          'src/backend-dyn.mts',
          `imports a Keychain backend outside the shared store. Fix: import from ${SANCTIONED_READER}.`,
        ],
        [
          'src/pw-read.mts',
          `runs a native Keychain password read outside ${SANCTIONED_READER}.`,
        ],
        [
          'src/pw-write-cmd.mts',
          `runs a native Keychain write outside ${SANCTIONED_WRITER}.`,
        ],
        [
          'src/pw-write-argv.mts',
          `runs a native Keychain write outside ${SANCTIONED_WRITER}.`,
        ],
        [
          'src/pw-delete.mts',
          `runs a native Keychain delete outside ${SANCTIONED_READER}.`,
        ],
        [
          'src/gh.mts',
          `reads the native gh token outside ${GH_CAPTURE_READER}.`,
        ],
        [
          'src/git.mts',
          `reads a native Git credential outside ${GIT_CAPTURE_READER}.`,
        ],
        [
          'src/op-call.mts',
          'calls 1Password outside the shared pending request adapter. Fix: use withOnePasswordRead.',
        ],
        [
          'src/op-auth.mts',
          'calls 1Password outside the shared pending request adapter. Fix: use withOnePasswordRead.',
        ],
      ],
    )
  })

  it('enforces boundary guards on sanctioned reader, writer, gh capture, and git capture', () => {
    const validSharedGuard = [
      `import { withCredentialKeychainRead } from './keychain/store.mts'`,
      `import { credentialKeychainReadKey } from './keychain-prompt.mts'`,
      `withCredentialKeychainRead(credentialKeychainReadKey('k'))`,
    ].join('\n')

    const { files: failingFiles, read: readFailing } = fromMap({
      [SANCTIONED_READER]: `import { x } from './${KEYCHAIN_READ}'`,
      [SANCTIONED_WRITER]: `const args = ['add-generic-password']`,
      [GH_CAPTURE_READER]: `const args = ['auth', 'token']`,
      [GIT_CAPTURE_READER]: `const args = ['credential', 'fill']`,
    })
    const boundaryFailures = findKeychainReads(failingFiles, readFailing)
    assert.equal(boundaryFailures.length, 4)
    assert.match(boundaryFailures[0]!.reason, /lost its test escape/)
    assert.match(boundaryFailures[1]!.reason, /without the shared prompt/)
    assert.match(boundaryFailures[2]!.reason, /reads gh credentials without/)
    assert.match(boundaryFailures[3]!.reason, /reads Git credentials without/)

    const { files: passingFiles, read: readPassing } = fromMap({
      [SANCTIONED_READER]: [
        `import { x } from './${KEYCHAIN_MACOS}'`,
        `if (${TEST_ESCAPE}) {}`,
        `withCredentialKeychainPrompt(() => {})`,
        `withCredentialKeychainRead(credentialKeychainReadKey('k'))`,
      ].join('\n'),
      [SANCTIONED_WRITER]: [
        `const args = ['add-generic-password']`,
        `withCredentialKeychainPrompt(() => {})`,
      ].join('\n'),
      [GH_CAPTURE_READER]: `const args = ['auth', 'token']\n${validSharedGuard}`,
      [GIT_CAPTURE_READER]: `const args = ['credential', 'fill']\n${validSharedGuard}`,
    })
    assert.deepEqual(findKeychainReads(passingFiles, readPassing), [])
  })
})

describe('main', () => {
  it('registers SCRIPT_META with runMain at import time and succeeds with or without --quiet', async t => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta, SCRIPT_META)

    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-keychain-main-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const cleanFile = path.join(dir, 'clean.mts')
    mkdirSync(path.dirname(cleanFile), { recursive: true })
    writeFileSync(cleanFile, 'export const clean = 1\n', 'utf8')
    state.globFiles = [cleanFile]

    const prevArgv = [...process.argv]
    t.after(() => {
      process.argv = prevArgv
    })

    process.argv = ['node', 'script.mts']
    assert.equal(await state.runMainCalls[0]!.fn(), 0)
    assert.equal(state.fails.length, 0)
    assert.equal(state.debugs.length, 1)
    assert.equal(state.debugs[0]![0], 'vowen:check')

    state.debugs = []
    process.argv = ['node', 'script.mts', '--quiet']
    assert.equal(await main(), 0)
    assert.equal(state.debugs.length, 0)
  })

  it('logs failures and returns 1 when findings exist', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-keychain-fail-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const badFile = path.join(dir, 'bad.mts')
    writeFileSync(badFile, `const args = ['auth', 'token']\n`, 'utf8')
    state.globFiles = [badFile]

    assert.equal(await main(), 1)
    assert.equal(state.fails.length, 1)
    assert.match(state.fails[0]!, /reads the native gh token outside/)
  })
})
