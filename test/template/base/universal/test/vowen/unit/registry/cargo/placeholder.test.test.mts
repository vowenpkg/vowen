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

const MOCK_KEY = Symbol.for('vowen.test.templateCargoPlaceholderTestMocks')

const state: VitestState = {
  suites: [],
  tests: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const TARGET_URL = new URL(
  '../../../../../../../../../template/base/universal/test/vowen/unit/registry/cargo/placeholder.test.mts',
  import.meta.url,
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL && specifier === 'vitest') {
      return { shortCircuit: true, url: 'mock:vitest-cargo-placeholder-test' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:vitest-cargo-placeholder-test') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import assert from 'node:assert/strict'

          const state = globalThis[Symbol.for('vowen.test.templateCargoPlaceholderTestMocks')]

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
              toMatch(pattern) {
                assert.equal(typeof actual, 'string')
                assert.match(actual, pattern)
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

test('registers expected cargo placeholder vitest cases', () => {
  assert.deepEqual(
    state.tests.map(entry => entry.name),
    [
      'cargoTokenProblem > accepts a plausible crates.io token',
      'cargoTokenProblem > flags chat-copied command text saved as the token',
      'cargoTokenProblem > flags whitespace-bearing values',
      'cargoTokenProblem > flags a missing cio prefix',
      'cargoTokenProblem > flags the empty string',
    ],
  )
})

test('executes all template cargo placeholder vitest cases', async t => {
  for (const entry of state.tests) {
    await t.test(entry.name, async () => {
      await entry.fn()
    })
  }
})
