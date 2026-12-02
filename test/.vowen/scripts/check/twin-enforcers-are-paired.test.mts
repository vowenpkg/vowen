import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface TwinMocksState {
  debugCalls: Array<{ ns: string; msg: string }>
  errors: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
}

const MOCK_KEY = Symbol.for('vowen.twin-enforcers-are-paired.test.mocks')
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/twin-enforcers-are-paired.mts'),
).href
const SHARED_UTILS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/_shared/utils.mts'),
).href

const tmpMainRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-twin-enforcers-'))
const mockState: TwinMocksState = {
  debugCalls: [],
  errors: [],
  repoRoot: tmpMainRepo,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:twin-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = globalThis[Symbol.for('vowen.twin-enforcers-are-paired.test.mocks')].repoRoot`,
      }
    }
    if (url === 'mock:twin-utils') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export * from ${JSON.stringify(SHARED_UTILS_URL)}
          const state = globalThis[Symbol.for('vowen.twin-enforcers-are-paired.test.mocks')]
          export function getDefaultLogger() {
            return {
              error: msg => state.errors.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:twin-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.twin-enforcers-are-paired.test.mocks')]
          export function debugNs(ns, msg) {
            state.debugCalls.push({ ns, msg })
          }
        `,
      }
    }
    if (url === 'mock:twin-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:twin-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.twin-enforcers-are-paired.test.mocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:twin-paths' }
      }
      if (specifier === './_shared/utils.mts') {
        return { shortCircuit: true, url: 'mock:twin-utils' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:twin-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:twin-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:twin-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  CHECK_DIR,
  COMMIT_SUFFIX,
  EDIT_SUFFIX,
  HOOK_DIR,
  RULE_DIR,
  commitBases,
  editBases,
  findUnpaired,
  listChecks,
  listDirs,
} =
  await import('../../../../.vowen/scripts/check/twin-enforcers-are-paired.mts')

const originalArgv = [...process.argv]
const originalExitCode = process.exitCode

afterEach(() => {
  mockState.debugCalls.length = 0
  mockState.errors.length = 0
  process.argv = [...originalArgv]
  process.exitCode = originalExitCode
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpMainRepo, { recursive: true, force: true })
})

describe('twin-enforcers-are-paired', () => {
  it('registers the entrypoint with runMain when loaded as main module', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'native')
  })

  it('listDirs returns subdirectory names or empty on missing or non-directory targets', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-twin-dirs-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    assert.deepEqual(listDirs(dir, 'missing'), [])

    mkdirSync(path.join(dir, 'sub', 'alpha-at-edit'), { recursive: true })
    mkdirSync(path.join(dir, 'sub', 'beta'), { recursive: true })
    writeFileSync(path.join(dir, 'sub', 'file.txt'), 'ignored', 'utf8')
    assert.deepEqual(listDirs(dir, 'sub').toSorted(), ['alpha-at-edit', 'beta'])

    writeFileSync(path.join(dir, 'not-a-dir'), 'file', 'utf8')
    assert.deepEqual(listDirs(dir, 'not-a-dir'), [])
  })

  it('listChecks returns .mts basenames or empty on missing or non-directory targets', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-twin-checks-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    assert.deepEqual(listChecks(dir, 'missing'), [])

    mkdirSync(path.join(dir, 'checks'), { recursive: true })
    writeFileSync(path.join(dir, 'checks', 'one-at-commit.mts'), '', 'utf8')
    writeFileSync(path.join(dir, 'checks', 'readme.md'), '', 'utf8')
    assert.deepEqual(listChecks(dir, 'checks'), ['one-at-commit'])

    writeFileSync(path.join(dir, 'not-a-dir'), 'file', 'utf8')
    assert.deepEqual(listChecks(dir, 'not-a-dir'), [])
  })

  it('editBases and commitBases extract policy base names', () => {
    assert.deepEqual(
      editBases([`a${EDIT_SUFFIX}`, 'plain', `b${COMMIT_SUFFIX}`]),
      ['a'],
    )
    assert.deepEqual(
      commitBases([`a${COMMIT_SUFFIX}`, 'plain', `b${EDIT_SUFFIX}`]),
      ['a'],
    )
  })

  it('findUnpaired returns sorted findings for unpaired sides', () => {
    assert.deepEqual(findUnpaired(['alpha', 'beta'], ['beta', 'alpha']), [])
    assert.deepEqual(findUnpaired(['zeta', 'shared'], ['alpha', 'shared']), [
      {
        base: 'alpha',
        have: 'alpha-at-commit',
        want: 'alpha-at-edit',
      },
      {
        base: 'zeta',
        have: 'zeta-at-edit',
        want: 'zeta-at-commit',
      },
    ])
  })

  it('main handles paired and unpaired enforcers in text and --json modes', t => {
    const entry = mockState.runMainCalls[0]!.fn
    const writes: string[] = []
    t.mock.method(
      process.stdout,
      'write',
      (chunk: string | Uint8Array): boolean => {
        writes.push(String(chunk))
        return true
      },
    )

    mkdirSync(path.join(tmpMainRepo, HOOK_DIR, 'hook-one-at-edit'), {
      recursive: true,
    })
    mkdirSync(path.join(tmpMainRepo, RULE_DIR, 'rule-one-at-edit'), {
      recursive: true,
    })
    mkdirSync(path.join(tmpMainRepo, CHECK_DIR), { recursive: true })
    writeFileSync(
      path.join(tmpMainRepo, CHECK_DIR, 'hook-one-at-commit.mts'),
      '',
      'utf8',
    )
    writeFileSync(
      path.join(tmpMainRepo, CHECK_DIR, 'rule-one-at-commit.mts'),
      '',
      'utf8',
    )

    process.argv = ['node', 'script.mts']
    process.exitCode = undefined
    entry()
    assert.equal(process.exitCode, 0)
    assert.equal(mockState.debugCalls.length, 1)
    assert.equal(mockState.debugCalls[0]?.ns, 'vowen:check')
    assert.match(mockState.debugCalls[0]!.msg, /\(2 paired\)/)

    process.argv = ['node', 'script.mts', '--json']
    process.exitCode = undefined
    entry()
    assert.equal(process.exitCode, 0)
    assert.deepEqual(JSON.parse(writes[0]!), { findings: [] })

    // Add unpaired -at-edit rule and -at-commit check.
    mkdirSync(path.join(tmpMainRepo, RULE_DIR, 'lonely-rule-at-edit'), {
      recursive: true,
    })
    writeFileSync(
      path.join(tmpMainRepo, CHECK_DIR, 'lonely-check-at-commit.mts'),
      '',
      'utf8',
    )

    writes.length = 0
    mockState.errors.length = 0
    process.argv = ['node', 'script.mts']
    process.exitCode = undefined
    entry()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.errors.length, 3)
    assert.match(
      mockState.errors[0]!,
      /lonely-check-at-commit has no lonely-check-at-edit/,
    )
    assert.match(
      mockState.errors[1]!,
      /lonely-rule-at-edit has no lonely-rule-at-commit/,
    )
    assert.match(mockState.errors[2]!, /Wanted: one base per policy/)

    process.argv = ['node', 'script.mts', '--json']
    process.exitCode = undefined
    entry()
    assert.equal(process.exitCode, 1)
    assert.deepEqual(JSON.parse(writes[0]!), {
      findings: [
        {
          base: 'lonely-check',
          have: 'lonely-check-at-commit',
          want: 'lonely-check-at-edit',
        },
        {
          base: 'lonely-rule',
          have: 'lonely-rule-at-edit',
          want: 'lonely-rule-at-commit',
        },
      ],
    })
  })
})
