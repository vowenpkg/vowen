import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface SpawnCall {
  command: string
  args: string[]
  options: Record<string, unknown>
  listeners: Map<string, (...args: unknown[]) => unknown>
  unrefCount: number
}

interface WorkerMockState {
  calls: SpawnCall[]
}

const MOCK_KEY = Symbol.for('vowen.test.worktreeSweepWorkerMocks')
const mockState: WorkerMockState = {
  calls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const WORKER_PATH = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/worktree/sweep/worker.mts',
    import.meta.url,
  ),
)
const WORKER_URL = pathToFileURL(WORKER_PATH).href
const RUN_PATH = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/worktree/sweep/run.mts',
    import.meta.url,
  ),
)

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL === WORKER_URL &&
      specifier === 'node:child_process'
    ) {
      return { shortCircuit: true, url: 'mock:worker-child-process' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:worker-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.worktreeSweepWorkerMocks')]
          export function spawn(command, args, options) {
            const call = {
              command,
              args: [...args],
              options,
              listeners: new Map(),
              unrefCount: 0,
            }
            state.calls.push(call)
            return {
              on(event, listener) {
                call.listeners.set(event, listener)
                return this
              },
              unref() {
                call.unrefCount += 1
              },
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { queueWorktreeSweep } =
  await import('../../../../../.vowen/scripts/worktree/sweep/worker.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

test('queueWorktreeSweep spawns detached worker with optional flags and safe error handler', async () => {
  mockState.calls.length = 0

  await queueWorktreeSweep({
    repoRoot: '/tmp/repo-a',
    reason: 'visit',
  })

  assert.equal(mockState.calls.length, 1)
  const first = mockState.calls[0]!
  assert.equal(first.command, process.execPath)
  assert.deepEqual(first.args, [
    RUN_PATH,
    '--repo',
    '/tmp/repo-a',
    '--reason',
    'visit',
    '--json',
  ])
  assert.deepEqual(first.options, {
    cwd: '/tmp/repo-a',
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  })
  assert.equal(first.unrefCount, 1)
  const errorListener = first.listeners.get('error')
  assert.equal(typeof errorListener, 'function')
  assert.equal(errorListener!(new Error('spawn failed')), undefined)

  await queueWorktreeSweep({
    repoRoot: '/tmp/repo-b',
    reason: 'land',
    targetRef: 'refs/heads/main',
    candidatePath: '/tmp/wt-1',
  })

  assert.equal(mockState.calls.length, 2)
  assert.deepEqual(mockState.calls[1]!.args, [
    RUN_PATH,
    '--repo',
    '/tmp/repo-b',
    '--reason',
    'land',
    '--json',
    '--target',
    'refs/heads/main',
    '--candidate',
    '/tmp/wt-1',
  ])
})
