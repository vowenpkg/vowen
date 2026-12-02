import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

type CollectedSuite = {
  name: string
  tests: Array<{ name: string; fn: () => void | Promise<void> }>
}

const COLLECTOR_KEY = Symbol.for('vowen.test.vitest-collector')

test('plain-object.test.mts suite executes all assertions under mocked vitest', async t => {
  const suites: CollectedSuite[] = []
  const globalStore = globalThis as Record<symbol, CollectedSuite[] | undefined>
  globalStore[COLLECTOR_KEY] = suites

  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'vitest') {
        return { shortCircuit: true, url: 'virtual:vitest-shim' }
      }
      return nextResolve(specifier, context)
    },
    load(url, context, nextLoad) {
      if (url === 'virtual:vitest-shim') {
        return {
          shortCircuit: true,
          format: 'module',
          source: `
            import assert from 'node:assert/strict'
            const suites = globalThis[Symbol.for('vowen.test.vitest-collector')]
            let currentSuite = null
            export function describe(name, fn) {
              const suite = { name, tests: [] }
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

  await import('../../../../.vowen/scripts/objects/plain-object.test.mts')

  assert.equal(suites.length, 1)
  assert.equal(suites[0].name, 'isPlainObject')
  assert.equal(suites[0].tests.length, 3)

  for (const suite of suites) {
    await t.test(suite.name, async st => {
      for (const entry of suite.tests) {
        await st.test(entry.name, entry.fn)
      }
    })
  }
})
