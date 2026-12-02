import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface MockState {
  debugCalls: Array<{ args: unknown[]; ns: string }>
  deleteCalls: Array<{
    options: Record<string, unknown> | undefined
    target: string
  }>
  fails: string[]
  logs: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>
  substeps: string[]
}

const MOCK_KEY = Symbol.for(
  'vowen.workspace-importers-have-manifests.test.mocks',
)
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/workspace-importers-have-manifests.mts'),
).href

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-wi-root-'))
const mockState: MockState = {
  debugCalls: [],
  deleteCalls: [],
  fails: [],
  logs: [],
  repoRoot: tmpRoot,
  runMainCalls: [],
  substeps: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:wi-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = globalThis[Symbol.for('vowen.workspace-importers-have-manifests.test.mocks')].repoRoot`,
      }
    }
    if (url === 'mock:wi-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.workspace-importers-have-manifests.test.mocks')]
          export function getScriptLogger() {
            return {
              fail(msg) { state.fails.push(String(msg)) },
              log(msg) { state.logs.push(String(msg)) },
              substep(msg) { state.substeps.push(String(msg)) },
            }
          }
        `,
      }
    }
    if (url === 'mock:wi-strict') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.workspace-importers-have-manifests.test.mocks')]
          export async function strictDelete(target, options) {
            state.deleteCalls.push({ target, options })
          }
        `,
      }
    }
    if (url === 'mock:wi-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.workspace-importers-have-manifests.test.mocks')]
          export function debugNs(ns, ...args) {
            state.debugCalls.push({ ns, args })
          }
        `,
      }
    }
    if (url === 'mock:wi-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:wi-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.workspace-importers-have-manifests.test.mocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:wi-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:wi-logger' }
      }
      if (specifier === '../fs/strict.mts') {
        return { shortCircuit: true, url: 'mock:wi-strict' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:wi-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:wi-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:wi-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  findStrayImporters,
  globPrefix,
  isStrayImporter,
  main,
  poisonsWorkspace,
  workspaceGlobs,
} =
  await import('../../../../.vowen/scripts/check/workspace-importers-have-manifests.mts')

const originalArgv = process.argv
const originalExitCode = process.exitCode

afterEach(() => {
  mockState.debugCalls.length = 0
  mockState.deleteCalls.length = 0
  mockState.fails.length = 0
  mockState.logs.length = 0
  mockState.substeps.length = 0
  rmSync(path.join(tmpRoot, 'pnpm-workspace.yaml'), { force: true })
  rmSync(path.join(tmpRoot, 'apps'), { force: true, recursive: true })
  process.argv = originalArgv
  process.exitCode = originalExitCode
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRoot, { force: true, recursive: true })
})

describe('workspace-importers-have-manifests', () => {
  it('registers CLI entrypoint via runMain when loaded as main module', async () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
    process.argv = ['node', 'workspace-importers-have-manifests.mts']
    await mockState.runMainCalls[0]!.fn()
    assert.equal(mockState.fails.length, 0)
  })

  it('isStrayImporter checks whether parent directory lacks package.json', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-wi-stray-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    const strayParent = path.join(dir, 'stray')
    mkdirSync(path.join(strayParent, 'node_modules'), { recursive: true })
    assert.equal(isStrayImporter(path.join(strayParent, 'node_modules')), true)

    const validParent = path.join(dir, 'valid')
    mkdirSync(path.join(validParent, 'node_modules'), { recursive: true })
    writeFileSync(path.join(validParent, 'package.json'), '{}')
    assert.equal(isStrayImporter(path.join(validParent, 'node_modules')), false)
  })

  it('globPrefix normalizes paths before the first wildcard', () => {
    assert.equal(
      globPrefix('packages/ai/catalog/hooks/vowen/*'),
      'packages/ai/catalog/hooks/vowen',
    )
    assert.equal(globPrefix('packages/core/'), 'packages/core')
  })

  it('workspaceGlobs reads packages list and handles missing files or trailing sections', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-wi-globs-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    assert.deepEqual(workspaceGlobs(dir), [])

    writeFileSync(
      path.join(dir, 'pnpm-workspace.yaml'),
      [
        'catalog:',
        '  vitest: 1.0.0',
        'packages:',
        "  - 'packages/*'",
        '  - "apps/*"',
        '  - tools/cli',
        '',
        'onlyBuiltDependencies:',
        '  - esbuild',
      ].join('\n'),
    )
    assert.deepEqual(workspaceGlobs(dir), ['packages/*', 'apps/*', 'tools/cli'])
  })

  it('poisonsWorkspace returns true only for non-root ancestors of workspace globs', () => {
    const globs = ['packages/*', 'packages/check/git/hooks/vowen/*']
    assert.equal(poisonsWorkspace('', globs), false)
    assert.equal(poisonsWorkspace('.', globs), false)
    assert.equal(poisonsWorkspace('packages/check/git/hooks', globs), true)
    assert.equal(poisonsWorkspace('vendor/other', globs), false)
  })

  it('findStrayImporters finds poisoning strays, skips special dirs and unreadable dirs', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-wi-find-'))
    const lockedDir = path.join(dir, 'locked')
    t.after(() => {
      chmodSync(lockedDir, 0o755)
      rmSync(dir, { force: true, recursive: true })
    })

    writeFileSync(
      path.join(dir, 'pnpm-workspace.yaml'),
      'packages:\n  - "template/base/universal/sub/*"\n  - "packages/*"\n',
    )
    writeFileSync(path.join(dir, 'README.md'), 'file entry\n')
    mkdirSync(path.join(dir, 'node_modules'), { recursive: true })
    mkdirSync(path.join(dir, '.git', 'objects'), { recursive: true })
    mkdirSync(path.join(dir, 'target', 'debug'), { recursive: true })
    mkdirSync(path.join(dir, 'template', 'base', 'node_modules'), {
      recursive: true,
    })
    mkdirSync(path.join(dir, 'template', 'base', 'universal', 'node_modules'), {
      recursive: true,
    })
    mkdirSync(path.join(dir, 'packages', 'valid', 'node_modules'), {
      recursive: true,
    })
    writeFileSync(path.join(dir, 'packages', 'valid', 'package.json'), '{}')
    mkdirSync(path.join(dir, 'inert', 'node_modules'), { recursive: true })
    mkdirSync(lockedDir, { recursive: true })
    chmodSync(lockedDir, 0o000)

    const strays = await findStrayImporters(dir)
    assert.deepEqual(strays, [
      'template/base/node_modules',
      'template/base/universal/node_modules',
    ])
  })

  it('main reports strays without --fix and deletes them with --fix', async () => {
    writeFileSync(
      path.join(tmpRoot, 'pnpm-workspace.yaml'),
      'packages:\n  - "apps/web/*"\n',
    )
    mkdirSync(path.join(tmpRoot, 'apps', 'node_modules'), { recursive: true })

    process.argv = ['node', 'workspace-importers-have-manifests.mts']
    await main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.fails.length, 1)
    assert.deepEqual(mockState.substeps, ['apps/node_modules'])
    assert.equal(mockState.logs.length, 1)

    process.argv = ['node', 'workspace-importers-have-manifests.mts', '--fix']
    await main()
    assert.deepEqual(mockState.deleteCalls, [
      {
        options: { where: 'check/workspace-importers-have-manifests.mts' },
        target: path.join(tmpRoot, 'apps/node_modules'),
      },
    ])
    assert.equal(mockState.debugCalls.length, 1)
    assert.equal(mockState.debugCalls[0]?.ns, 'vowen:check')
  })
})
