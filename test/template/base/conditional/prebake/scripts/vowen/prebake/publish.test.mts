import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface CaptureCall {
  args: readonly string[]
  command: string
  cwd: string
}

interface DispatchCall {
  options: { cwd: string; dryRun: boolean }
  payload: { inputs: { only: string }; ref: string; workflow: string }
}

interface PublishMockState {
  captureCalls: CaptureCall[]
  captureHandler: (
    command: string,
    args: readonly string[],
    cwd: string,
  ) => Promise<{ code: number; output: string }>
  dispatchCalls: DispatchCall[]
  dispatchResult: number
  isMainModule: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => Promise<number>; meta: unknown }>
  scriptArgs: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.prebakePublish')

const mockState: PublishMockState = {
  captureCalls: [],
  captureHandler: async () => ({ code: 1, output: '' }),
  dispatchCalls: [],
  dispatchResult: 0,
  isMainModule: true,
  repoRoot: '/tmp/mock-vowen-repo',
  runMainCalls: [],
  scriptArgs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const TARGET_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../../../../template/base/conditional/prebake/scripts/vowen/prebake/publish.mts',
      import.meta.url,
    ),
  ),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(TARGET_URL)) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:prebake-script-output' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:prebake-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:prebake-run-main' }
      }
      if (specifier === '../registry/remote-dispatch.mts') {
        return { shortCircuit: true, url: 'mock:prebake-dispatch' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:prebake-paths' }
      }
      if (specifier === '../registry/shared.mts') {
        return { shortCircuit: true, url: 'mock:prebake-shared' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:prebake-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.prebakePublish')]
          export function getScriptArgs() { return state.scriptArgs }
        `,
      }
    }
    if (url === 'mock:prebake-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.prebakePublish')]
          export function isMainModule() { return state.isMainModule }
        `,
      }
    }
    if (url === 'mock:prebake-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.prebakePublish')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    if (url === 'mock:prebake-dispatch') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.prebakePublish')]
          export async function runWorkflowDispatch(payload, options) {
            state.dispatchCalls.push({ payload, options })
            return state.dispatchResult
          }
        `,
      }
    }
    if (url === 'mock:prebake-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.prebakePublish')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:prebake-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.prebakePublish')]
          export function runCapture(command, args, cwd) {
            state.captureCalls.push({ command, args, cwd })
            return state.captureHandler(command, args, cwd)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { main } =
  await import('../../../../../../../../template/base/conditional/prebake/scripts/vowen/prebake/publish.mts')

function resetState(): void {
  mockState.captureCalls.length = 0
  mockState.dispatchCalls.length = 0
  mockState.dispatchResult = 0
  mockState.scriptArgs = []
  mockState.captureHandler = async () => ({ code: 1, output: '' })
}

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

test('top-level entrypoint registers main with runMain when isMainModule is true', () => {
  assert.equal(mockState.runMainCalls.length, 1)
  assert.equal(mockState.runMainCalls[0]?.fn, main)
  assert.deepEqual(mockState.runMainCalls[0]?.meta, {
    describe: "dispatches this repository's default-branch prebake publisher",
    help: 'Usage: pnpm run prebake:publish [--only NAME[,NAME...]] [--dry-run] [--json]',
    json: 'native',
  })
})

test('main uses symbolic-ref branch and dispatches workflow with trimmed --only and --dry-run', async () => {
  resetState()
  mockState.scriptArgs = ['--only', ' base-img,node.22 ', '--dry-run']
  mockState.dispatchResult = 7
  mockState.captureHandler = async () => ({
    code: 0,
    output: 'origin/release-default\n',
  })

  const exitCode = await main()

  assert.equal(exitCode, 7)
  assert.deepEqual(mockState.captureCalls, [
    {
      args: ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'],
      command: 'git',
      cwd: '/tmp/mock-vowen-repo',
    },
  ])
  assert.deepEqual(mockState.dispatchCalls, [
    {
      options: { cwd: '/tmp/mock-vowen-repo', dryRun: true },
      payload: {
        inputs: { only: 'base-img,node.22' },
        ref: 'release-default',
        workflow: 'publish-prebake.yml',
      },
    },
  ])
})

test('main falls back to origin/main when symbolic-ref output is empty', async () => {
  resetState()
  mockState.scriptArgs = ['--only', '   ']
  mockState.captureHandler = async (_cmd, args) => {
    if (args[0] === 'symbolic-ref') {
      return { code: 0, output: '   \n' }
    }
    if (args[3] === 'refs/remotes/origin/main') {
      return { code: 0, output: 'abc123\n' }
    }
    return { code: 1, output: '' }
  }

  const exitCode = await main()

  assert.equal(exitCode, 0)
  assert.equal(mockState.captureCalls.length, 2)
  assert.deepEqual(mockState.dispatchCalls, [
    {
      options: { cwd: '/tmp/mock-vowen-repo', dryRun: false },
      payload: {
        inputs: { only: '' },
        ref: 'main',
        workflow: 'publish-prebake.yml',
      },
    },
  ])
})

test('main falls back to origin/master when symbolic-ref and origin/main fail', async () => {
  resetState()
  mockState.captureHandler = async (_cmd, args) => {
    if (args[3] === 'refs/remotes/origin/master') {
      return { code: 0, output: 'def456\n' }
    }
    return { code: 1, output: '' }
  }

  const exitCode = await main()

  assert.equal(exitCode, 0)
  assert.equal(mockState.captureCalls.length, 3)
  assert.equal(mockState.dispatchCalls[0]?.payload.ref, 'master')
})

test('main throws when no default branch ref exists', async () => {
  resetState()
  await assert.rejects(
    () => main(),
    /Default branch is unavailable\. Where: origin remote\./,
  )
  assert.equal(mockState.captureCalls.length, 3)
  assert.equal(mockState.dispatchCalls.length, 0)
})

test('main rejects invalid --only image list', async () => {
  resetState()
  mockState.scriptArgs = ['--only', 'bad,,img']

  await assert.rejects(
    () => main(),
    /Invalid prebake selection\. Where: --only\./,
  )
  assert.equal(mockState.captureCalls.length, 0)
})
