import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

interface ArtifactCliMockState {
  createCalls: Array<{ repoRoot: string; targetDir: string }>
  createResult: boolean
  restoreCalls: Array<{ repoRoot: string; targetDir: string }>
  restoreResult: boolean
  runMainCalls: Array<{
    fn: () => unknown
    meta: { describe: string; help: string; json: string }
  }>
  scriptArgs: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.coverArtifactCliMocks')
const mockState: ArtifactCliMockState = {
  createCalls: [],
  createResult: true,
  restoreCalls: [],
  restoreResult: true,
  runMainCalls: [],
  scriptArgs: ['create', 'out-dir'],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const REPO_ROOT_FIXTURE = '/tmp/vowen-artifact-cli-root'

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:artifact-cli-build-artifact') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverArtifactCliMocks')]
          export function createCoverageBuildArtifact(repoRoot, targetDir) {
            state.createCalls.push({ repoRoot, targetDir })
            return state.createResult
          }
          export function restoreCoverageBuildArtifact(repoRoot, targetDir) {
            state.restoreCalls.push({ repoRoot, targetDir })
            return state.restoreResult
          }
        `,
      }
    }
    if (url === 'mock:artifact-cli-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:artifact-cli-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverArtifactCliMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:artifact-cli-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverArtifactCliMocks')]
          export function getScriptArgs() {
            return state.scriptArgs
          }
        `,
      }
    }
    if (url === 'mock:artifact-cli-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = ${JSON.stringify(REPO_ROOT_FIXTURE)}`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/cover/artifact/cli.mts')) {
      if (specifier === '../build-artifact.mts') {
        return { shortCircuit: true, url: 'mock:artifact-cli-build-artifact' }
      }
      if (specifier === '../../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:artifact-cli-is-main' }
      }
      if (specifier === '../../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:artifact-cli-run-main' }
      }
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:artifact-cli-script-output' }
      }
      if (specifier === '../../paths.mts') {
        return { shortCircuit: true, url: 'mock:artifact-cli-paths' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { main } =
  await import('../../../../../.vowen/scripts/cover/artifact/cli.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.createCalls.length = 0
  mockState.createResult = true
  mockState.restoreCalls.length = 0
  mockState.restoreResult = true
  mockState.scriptArgs = ['create', 'out-dir']
}

test('isMainModule registers entrypoint with runMain and invokes main(getScriptArgs())', t => {
  resetMocks()
  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.help, /<create\|restore> <directory>/)

  const stdoutChunks: string[] = []
  t.mock.method(process.stdout, 'write', (chunk: unknown) => {
    stdoutChunks.push(String(chunk))
    return true
  })

  mockState.scriptArgs = ['create', 'artifact-dir']
  const result = entry.fn()
  assert.deepEqual(result, {
    data: { mode: 'create', enabled: true },
    exitCode: 0,
  })
  assert.deepEqual(mockState.createCalls, [
    {
      repoRoot: REPO_ROOT_FIXTURE,
      targetDir: path.resolve('artifact-dir'),
    },
  ])
  assert.deepEqual(stdoutChunks, [])
})

test('main throws usage error for invalid mode or missing directory', () => {
  resetMocks()
  const usageError = {
    message:
      'Usage: .vowen/scripts/cover/artifact/cli.mts <create|restore> <directory>.',
  }
  assert.throws(() => main([]), usageError)
  assert.throws(() => main(['unknown', '/tmp/dir']), usageError)
  assert.throws(() => main(['create']), usageError)
  assert.throws(() => main(['restore', '']), usageError)
})

test('main handles create and restore modes when artifact sharing is enabled or disabled', t => {
  resetMocks()
  const stdoutChunks: string[] = []
  t.mock.method(process.stdout, 'write', (chunk: unknown) => {
    stdoutChunks.push(String(chunk))
    return true
  })

  mockState.createResult = true
  const created = main(['create', 'dist/cache'])
  assert.deepEqual(created, {
    data: { mode: 'create', enabled: true },
    exitCode: 0,
  })
  assert.deepEqual(mockState.createCalls, [
    {
      repoRoot: REPO_ROOT_FIXTURE,
      targetDir: path.resolve('dist/cache'),
    },
  ])
  assert.deepEqual(stdoutChunks, [])

  mockState.restoreResult = false
  const restored = main(['restore', 'dist/cache'])
  assert.deepEqual(restored, {
    data: { mode: 'restore', enabled: false },
    exitCode: 0,
  })
  assert.deepEqual(mockState.restoreCalls, [
    {
      repoRoot: REPO_ROOT_FIXTURE,
      targetDir: path.resolve('dist/cache'),
    },
  ])
  assert.deepEqual(stdoutChunks, [
    'Coverage build artifact sharing is disabled.\n',
  ])
})
