import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface SafePlaceholdersMockState {
  collectTestFilesOverride?: ((repoRoot: string) => string[]) | undefined
  debugs: Array<[string, string]>
  errors: string[]
  fails: string[]
  groupDepth: number
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  scriptArgs: string[]
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.testCredentialsAreSafePlaceholders')
const state: SafePlaceholdersMockState = {
  debugs: [],
  errors: [],
  fails: [],
  groupDepth: 0,
  isMain: true,
  repoRoot: '',
  runMainCalls: [],
  scriptArgs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/test-credentials-are-safe-placeholders.mts'),
).href
const FIXTURE_NAMES_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/fixture-names-are-descriptive.mts'),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:tcsp-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:tcsp-script-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:tcsp-debug' }
      }
      if (specifier === './fixture-names-are-descriptive.mts') {
        return { shortCircuit: true, url: 'mock:tcsp-fixture-names' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:tcsp-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:tcsp-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:tcsp-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testCredentialsAreSafePlaceholders')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:tcsp-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testCredentialsAreSafePlaceholders')]
          export function getScriptArgs() { return s.scriptArgs }
          export function getScriptLogger() {
            return {
              error: msg => s.errors.push(msg),
              fail: msg => s.fails.push(msg),
              group: () => { s.groupDepth += 1 },
              groupEnd: () => { s.groupDepth -= 1 },
              info: () => {},
              log: () => {},
              warn: () => {},
            }
          }
        `,
      }
    }
    if (url === 'mock:tcsp-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testCredentialsAreSafePlaceholders')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === 'mock:tcsp-fixture-names') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { collectTestFiles as realCollect } from ${JSON.stringify(FIXTURE_NAMES_URL)}
          const s = globalThis[Symbol.for('vowen.test.testCredentialsAreSafePlaceholders')]
          export function collectTestFiles(repoRoot) {
            return s.collectTestFilesOverride
              ? s.collectTestFilesOverride(repoRoot)
              : realCollect(repoRoot)
          }
        `,
      }
    }
    if (url === 'mock:tcsp-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.testCredentialsAreSafePlaceholders')].isMain
          }
        `,
      }
    }
    if (url === 'mock:tcsp-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testCredentialsAreSafePlaceholders')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  main,
  SAFE_PLACEHOLDER_FIX,
  SAFE_PLACEHOLDER_RULE,
  scanContentForCredentials,
  scanFilesForCredentials,
} =
  await import('../../../../.vowen/scripts/check/test-credentials-are-safe-placeholders.mts')

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-safe-placeholders-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeFile(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

function makeUnvouchedToken(): string {
  // Assemble at runtime so no unvouched token literal is stored in test source.
  return ['ghp_', 'ZzYyXxWwVvUuTtSsRrQqPpOoNnMmLlKk'].join('')
}

function makeUnvouchedUuidUrl(): string {
  return [
    'https://registry.example.test',
    '/-/npm/v1/tokens/token/',
    '12345678-9abc-4def-8123-456789abcdef',
  ].join('')
}

describe('test-credentials-are-safe-placeholders', () => {
  const originalArgv = process.argv
  const originalExitCode = process.exitCode

  afterEach(() => {
    process.argv = originalArgv
    process.exitCode = originalExitCode
    state.collectTestFilesOverride = undefined
    state.debugs = []
    state.errors = []
    state.fails = []
    state.groupDepth = 0
    state.scriptArgs = []
  })

  it('scanContentForCredentials allows sanctioned placeholders, nil UUIDs, and suppressed lines', () => {
    const safeToken = ['ghp_', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('')
    const nilUuidUrl = [
      'https://registry.example.test',
      '/-/npm/v1/tokens/token/',
      '00000000-0000-0000-0000-000000000000',
    ].join('')
    const content = [
      `const okToken = '${safeToken}'`,
      `const okUrl = '${nilUuidUrl}'`,
      `// oxlint-disable-next-line ${SAFE_PLACEHOLDER_RULE} -- rule fixture`,
      `const waivedToken = '${makeUnvouchedToken()}'`,
    ].join('\n')

    assert.deepEqual(
      scanContentForCredentials('test/safe.test.mts', content),
      [],
    )
  })

  it('scanContentForCredentials flags unvouched secrets and non-nil credential UUIDs without echoing values', () => {
    const secret = makeUnvouchedToken()
    const uuidUrl = makeUnvouchedUuidUrl()
    const content = `const token = '${secret}'\r\nconst url = '${uuidUrl}'`

    const findings = scanContentForCredentials('test/bad.test.mts', content)
    assert.equal(findings.length, 2)
    assert.deepEqual(findings[0], {
      file: 'test/bad.test.mts',
      line: 1,
      reason:
        'GitHub personal access token (ghp_) is not written from the placeholder vocabulary',
    })
    assert.deepEqual(findings[1], {
      file: 'test/bad.test.mts',
      line: 2,
      reason:
        'a UUID in a credential URL must be the nil UUID 00000000-0000-0000-0000-000000000000',
    })
    assert.equal(findings[0]!.reason.includes(secret), false)
  })

  it('scanFilesForCredentials reads existing files and skips unreadable or missing paths', t => {
    const root = makeTempDir(t)
    writeFile(
      path.join(root, 'test/clean.test.mts'),
      `const safe = '${['ghp_', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('')}'`,
    )
    writeFile(
      path.join(root, 'test/dirty.test.mts'),
      `const secret = '${makeUnvouchedToken()}'`,
    )

    const findings = scanFilesForCredentials(root, [
      'test/missing.test.mts',
      'test/clean.test.mts',
      'test/dirty.test.mts',
    ])
    assert.equal(findings.length, 1)
    assert.equal(findings[0]!.file, 'test/dirty.test.mts')
  })

  it('main scans positional paths when supplied, sorts them, and exits 1 on findings', t => {
    const root = makeTempDir(t)
    writeFile(
      path.join(root, 'test/zeta.test.mts'),
      `const zSecret = '${makeUnvouchedToken()}'`,
    )
    writeFile(
      path.join(root, 'test/alpha.test.mts'),
      `const aUrl = '${makeUnvouchedUuidUrl()}'`,
    )
    state.setRepoRoot!(root)
    state.scriptArgs = ['test/zeta.test.mts', '--quiet', 'test/alpha.test.mts']
    process.argv = ['node', 'script.mts', '--quiet']

    const exitCode = main()
    assert.equal(exitCode, 1)
    assert.equal(process.exitCode, 1)
    assert.equal(state.groupDepth, 0)
    assert.equal(state.fails.length, 1)
    assert.equal(state.errors.length, 4)
    assert.match(state.errors[0]!, /^test\/alpha\.test\.mts:1 — /)
    assert.match(state.errors[1]!, /^test\/zeta\.test\.mts:1 — /)
    assert.equal(state.errors[2], SAFE_PLACEHOLDER_FIX)
    assert.match(state.errors[3]!, new RegExp(SAFE_PLACEHOLDER_RULE))
  })

  it('main falls back to collectTestFiles and respects --quiet on success', t => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')

    const root = makeTempDir(t)
    writeFile(path.join(root, 'test/ok.test.mts'), 'export const value = 1\n')
    state.setRepoRoot!(root)
    state.collectTestFilesOverride = () => ['test/ok.test.mts']

    process.argv = ['node', 'script.mts']
    assert.equal(state.runMainCalls[0]!.fn(), 0)
    assert.equal(state.debugs.length, 1)
    assert.match(
      state.debugs[0]![1],
      /1 test file\(s\) carry only sanctioned placeholder credentials/,
    )

    state.debugs = []
    process.argv = ['node', 'script.mts', '--quiet']
    assert.equal(main(), 0)
    assert.equal(state.debugs.length, 0)
  })
})
