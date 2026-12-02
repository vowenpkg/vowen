import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

interface RegisteredSpec {
  name: string
  fn: () => void | Promise<void>
}

const specs: RegisteredSpec[] = []
const MOCK_KEY = Symbol.for('vowen.test.appleUtilTestVitestMocks')
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = {
  describe(_name: string, fn: () => void) {
    fn()
  },
  it(name: string, fn: () => void | Promise<void>) {
    specs.push({ name, fn })
  },
  expect(actual: unknown) {
    return {
      toEqual(expected: unknown) {
        assert.deepEqual(actual, expected)
      },
    }
  },
}

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:vitest-for-apple-util-test') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.appleUtilTestVitestMocks')]
          export const describe = state.describe
          export const it = state.it
          export const expect = state.expect
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/registry/apple/util.test.mts',
      ) &&
      specifier === 'vitest'
    ) {
      return { shortCircuit: true, url: 'mock:vitest-for-apple-util-test' }
    }
    return nextResolve(specifier, context)
  },
})

await import('../../../../../.vowen/scripts/registry/apple/util.test.mts')

test('executes vitest suite defined in apple/util.test.mts', async t => {
  t.after(() => hooks.deregister())
  assert.ok(specs.length > 0)
  for (const spec of specs) {
    await t.test(spec.name, async () => {
      await spec.fn()
    })
  }
})
