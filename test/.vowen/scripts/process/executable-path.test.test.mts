import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

type HookFn = () => void | Promise<void>

interface CollectedSuite {
  name: string
  afterEachHooks: HookFn[]
  tests: Array<{ name: string; fn: HookFn }>
}

const COLLECTOR_KEY = Symbol.for('vowen.test.executablePath.vitest-collector')

test('executable-path.test.mts suite executes all assertions under mocked vitest', async t => {
  const suites: CollectedSuite[] = []
  const globalStore = globalThis as Record<symbol, CollectedSuite[] | undefined>
  globalStore[COLLECTOR_KEY] = suites

  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'vitest') {
        return {
          shortCircuit: true,
          url: 'virtual:vitest-shim-executable-path',
        }
      }
      return nextResolve(specifier, context)
    },
    load(url, context, nextLoad) {
      if (url === 'virtual:vitest-shim-executable-path') {
        return {
          shortCircuit: true,
          format: 'module',
          source: `
            import assert from 'node:assert/strict'
            const suites = globalThis[Symbol.for('vowen.test.executablePath.vitest-collector')]
            const rootAfterEach = []
            let currentSuite = null
            export function afterEach(fn) {
              if (currentSuite) {
                currentSuite.afterEachHooks.push(fn)
              } else {
                rootAfterEach.push(fn)
              }
            }
            export function describe(name, fn) {
              const suite = { name, afterEachHooks: [...rootAfterEach], tests: [] }
              suites.push(suite)
              const prev = currentSuite
              currentSuite = suite
              try {
                fn()
              } finally {
                currentSuite = prev
              }
            }
            export function it(name, fn) {
              if (!currentSuite) {
                throw new Error('it called outside describe')
              }
              currentSuite.tests.push({ name, fn })
            }
            export function expect(actual) {
              return {
                toBe(expected) {
                  assert.strictEqual(actual, expected)
                },
                toBeUndefined() {
                  assert.strictEqual(actual, undefined)
                },
                toEqual(expected) {
                  assert.deepStrictEqual(actual, expected)
                },
              }
            }
          `,
        }
      }
      return nextLoad(url, context)
    },
  })

  t.after(() => {
    hook.deregister()
    delete globalStore[COLLECTOR_KEY]
  })

  await import('../../../../.vowen/scripts/process/executable-path.test.mts')

  assert.equal(suites.length, 1)
  assert.equal(suites[0]?.name, 'resolveTrustedExecutable')
  assert.equal(suites[0]?.tests.length, 2)

  for (const suite of suites) {
    await t.test(suite.name, async st => {
      for (const entry of suite.tests) {
        await st.test(entry.name, async () => {
          try {
            await entry.fn()
          } finally {
            for (const afterHook of suite.afterEachHooks) {
              await afterHook()
            }
          }
        })
      }
    })
  }
})
