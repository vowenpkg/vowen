import { registerHooks } from 'node:module'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const TARGET_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../../../../../../template/base/universal/test/vowen/unit/ci/remote/variables/migrate.test.mts',
      import.meta.url,
    ),
  ),
).href

const REGISTRY_KEY = Symbol.for('vowen.test.vitestShim.migrate')

interface SuiteEntry {
  kind: 'suite'
  name: string
  items: Entry[]
}

interface TestEntry {
  kind: 'test'
  name: string
  fn: () => void | Promise<void>
}

type Entry = SuiteEntry | TestEntry

interface RegistryState {
  stack: SuiteEntry[]
  root: SuiteEntry
}

const rootSuite: SuiteEntry = { kind: 'suite', name: 'root', items: [] }
const state: RegistryState = {
  stack: [rootSuite],
  root: rootSuite,
}
;(globalThis as Record<PropertyKey, unknown>)[REGISTRY_KEY] = state

const MOCK_VITEST_URL = 'mock:vitest-migrate'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL && specifier === 'vitest') {
      return { shortCircuit: true, url: MOCK_VITEST_URL }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === MOCK_VITEST_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import assert from 'node:assert/strict'
          const state = globalThis[Symbol.for('vowen.test.vitestShim.migrate')]
          export function describe(name, fn) {
            const suite = { kind: 'suite', name, items: [] }
            state.stack[state.stack.length - 1].items.push(suite)
            state.stack.push(suite)
            try {
              fn()
            } finally {
              state.stack.pop()
            }
          }
          export function it(name, fn) {
            state.stack[state.stack.length - 1].items.push({ kind: 'test', name, fn })
          }
          export function expect(actual) {
            return {
              toThrow(expected) {
                assert.throws(actual, error => {
                  const message = error instanceof Error ? error.message : String(error)
                  return typeof expected === 'string'
                    ? message.includes(expected)
                    : expected instanceof RegExp
                      ? expected.test(message)
                      : true
                })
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

function registerEntries(entries: readonly Entry[]): void {
  for (const entry of entries) {
    if (entry.kind === 'suite') {
      describe(entry.name, () => {
        registerEntries(entry.items)
      })
    } else {
      it(entry.name, entry.fn)
    }
  }
}

registerEntries(state.root.items)
