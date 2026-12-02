import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { ALLOWLIST_REL } from '../../../../packages/ai/catalog/hooks/vowen/_shared/fetch-allowlist.mts'

interface LoggerCall {
  level: string
  message: string
}

interface GitSyncResultMock {
  status: number | null
  stdout: string | Buffer
}

interface SubsetMockState {
  debugCalls: Array<{ namespaces: string; args: unknown[] }>
  gitSync: (args: readonly string[], opts?: unknown) => GitSyncResultMock
  loggerCalls: LoggerCall[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
}

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/fetch-allowlist-is-gh-aw-subset.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.fetchAllowlistIsGhAwSubset.mocks')

const tmpBase = mkdtempSync(path.join(os.tmpdir(), 'vowen-gh-aw-subset-'))

const state: SubsetMockState = {
  debugCalls: [],
  gitSync: () => ({ status: 0, stdout: '' }),
  loggerCalls: [],
  repoRoot: tmpBase,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fetchAllowlistIsGhAwSubset.mocks')]
export function getScriptLogger() {
  return {
    info(message) { state.loggerCalls.push({ level: 'info', message }) },
    log(message) { state.loggerCalls.push({ level: 'log', message }) },
    warn(message) { state.loggerCalls.push({ level: 'warn', message }) },
    error(message) { state.loggerCalls.push({ level: 'error', message }) },
    fail(message) { state.loggerCalls.push({ level: 'fail', message }) },
    substep(message) { state.loggerCalls.push({ level: 'substep', message }) },
  }
}
`)

const DEBUG_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fetchAllowlistIsGhAwSubset.mocks')]
export function debugNs(namespaces, ...args) {
  state.debugCalls.push({ namespaces, args })
}
`)

const GIT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fetchAllowlistIsGhAwSubset.mocks')]
export function gitSync(args, opts) {
  return state.gitSync(args, opts)
}
`)

const PATHS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fetchAllowlistIsGhAwSubset.mocks')]
export const REPO_ROOT = state.repoRoot
`)

const IS_MAIN_MOCK_URL = inlineModule(`
export function isMainModule() { return true }
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fetchAllowlistIsGhAwSubset.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: DEBUG_MOCK_URL }
      }
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: GIT_MOCK_URL }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: PATHS_MOCK_URL }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: IS_MAIN_MOCK_URL }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: MAIN_RUN_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
  rmSync(tmpBase, { force: true, recursive: true })
})

const mod =
  await import('../../../../.vowen/scripts/check/fetch-allowlist-is-gh-aw-subset.mts')

function resetTmpRepo(): void {
  rmSync(path.join(tmpBase, '.config'), { force: true, recursive: true })
  rmSync(path.join(tmpBase, 'locks'), { force: true, recursive: true })
}

function writeAllowlist(content: string): void {
  const filePath = path.join(tmpBase, ALLOWLIST_REL)
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

function writeLockFile(name: string, content: string): string {
  const filePath = path.join(tmpBase, 'locks', name)
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
  return filePath
}

function runMainCaptured(
  t: { after: (fn: () => void) => void },
  viaEntry = false,
): number {
  const prevExitCode = process.exitCode
  process.exitCode = undefined
  t.after(() => {
    process.exitCode = prevExitCode
  })
  if (viaEntry) {
    assert.equal(state.runMainCalls.length, 1)
    state.runMainCalls[0]!.fn()
  } else {
    mod.main()
  }
  const code = process.exitCode
  process.exitCode = prevExitCode
  return typeof code === 'number' ? code : 0
}

describe('fetch-allowlist-is-gh-aw-subset', () => {
  it('collectGhAwAllowDomains extracts and unions hosts across allowDomains blobs', () => {
    assert.deepEqual(mod.collectGhAwAllowDomains('name: empty\n'), [])
    assert.deepEqual(
      mod.collectGhAwAllowDomains(
        [
          'printf \'{"allowDomains":["github.com","*.githubusercontent.com"]}\'',
          'printf \'{"allowDomains":[]}\'',
          'printf \'{"allowDomains": ["pypi.org", "a\\\\.example.com"]}\'',
        ].join('\n'),
      ),
      [
        'github.com',
        '*.githubusercontent.com',
        'pypi.org',
        'a\\\\.example.com',
      ],
    )
  })

  it('isCovered matches exact hosts and wildcard suffixes without widening wildcards', () => {
    const ghSet = new Set(['github.com', '*.example.com', '*.wildcard.org'])
    assert.equal(mod.isCovered('github.com', ghSet), true)
    assert.equal(mod.isCovered('*.wildcard.org', ghSet), true)
    assert.equal(mod.isCovered('*.example.com', ghSet), true)
    // Wildcard vowen host never widened by non-matching wildcard or bare suffix
    assert.equal(mod.isCovered('*.github.com', ghSet), false)
    assert.equal(mod.isCovered('*.sub.example.com', ghSet), false)
    // Exact domain and subdomains covered by *.suffix
    assert.equal(mod.isCovered('example.com', ghSet), true)
    assert.equal(mod.isCovered('sub.example.com', ghSet), true)
    assert.equal(mod.isCovered('notexample.com', ghSet), false)
    assert.equal(mod.isCovered('evil.test', ghSet), false)
  })

  it('main handles absent, invalid, and malformed allowlists', t => {
    const entry = state.runMainCalls[0]!
    assert.equal(entry.meta.json, 'result')
    assert.match(entry.meta.describe, /workflow firewall policies/u)
    assert.match(entry.meta.help, /fetch-allowlist-is-gh-aw-subset\.mts/u)

    // 1. Absent allowlist -> exit 0 via entrypoint arrow
    resetTmpRepo()
    state.loggerCalls = []
    assert.equal(runMainCaptured(t, true), 0)
    assert.deepEqual(state.loggerCalls, [
      {
        level: 'log',
        message: `egress allowlist: no ${ALLOWLIST_REL} in this repo (not applicable).`,
      },
    ])

    // 2. Invalid JSON -> exit 1
    writeAllowlist('{not-json')
    state.loggerCalls = []
    assert.equal(runMainCaptured(t), 1)
    assert.equal(state.loggerCalls[0]?.level, 'fail')
    assert.match(state.loggerCalls[0]?.message ?? '', /could not parse/u)

    // 3. Valid JSON without hosts array -> exit 1
    writeAllowlist(JSON.stringify({ mode: 'enforced' }))
    state.loggerCalls = []
    assert.equal(runMainCaptured(t), 1)
    assert.equal(state.loggerCalls[0]?.level, 'fail')
    assert.match(state.loggerCalls[0]?.message ?? '', /malformed/u)
  })

  it('main checks runtime hosts against gh-aw lock files', t => {
    resetTmpRepo()
    writeAllowlist(
      JSON.stringify({
        hosts: [
          { host: 'github.com', scopes: ['runtime'] },
          { host: 'sub.example.com', scopes: ['runtime'] },
          { host: 'pypi.org', scopes: ['fetch'] },
        ],
        mode: 'enforce',
      }),
    )

    // 1. gitSync throws -> listGhAwLocks catches -> vacuous exit 0
    state.gitSync = () => {
      throw new Error('git unavailable')
    }
    state.loggerCalls = []
    assert.equal(runMainCaptured(t), 0)
    assert.match(
      state.loggerCalls[0]?.message ?? '',
      /nothing to contain against/u,
    )

    // 2. gitSync returns non-zero status -> listGhAwLocks returns [] -> vacuous exit 0
    state.gitSync = () => ({ status: 1, stdout: '' })
    state.loggerCalls = []
    assert.equal(runMainCaptured(t), 0)
    assert.match(
      state.loggerCalls[0]?.message ?? '',
      /nothing to contain against/u,
    )

    // 3. Buffer stdout with unreadable lock path + lock without allowDomains -> exit 0
    const emptyLock = writeLockFile('empty.lock.yml', 'name: ci\n')
    const missingLock = path.join(tmpBase, 'locks', 'missing.lock.yml')
    state.gitSync = () => ({
      status: 0,
      stdout: Buffer.from(`  ${missingLock}  \n\n${emptyLock}\n`),
    })
    state.loggerCalls = []
    assert.equal(runMainCaptured(t), 0)
    assert.match(
      state.loggerCalls[0]?.message ?? '',
      /nothing to contain against/u,
    )

    // 4. String stdout with covering lock -> debugNs + exit 0
    const coveringLock = writeLockFile(
      'covering.lock.yml',
      'env:\n  CFG: \'{"allowDomains":["github.com","*.example.com"]}\'\n',
    )
    state.gitSync = () => ({ status: 0, stdout: `${coveringLock}\n` })
    state.debugCalls = []
    state.loggerCalls = []
    assert.equal(runMainCaptured(t), 0)
    assert.equal(state.loggerCalls.length, 0)
    assert.equal(state.debugCalls.length, 1)
    assert.equal(state.debugCalls[0]?.namespaces, 'vowen:check')
    assert.match(String(state.debugCalls[0]?.args[0]), /2 host\(s\) subset-of/u)

    // 5. Lock missing a runtime host -> fail + substep + error + exit 1
    const narrowLock = writeLockFile(
      'narrow.lock.yml',
      'env:\n  CFG: \'{"allowDomains":["github.com"]}\'\n',
    )
    state.gitSync = () => ({ status: 0, stdout: `${narrowLock}\n` })
    state.loggerCalls = []
    assert.equal(runMainCaptured(t), 1)
    assert.equal(state.loggerCalls[0]?.level, 'fail')
    assert.match(state.loggerCalls[0]?.message ?? '', /1 host\(s\)/u)
    assert.deepEqual(
      state.loggerCalls.filter(c => c.level === 'substep'),
      [{ level: 'substep', message: 'sub.example.com' }],
    )
    assert.equal(state.loggerCalls.filter(c => c.level === 'error').length, 1)
  })

  it('CLI responds to --describe', () => {
    const result = spawnSync(process.execPath, [SCRIPT_PATH, '--describe'], {
      encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /workflow firewall policies/u)
  })
})
