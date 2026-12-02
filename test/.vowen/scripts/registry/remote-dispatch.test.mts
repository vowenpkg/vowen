import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

interface LogEntry {
  level: 'error' | 'fail' | 'log' | 'success'
  message: string
}

interface RunInheritCall {
  args: string[]
  cmd: string
  cwd: string
}

interface MockState {
  logs: LogEntry[]
  rootPath: string
  runInheritCalls: RunInheritCall[]
  runInheritHandler: (
    cmd: string,
    args: string[],
    cwd: string,
  ) => Promise<number>
}

const MOCK_KEY = Symbol.for('vowen.test.remoteDispatchMocks')

const mockState: MockState = {
  logs: [],
  rootPath: '/mock/repo-root',
  runInheritCalls: [],
  runInheritHandler: async () => 0,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:remote-dispatch-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.remoteDispatchMocks')]
          export const rootPath = state.rootPath
          export const logger = {
            error(message) {
              state.logs.push({ level: 'error', message })
            },
            fail(message) {
              state.logs.push({ level: 'fail', message })
            },
            log(message) {
              state.logs.push({ level: 'log', message })
            },
            success(message) {
              state.logs.push({ level: 'success', message })
            },
          }
          export async function runInherit(cmd, args, cwd) {
            state.runInheritCalls.push({ args, cmd, cwd })
            return await state.runInheritHandler(cmd, args, cwd)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/registry/remote-dispatch.mts',
      ) &&
      specifier === './shared.mts'
    ) {
      return {
        shortCircuit: true,
        url: 'mock:remote-dispatch-shared',
      }
    }
    return nextResolve(specifier, context)
  },
})

const { buildWorkflowRunArgs, formatDispatchPlan, runWorkflowDispatch } =
  await import('../../../../.vowen/scripts/registry/remote-dispatch.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

function resetMockState(): void {
  mockState.logs = []
  mockState.runInheritCalls = []
  mockState.runInheritHandler = async () => 0
}

test('buildWorkflowRunArgs and formatDispatchPlan format minimal and full specs', () => {
  const minimal = {
    inputs: {},
    workflow: 'publish.yml',
  }
  assert.deepEqual(buildWorkflowRunArgs(minimal), [
    'workflow',
    'run',
    'publish.yml',
  ])
  assert.equal(formatDispatchPlan(minimal), 'gh workflow run publish.yml')

  const full = {
    inputs: { dry_run: 'false', version: '1.2.3' },
    ref: 'main',
    repo: 'acme/vowen',
    workflow: 'release.yml',
  }
  assert.deepEqual(buildWorkflowRunArgs(full), [
    'workflow',
    'run',
    'release.yml',
    '--repo',
    'acme/vowen',
    '--ref',
    'main',
    '-f',
    'dry_run=false',
    '-f',
    'version=1.2.3',
  ])
  assert.equal(
    formatDispatchPlan(full),
    'gh workflow run release.yml --repo acme/vowen --ref main -f dry_run=false -f version=1.2.3',
  )
})

test('runWorkflowDispatch handles dryRun without spawning gh', async () => {
  resetMockState()
  let execCalled = false

  const code = await runWorkflowDispatch(
    { inputs: { channel: 'npm' }, workflow: 'publish.yml' },
    {
      dryRun: true,
      exec: async () => {
        execCalled = true
        return 0
      },
    },
  )

  assert.equal(code, 0)
  assert.equal(execCalled, false)
  assert.deepEqual(mockState.logs, [
    {
      level: 'log',
      message: '[dry-run] gh workflow run publish.yml -f channel=npm',
    },
    {
      level: 'log',
      message: '  Re-run without --dry-run to dispatch the workflow.',
    },
  ])
})

test('runWorkflowDispatch uses defaultExec via runInherit and default rootPath when options omitted', async () => {
  resetMockState()
  mockState.runInheritHandler = async () => 0

  const code = await runWorkflowDispatch({
    inputs: { tag: 'v1.0.0' },
    workflow: 'release.yml',
  })

  assert.equal(code, 0)
  assert.deepEqual(mockState.runInheritCalls, [
    {
      args: ['workflow', 'run', 'release.yml', '-f', 'tag=v1.0.0'],
      cmd: 'gh',
      cwd: '/mock/repo-root',
    },
  ])
  assert.deepEqual(mockState.logs, [
    {
      level: 'log',
      message: 'Dispatching: gh workflow run release.yml -f tag=v1.0.0',
    },
    {
      level: 'success',
      message:
        "Dispatched release.yml. Track it with `gh run watch` (or the repo's Actions tab).",
    },
  ])
})

test('runWorkflowDispatch reports non-zero exit code and catches thrown exec errors', async () => {
  resetMockState()
  const nonZero = await runWorkflowDispatch(
    { inputs: {}, workflow: 'publish.yml' },
    {
      cwd: '/custom/cwd',
      exec: async (_args, cwd) => {
        assert.equal(cwd, '/custom/cwd')
        return 2
      },
    },
  )
  assert.equal(nonZero, 2)
  assert.deepEqual(mockState.logs, [
    {
      level: 'log',
      message: 'Dispatching: gh workflow run publish.yml',
    },
    {
      level: 'fail',
      message:
        '`gh workflow run publish.yml` exited 2. Check `gh auth status` and that the workflow exists on the ref.',
    },
  ])

  resetMockState()
  const thrown = await runWorkflowDispatch(
    { inputs: {}, workflow: 'publish.yml' },
    {
      exec: async () => {
        throw new Error('spawn gh ENOENT')
      },
    },
  )
  assert.equal(thrown, 1)
  assert.deepEqual(mockState.logs, [
    {
      level: 'log',
      message: 'Dispatching: gh workflow run publish.yml',
    },
    {
      level: 'error',
      message: 'spawn gh ENOENT',
    },
  ])
})
