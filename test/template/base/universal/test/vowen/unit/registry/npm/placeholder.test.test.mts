import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

interface RegisteredTest {
  fn: () => Promise<void> | void
  name: string
}

interface VitestState {
  suites: string[]
  tests: RegisteredTest[]
}

const MOCK_KEY = Symbol.for('vowen.test.templateNpmPlaceholderTestMocks')

const state: VitestState = {
  suites: [],
  tests: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const TARGET_URL = new URL(
  '../../../../../../../../../template/base/universal/test/vowen/unit/registry/npm/placeholder.test.mts',
  import.meta.url,
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL && specifier === 'vitest') {
      return { shortCircuit: true, url: 'mock:vitest-npm-placeholder-test' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:vitest-npm-placeholder-test') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import assert from 'node:assert/strict'

          const state = globalThis[Symbol.for('vowen.test.templateNpmPlaceholderTestMocks')]

          export function describe(name, fn) {
            state.suites.push(name)
            try {
              fn()
            } finally {
              state.suites.pop()
            }
          }

          export function it(name, fn) {
            const prefix = state.suites.length > 0 ? \`\${state.suites.join(' > ')} > \` : ''
            state.tests.push({ name: \`\${prefix}\${name}\`, fn })
          }

          export function expect(actual) {
            return {
              toBe(expected) {
                assert.strictEqual(actual, expected)
              },
              toEqual(expected) {
                assert.deepStrictEqual(actual, expected)
              },
              toHaveLength(expected) {
                assert.equal(actual?.length, expected)
              },
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

await import(TARGET_URL)

test('registers expected npm placeholder vitest cases', () => {
  assert.deepEqual(
    state.tests.map(entry => entry.name),
    [
      'expandNapiFamily > expands a scoped meta-selector into the meta + 5 vowen-default platform packages',
      'expandNapiFamily > expands an unscoped meta-selector the same way',
      'expandNapiFamily > refuses a name that already carries a .node platform token',
      'expandNapiFamily > refuses .exe and .wasm implementation names',
      'expandNapiFamily > allows dots that are part of the base name rather than a target token',
    ],
  )
})

test('executes all template npm placeholder vitest cases', async t => {
  for (const entry of state.tests) {
    await t.test(entry.name, async () => {
      await entry.fn()
    })
  }
})
