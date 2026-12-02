import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface TypeGateMockState {
  errors: string[]
  fails: string[]
  logs: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => number
    meta: { describe: string; help: string; json: string }
  }>
}

const MOCK_KEY = Symbol.for('vowen.type-gate-sees-build-types.test.mocks')
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/type-gate-sees-build-types.mts'),
).href

const tmpMainRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-type-gate-'))
const mockState: TypeGateMockState = {
  errors: [],
  fails: [],
  logs: [],
  repoRoot: tmpMainRepo,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:type-gate-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = globalThis[Symbol.for('vowen.type-gate-sees-build-types.test.mocks')].repoRoot`,
      }
    }
    if (url === 'mock:type-gate-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.type-gate-sees-build-types.test.mocks')]
          export function getScriptLogger() {
            return {
              error: msg => state.errors.push(msg),
              fail: msg => state.fails.push(msg),
              log: msg => state.logs.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:type-gate-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:type-gate-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.type-gate-sees-build-types.test.mocks')]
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
        return { shortCircuit: true, url: 'mock:type-gate-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:type-gate-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:type-gate-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:type-gate-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { effectiveGateTypes, main, missingFromGate, readTsconfig } =
  await import('../../../../.vowen/scripts/check/type-gate-sees-build-types.mts')

const originalArgv = [...process.argv]

function resetRepoFiles(): void {
  rmSync(path.join(tmpMainRepo, 'tsconfig.json'), { force: true })
  rmSync(path.join(tmpMainRepo, '.config'), { force: true, recursive: true })
}

afterEach(() => {
  mockState.errors.length = 0
  mockState.fails.length = 0
  mockState.logs.length = 0
  process.argv = [...originalArgv]
  resetRepoFiles()
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpMainRepo, { force: true, recursive: true })
})

describe('type-gate-sees-build-types', () => {
  it('registers the entrypoint with runMain when loaded as main module', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
  })

  it('readTsconfig parses JSON with line comments and returns undefined for missing or invalid files', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-tsconfig-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    assert.equal(readTsconfig(path.join(dir, 'absent.json')), undefined)

    const validPath = path.join(dir, 'valid.json')
    writeFileSync(
      validPath,
      '// header comment\n{\n  // option comment\n  "compilerOptions": { "types": ["node"] }\n}\n',
      'utf8',
    )
    assert.deepEqual(readTsconfig(validPath), {
      compilerOptions: { types: ['node'] },
    })

    const brokenPath = path.join(dir, 'broken.json')
    writeFileSync(brokenPath, '{ invalid json', 'utf8')
    assert.equal(readTsconfig(brokenPath), undefined)
  })

  it('effectiveGateTypes prefers repoGate types and filters non-string entries', () => {
    assert.equal(effectiveGateTypes(null, undefined), undefined)
    assert.equal(effectiveGateTypes('not-an-object', {}), undefined)
    assert.equal(
      effectiveGateTypes(
        { compilerOptions: null },
        { compilerOptions: { types: 'not-array' } },
      ),
      undefined,
    )
    assert.deepEqual(
      effectiveGateTypes(
        { compilerOptions: {} },
        { compilerOptions: { types: ['node', 42, 'vitest'] } },
      ),
      ['node', 'vitest'],
    )
    assert.deepEqual(
      effectiveGateTypes(
        { compilerOptions: { types: ['chrome'] } },
        { compilerOptions: { types: ['node'] } },
      ),
      ['chrome'],
    )
  })

  it('missingFromGate computes build types absent from the gate', () => {
    assert.deepEqual(
      missingFromGate({ buildTypes: undefined, gateTypes: ['node'] }),
      [],
    )
    assert.deepEqual(
      missingFromGate({ buildTypes: [], gateTypes: ['node'] }),
      [],
    )
    assert.deepEqual(
      missingFromGate({ buildTypes: ['chrome'], gateTypes: undefined }),
      ['chrome'],
    )
    assert.deepEqual(
      missingFromGate({
        buildTypes: ['node', 'chrome'],
        gateTypes: ['node', 'vitest'],
      }),
      ['chrome'],
    )
  })

  it('main passes when the build declares no types or the gate sees all of them', () => {
    process.argv = ['node', 'script.mts']
    assert.equal(mockState.runMainCalls[0]!.fn(), 0)
    assert.match(mockState.logs[0]!, /declares no `types`/)

    mockState.logs.length = 0
    writeFileSync(
      path.join(tmpMainRepo, 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { types: ['node', 'chrome'] } }),
      'utf8',
    )
    mkdirSync(path.join(tmpMainRepo, '.config', 'repo'), { recursive: true })
    writeFileSync(
      path.join(tmpMainRepo, '.config', 'repo', 'tsconfig.check.json'),
      JSON.stringify({ compilerOptions: { types: ['node', 'chrome'] } }),
      'utf8',
    )

    assert.equal(main(), 0)
    assert.match(mockState.logs[0]!, /sees all 2 build type\(s\)/)
  })

  it('main fails with diagnostics when types are missing and --fix is omitted', () => {
    writeFileSync(
      path.join(tmpMainRepo, 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { types: ['chrome', 'node'] } }),
      'utf8',
    )
    process.argv = ['node', 'script.mts']

    // Both gate files absent (gateTypes is undefined).
    assert.equal(main(), 1)
    assert.equal(mockState.errors.length, 1)
    assert.equal(mockState.fails.length, 4)
    assert.match(mockState.fails[0]!, /chrome, node/)
    assert.match(mockState.fails[2]!, /gate types \[\]/)

    // Base gate exists with partial types.
    mockState.errors.length = 0
    mockState.fails.length = 0
    mkdirSync(path.join(tmpMainRepo, '.config', 'vowen'), { recursive: true })
    writeFileSync(
      path.join(tmpMainRepo, '.config', 'vowen', 'tsconfig.check.base.json'),
      JSON.stringify({ compilerOptions: { types: ['node'] } }),
      'utf8',
    )
    assert.equal(main(), 1)
    assert.match(mockState.fails[0]!, /1 type\(s\).*: chrome/)
    assert.match(mockState.fails[2]!, /gate types \["node"\]/)
  })

  it('main --fix creates or updates .config/repo/tsconfig.check.json with merged sorted types', () => {
    const repoGatePath = path.join(
      tmpMainRepo,
      '.config',
      'repo',
      'tsconfig.check.json',
    )
    mkdirSync(path.join(tmpMainRepo, '.config', 'repo'), { recursive: true })
    writeFileSync(
      path.join(tmpMainRepo, 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { types: ['vscode', 'node'] } }),
      'utf8',
    )
    process.argv = ['node', 'script.mts', '--fix']

    // When repo gate does not exist and base gate does not exist.
    assert.equal(main(), 0)
    assert.deepEqual(JSON.parse(readFileSync(repoGatePath, 'utf8')), {
      compilerOptions: { types: ['node', 'vscode'] },
    })
    assert.match(mockState.logs[0]!, /added vscode, node/)

    // When repo gate exists with existing compilerOptions and base gate provides extra types.
    mockState.logs.length = 0
    mkdirSync(path.join(tmpMainRepo, '.config', 'vowen'), { recursive: true })
    writeFileSync(
      path.join(tmpMainRepo, '.config', 'vowen', 'tsconfig.check.base.json'),
      JSON.stringify({ compilerOptions: { types: ['vitest'] } }),
      'utf8',
    )
    writeFileSync(
      repoGatePath,
      JSON.stringify({
        compilerOptions: { strict: true },
        extends: '../vowen/tsconfig.check.base.json',
      }),
      'utf8',
    )
    assert.equal(main(), 0)
    assert.deepEqual(JSON.parse(readFileSync(repoGatePath, 'utf8')), {
      compilerOptions: {
        strict: true,
        types: ['node', 'vitest', 'vscode'],
      },
      extends: '../vowen/tsconfig.check.base.json',
    })
  })
})
