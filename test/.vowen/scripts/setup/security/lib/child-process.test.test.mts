import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import * as nodeTest from 'node:test'
import { pathToFileURL } from 'node:url'

const VITEST_SHIM_KEY = Symbol.for('vowen.test.vitestShimChildProcess')
;(globalThis as Record<PropertyKey, unknown>)[VITEST_SHIM_KEY] = {
  assert,
  describe: nodeTest.describe,
  it: nodeTest.it,
}

const targetTestUrl = pathToFileURL(
  path.resolve(
    process.cwd(),
    '.vowen/scripts/setup/security/lib/child-process.test.mts',
  ),
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:vitest-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const shim = globalThis[Symbol.for('vowen.test.vitestShimChildProcess')]
          export const describe = shim.describe
          export const it = shim.it
          export function expect(actual) {
            return {
              toBe(expected) {
                shim.assert.equal(actual, expected)
              },
              toEqual(expected) {
                shim.assert.deepEqual(actual, expected)
              },
              rejects: {
                async toMatchObject(expected) {
                  let rejected = false
                  try {
                    await actual
                  } catch (error) {
                    rejected = true
                    for (const [key, value] of Object.entries(expected)) {
                      shim.assert.deepEqual(error[key], value)
                    }
                  }
                  shim.assert.equal(rejected, true, 'expected promise to reject')
                },
              },
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetTestUrl && specifier === 'vitest') {
      return { shortCircuit: true, url: 'mock:vitest-child-process' }
    }
    return nextResolve(specifier, context)
  },
})

await import(targetTestUrl)
hooks.deregister()
