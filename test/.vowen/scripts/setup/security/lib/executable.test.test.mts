import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import * as nodeTest from 'node:test'
import { pathToFileURL } from 'node:url'

const VITEST_SHIM_KEY = Symbol.for('vowen.test.vitestShimExecutable')
;(globalThis as Record<PropertyKey, unknown>)[VITEST_SHIM_KEY] = {
  assert,
  describe: nodeTest.describe,
  it: nodeTest.it,
}

const targetTestUrl = pathToFileURL(
  path.resolve(
    process.cwd(),
    '.vowen/scripts/setup/security/lib/executable.test.mts',
  ),
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:vitest-executable') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const shim = globalThis[Symbol.for('vowen.test.vitestShimExecutable')]
          export const describe = shim.describe
          export const it = shim.it
          export function expect(actual) {
            return {
              toBe(expected) {
                shim.assert.equal(actual, expected)
              },
              toBeNull() {
                shim.assert.equal(actual, null)
              },
              toBeTruthy() {
                shim.assert.ok(actual)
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
      return { shortCircuit: true, url: 'mock:vitest-executable' }
    }
    return nextResolve(specifier, context)
  },
})

await import(targetTestUrl)
hooks.deregister()
