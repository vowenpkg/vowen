import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

interface RegisteredTest {
  fn: () => Promise<void> | void
  name: string
}

interface VitestMockState {
  afterEachCallbacks: Array<() => Promise<void> | void>
  tests: RegisteredTest[]
}

const MOCK_KEY = Symbol.for('vowen.test.templatePnpmPathTestMocks')

const state: VitestMockState = {
  afterEachCallbacks: [],
  tests: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const TARGET_URL = new URL(
  '../../../../../../../../../template/base/universal/test/vowen/unit/setup/lib/pnpm-path.test.mts',
  import.meta.url,
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL && specifier === 'vitest') {
      return { shortCircuit: true, url: 'mock:vitest-pnpm-path-test' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:vitest-pnpm-path-test') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import assert from 'node:assert/strict'

          const state = globalThis[Symbol.for('vowen.test.templatePnpmPathTestMocks')]

          export function afterEach(fn) {
            state.afterEachCallbacks.push(fn)
          }

          export function test(name, fn) {
            state.tests.push({ name, fn })
          }

          test.each = function each(cases) {
            return (template, fn) => {
              for (const item of cases) {
                const name = template.replace(/\\$([a-zA-Z0-9_]+)/g, (_, key) =>
                  String(item[key]),
                )
                state.tests.push({ name, fn: () => fn(item) })
              }
            }
          }

          export function expect(actual) {
            return {
              toBe(expected) {
                assert.strictEqual(actual, expected)
              },
              toBeUndefined() {
                assert.strictEqual(actual, undefined)
              },
              toContain(expected) {
                assert.ok(
                  typeof actual === 'string' && actual.includes(expected),
                  \`Expected \${JSON.stringify(actual)} to contain \${JSON.stringify(expected)}\`,
                )
              },
              toEqual(expected) {
                assert.deepStrictEqual(actual, expected)
              },
              toHaveLength(expected) {
                assert.equal(actual?.length, expected)
              },
              toThrow(expected) {
                if (typeof expected === 'string') {
                  assert.throws(actual, error => {
                    return error instanceof Error && error.message.includes(expected)
                  })
                  return
                }
                if (expected instanceof RegExp) {
                  assert.throws(actual, expected)
                  return
                }
                assert.throws(actual)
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

test('registers expected afterEach hook and vitest cases', () => {
  assert.equal(state.afterEachCallbacks.length, 1)
  assert.deepEqual(
    state.tests.map(entry => entry.name),
    [
      'managed bin options put one entry ahead of an existing PATH',
      'win32 plans bounded native and wrapper probes',
      'darwin plans bounded native and wrapper probes',
      'linux plans bounded native and wrapper probes',
      'zsh content keeps bytes and one managed block across repeated activation',
      'zsh content preserves existing content when its final block is managed',
      'zsh content moves the managed block after later user content',
      'zsh content rejects a modified managed block with its file identity',
      'CI returns before reading configuration or writing startup files',
      'activation rejects missing managed binaries from real filesystem state',
      'activation rejects a malformed pin manifest from the filesystem',
    ],
  )
})

test('executes all template pnpm-path vitest cases and runs afterEach cleanup', async t => {
  for (const entry of state.tests) {
    await t.test(entry.name, async () => {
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
