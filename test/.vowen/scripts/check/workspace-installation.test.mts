import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface MockState {
  assertCalls: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
  scriptArgs: string[]
}

const MOCK_KEY = Symbol.for('vowen.workspace-installation.test.mocks')
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/workspace-installation.mts'),
).href

const mockState: MockState = {
  assertCalls: [],
  repoRoot: '/virtual/workspace-root',
  runMainCalls: [],
  scriptArgs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:wins-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = globalThis[Symbol.for('vowen.workspace-installation.test.mocks')].repoRoot`,
      }
    }
    if (url === 'mock:wins-args') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.workspace-installation.test.mocks')]
          export function getScriptArgs() { return state.scriptArgs }
        `,
      }
    }
    if (url === 'mock:wins-lib') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.workspace-installation.test.mocks')]
          export function assertWorkspaceDependenciesInstalled(root) {
            state.assertCalls.push(root)
          }
        `,
      }
    }
    if (url === 'mock:wins-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:wins-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.workspace-installation.test.mocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:wins-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:wins-args' }
      }
      if (specifier === '../lib/workspace-installation.mts') {
        return { shortCircuit: true, url: 'mock:wins-lib' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:wins-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:wins-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { main } =
  await import('../../../../.vowen/scripts/check/workspace-installation.mts')

afterEach(() => {
  mockState.assertCalls.length = 0
  mockState.scriptArgs = []
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

describe('workspace-installation', () => {
  it('registers CLI entrypoint via runMain when loaded as main module', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
    mockState.runMainCalls[0]!.fn()
    assert.deepEqual(mockState.assertCalls, ['/virtual/workspace-root'])
  })

  it('main uses REPO_ROOT by default and resolves --root when provided', () => {
    mockState.scriptArgs = []
    main()
    assert.deepEqual(mockState.assertCalls, ['/virtual/workspace-root'])

    mockState.assertCalls.length = 0
    mockState.scriptArgs = ['--root', 'custom/checkout', '--quiet']
    main()
    assert.deepEqual(mockState.assertCalls, [path.resolve('custom/checkout')])
  })
})
