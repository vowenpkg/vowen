import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

type MockFactory = (
  importOriginal: () => Promise<Record<string, unknown>>,
) => Promise<Record<string, unknown>> | Record<string, unknown>

type PendingMockOp =
  | { factory: MockFactory; modPromise: Promise<unknown>; type: 'mock' }
  | { modPromise: Promise<unknown>; type: 'unmock' }

interface RegisteredTest {
  fn: () => Promise<void> | void
  name: string
}

interface EmitMirrorGlobsTestState {
  afterEachCallbacks: Array<() => Promise<void> | void>
  beforeEachCallbacks: Array<() => Promise<void> | void>
  factories: Map<string, MockFactory>
  flushPromise: Promise<void> | undefined
  generation: number
  pendingOps: PendingMockOp[]
  resolveMock: (realUrl: string) => Promise<Record<string, unknown>>
  tests: RegisteredTest[]
}

const MOCK_KEY = Symbol.for('vowen.test.templateEmitMirrorGlobsTestMocks')

const TARGET_URL = new URL(
  '../../../../../../../../template/base/universal/test/vowen/unit/lockstep/emit-mirror-globs.test.mts',
  import.meta.url,
).href

const EMIT_REAL_URL = new URL(
  '../../../../../../../../.vowen/scripts/lockstep/emit-mirror-globs.mts',
  import.meta.url,
).href

const MIRROR_GLOBS_REAL_URL = new URL(
  '../../../../../../../../.vowen/scripts/lockstep/mirror-globs.mts',
  import.meta.url,
).href

const PATHS_REAL_URL = new URL(
  '../../../../../../../../.vowen/scripts/paths.mts',
  import.meta.url,
).href

const MIRROR_LOCK_REAL_URL = new URL(
  '../../../../../../../../.vowen/scripts/fs/mirror-lock.mts',
  import.meta.url,
).href

const CANDIDATE_REAL_URLS = [
  PATHS_REAL_URL,
  MIRROR_LOCK_REAL_URL,
  MIRROR_GLOBS_REAL_URL,
]

const state: EmitMirrorGlobsTestState = {
  afterEachCallbacks: [],
  beforeEachCallbacks: [],
  factories: new Map(),
  flushPromise: undefined,
  generation: 0,
  pendingOps: [],
  async resolveMock(realUrl: string) {
    if (!state.flushPromise) {
      state.flushPromise = (async () => {
        while (state.pendingOps.length > 0) {
          const ops = state.pendingOps.splice(0)
          for (const op of ops) {
            const mod = await op.modPromise
            let matchedUrl: string | undefined
            for (const candidate of CANDIDATE_REAL_URLS) {
              if (mod === (await import(candidate))) {
                matchedUrl = candidate
                break
              }
            }
            if (matchedUrl !== undefined) {
              if (op.type === 'mock') {
                state.factories.set(matchedUrl, op.factory)
              } else {
                state.factories.delete(matchedUrl)
              }
            }
          }
        }
      })().finally(() => {
        state.flushPromise = undefined
      })
    }
    await state.flushPromise
    const factory = state.factories.get(realUrl)
    if (factory) {
      return await factory(
        () => import(realUrl) as Promise<Record<string, unknown>>,
      )
    }
    return (await import(realUrl)) as Record<string, unknown>
  },
  tests: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

registerHooks({
  resolve(specifier, context, nextResolve) {
    const parentBase = context.parentURL?.split('?')[0]
    if (parentBase === TARGET_URL) {
      if (specifier === 'vitest') {
        return { shortCircuit: true, url: 'mock:vitest-emit-mirror-globs' }
      }
      if (
        specifier === '../../../../.vowen/scripts/lockstep/mirror-globs.mts'
      ) {
        return { shortCircuit: true, url: MIRROR_GLOBS_REAL_URL }
      }
      if (
        specifier ===
        '../../../../.vowen/scripts/lockstep/emit-mirror-globs.mts'
      ) {
        return {
          shortCircuit: true,
          url: `${EMIT_REAL_URL}?gen=${state.generation}`,
        }
      }
    }
    if (parentBase === EMIT_REAL_URL) {
      if (specifier === '../paths.mts') {
        return {
          shortCircuit: true,
          url: `mock:emit-mirror-globs-paths?gen=${state.generation}`,
        }
      }
      if (specifier === '../fs/mirror-lock.mts') {
        return {
          shortCircuit: true,
          url: `mock:emit-mirror-globs-mirror-lock?gen=${state.generation}`,
        }
      }
      if (specifier === './mirror-globs.mts') {
        return {
          shortCircuit: true,
          url: `mock:emit-mirror-globs-mirror-globs?gen=${state.generation}`,
        }
      }
      if (specifier === '../process/script-output.mts') {
        return {
          shortCircuit: true,
          url: 'mock:emit-mirror-globs-script-output',
        }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const baseUrl = url.split('?')[0]
    if (baseUrl === 'mock:vitest-emit-mirror-globs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import assert from 'node:assert/strict'

          const state = globalThis[Symbol.for('vowen.test.templateEmitMirrorGlobsTestMocks')]

          export function beforeEach(fn) {
            state.beforeEachCallbacks.push(fn)
          }

          export function afterEach(fn) {
            state.afterEachCallbacks.push(fn)
          }

          export function test(name, fn) {
            state.tests.push({ name, fn })
          }

          export const vi = {
            resetModules() {
              state.generation += 1
            },
            doMock(modPromise, factory) {
              state.pendingOps.push({ type: 'mock', modPromise, factory })
            },
            doUnmock(modPromise) {
              state.pendingOps.push({ type: 'unmock', modPromise })
            },
          }

          export function expect(actual) {
            return {
              toBe(expected) {
                assert.strictEqual(actual, expected)
              },
            }
          }
        `,
      }
    }
    if (baseUrl === 'mock:emit-mirror-globs-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.templateEmitMirrorGlobsTestMocks')]
          const mod = await state.resolveMock(${JSON.stringify(PATHS_REAL_URL)})
          export const CONFIG_VOWEN_DIR = mod.CONFIG_VOWEN_DIR
          export const REPO_ROOT = mod.REPO_ROOT
        `,
      }
    }
    if (baseUrl === 'mock:emit-mirror-globs-mirror-lock') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.templateEmitMirrorGlobsTestMocks')]
          const mod = await state.resolveMock(${JSON.stringify(MIRROR_LOCK_REAL_URL)})
          export const writeThroughMirrorLock = mod.writeThroughMirrorLock
        `,
      }
    }
    if (baseUrl === 'mock:emit-mirror-globs-mirror-globs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.templateEmitMirrorGlobsTestMocks')]
          const mod = await state.resolveMock(${JSON.stringify(MIRROR_GLOBS_REAL_URL)})
          export const collectDeclaredMirrors = mod.collectDeclaredMirrors
          export const derivedMirrorGlobs = mod.derivedMirrorGlobs
          export const spliceMirrorBlock = mod.spliceMirrorBlock
        `,
      }
    }
    if (baseUrl === 'mock:emit-mirror-globs-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function getScriptLogger() {
            return {
              info() {},
              log() {},
              warn() {},
              error() {},
              fail() {},
              success() {},
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

await import(TARGET_URL)

test('registers expected emit-mirror-globs vitest lifecycle and cases', () => {
  assert.equal(state.beforeEachCallbacks.length, 1)
  assert.equal(state.afterEachCallbacks.length, 1)
  assert.deepEqual(
    state.tests.map(entry => entry.name),
    [
      'main is a no-op when the vowen ignore file does not exist',
      'main splices the anchored mirror block and preserves existing entries',
      'main writes nothing when the block is already current',
      'importing the module without running its entrypoint never writes',
    ],
  )
})

test('executes all template emit-mirror-globs vitest cases with beforeEach and afterEach', async t => {
  for (const entry of state.tests) {
    await t.test(entry.name, async () => {
      for (const setup of state.beforeEachCallbacks) {
        await setup()
      }
      try {
        await entry.fn()
      } finally {
        for (const cleanup of state.afterEachCallbacks) {
          await cleanup()
        }
      }
    })
  }
})
