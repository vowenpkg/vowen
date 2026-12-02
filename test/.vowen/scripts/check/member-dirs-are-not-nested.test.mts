import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MockState {
  debugs: Array<{ message: string; ns: string }>
  fails: string[]
  ownsRelocatedTests: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => void; meta: ScriptMeta }>
  setPaths: (owns: boolean, root: string) => void
}

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-nested-dirs-suite-'))

const MOCK_KEY = Symbol.for('vowen.test.memberDirsAreNotNested')
const mockState: MockState = {
  debugs: [],
  fails: [],
  ownsRelocatedTests: true,
  repoRoot: tmpRoot,
  runMainCalls: [],
  setPaths: () => {},
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const TARGET_URL = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../.vowen/scripts/check/member-dirs-are-not-nested.mts',
  ),
).href
const TARGET_PATH = fileURLToPath(TARGET_URL)

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:member-dirs-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:member-dirs-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:member-dirs-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:member-dirs-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:member-dirs-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:member-dirs-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.memberDirsAreNotNested')]
          export let OWNS_RELOCATED_TESTS = state.ownsRelocatedTests
          export let REPO_ROOT = state.repoRoot
          state.setPaths = (owns, root) => {
            state.ownsRelocatedTests = owns
            state.repoRoot = root
            OWNS_RELOCATED_TESTS = owns
            REPO_ROOT = root
          }
        `,
      }
    }
    if (url === 'mock:member-dirs-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.memberDirsAreNotNested')]
          export function getScriptLogger() {
            return {
              info: () => {},
              log: () => {},
              warn: message => state.fails.push(String(message)),
              error: message => state.fails.push(String(message)),
              fail: message => state.fails.push(String(message)),
            }
          }
        `,
      }
    }
    if (url === 'mock:member-dirs-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.memberDirsAreNotNested')]
          export function debugNs(ns, message) {
            state.debugs.push({ ns, message })
          }
        `,
      }
    }
    if (url === 'mock:member-dirs-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:member-dirs-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.memberDirsAreNotNested')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { findNestedMemberDirs, main } =
  await import('../../../../.vowen/scripts/check/member-dirs-are-not-nested.mts')

after(() => {
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRoot, { recursive: true, force: true })
})

beforeEach(() => {
  mockState.debugs = []
  mockState.fails = []
  mockState.setPaths(true, tmpRoot)
})

function writeRoster(root: string, content: string): void {
  const roster = path.join(
    root,
    '.claude',
    'skills',
    'vowen',
    '_shared',
    'vowen-repos.json',
  )
  mkdirSync(path.dirname(roster), { recursive: true })
  writeFileSync(roster, content, 'utf8')
}

describe('member-dirs-are-not-nested', () => {
  it('findNestedMemberDirs detects member directories only in vowen checkouts and ignores regular files', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-nested-find-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    mkdirSync(path.join(dir, 'zeta-member'))
    mkdirSync(path.join(dir, 'alpha-member'))
    writeFileSync(path.join(dir, 'file-member'), 'not a dir\n', 'utf8')

    assert.deepEqual(
      findNestedMemberDirs(dir, ['zeta-member', 'alpha-member'], {
        isVowen: false,
      }),
      [],
    )
    assert.deepEqual(
      findNestedMemberDirs(dir, [
        'zeta-member',
        'file-member',
        'missing-member',
        'alpha-member',
      ]),
      ['alpha-member', 'zeta-member'],
    )
  })

  it('main() handles member checkouts, missing rosters, invalid rosters, clean trees, and stray nested dirs', t => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')

    const prevExitCode = process.exitCode
    t.after(() => {
      process.exitCode = prevExitCode
    })

    // 1. Member checkout -> vacuous pass
    mockState.setPaths(false, tmpRoot)
    process.exitCode = undefined
    main()
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(mockState.fails, [])
    assert.deepEqual(mockState.debugs, [])

    // 2. Vowen checkout, missing roster -> early return
    const missingDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-nested-none-'))
    t.after(() => rmSync(missingDir, { recursive: true, force: true }))
    mockState.setPaths(true, missingDir)
    main()
    assert.deepEqual(mockState.fails, [])
    assert.deepEqual(mockState.debugs, [])

    // 3. Invalid JSON roster -> fail + exitCode 1
    const badJsonDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-nested-bad-'))
    t.after(() => rmSync(badJsonDir, { recursive: true, force: true }))
    writeRoster(badJsonDir, '{ broken')
    mockState.setPaths(true, badJsonDir)
    process.exitCode = undefined
    main()
    assert.equal(process.exitCode, 1)
    assert.match(
      mockState.fails[0] ?? '',
      /member-dirs-are-not-nested: could not read vowen-repos\.json/,
    )

    // 4. Clean vowen tree -> debug log, no fails
    mockState.fails = []
    const cleanDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-nested-clean-'))
    t.after(() => rmSync(cleanDir, { recursive: true, force: true }))
    writeRoster(cleanDir, JSON.stringify({ repos: [{ name: 'sibling-repo' }] }))
    mockState.setPaths(true, cleanDir)
    process.exitCode = 0
    mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 0)
    assert.deepEqual(mockState.debugs, [
      {
        ns: 'vowen:check',
        message:
          'member-dirs-are-not-nested: no vowen member is nested in the vowen.',
      },
    ])

    // 5. Stray nested member dirs -> fail + exitCode 1
    mockState.debugs = []
    const dirtyDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-nested-dirty-'))
    t.after(() => rmSync(dirtyDir, { recursive: true, force: true }))
    writeRoster(
      dirtyDir,
      JSON.stringify({ repos: [{ name: 'meander' }, { name: 'clean' }] }),
    )
    mkdirSync(path.join(dirtyDir, 'meander'))
    mockState.setPaths(true, dirtyDir)
    process.exitCode = undefined
    main()
    assert.equal(process.exitCode, 1)
    assert.match(
      mockState.fails[0] ?? '',
      /1 stray member scaffold\(s\) nested in the vowen/,
    )
    assert.match(mockState.fails[1] ?? '', /meander\//)
    assert.match(mockState.fails[2] ?? '', /git rm -r <name>\//)
  })

  it('answers --help as a CLI entrypoint', () => {
    const res = spawnSync(process.execPath, [TARGET_PATH, '--help'], {
      encoding: 'utf8',
    })
    assert.equal(res.status, 0, res.stderr)
    assert.match(res.stdout, /member-dirs-are-not-nested\.mts/)
  })
})
