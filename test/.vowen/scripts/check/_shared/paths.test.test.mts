import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { describe, it } from 'node:test'

import {
  isPathSeparator,
  normalizePath as realNormalizePath,
} from '../../../../../.vowen/scripts/check/_shared/paths.mts'
import '../../../../../.vowen/scripts/check/_shared/paths.test.mts'

const COLLECTOR_KEY = Symbol.for('vowen.test.pathsTestMismatchCollector')
const REAL_PATHS_KEY = Symbol.for('vowen.test.pathsTestRealPaths')

describe('paths.test mismatch branch', () => {
  it('records mismatches and fails assertion when a normalizer diverges', async t => {
    const callbacks: Array<{ name: string; fn: () => void }> = []
    const globals = globalThis as Record<symbol, unknown>
    let calls = 0
    globals[COLLECTOR_KEY] = (name: string, fn: () => void) => {
      callbacks.push({ fn, name })
    }
    globals[REAL_PATHS_KEY] = {
      isPathSeparator,
      normalizePath(value: string | Buffer | URL) {
        calls += 1
        return calls === 1 ? '__mismatch__' : realNormalizePath(value)
      },
    }

    const hooks = registerHooks({
      load(url, context, nextLoad) {
        if (url === 'mock:node-test-collector') {
          return {
            format: 'module',
            shortCircuit: true,
            source: `
              const collect = globalThis[Symbol.for('vowen.test.pathsTestMismatchCollector')]
              export function describe(_name, fn) {
                fn()
              }
              export function it(name, fn) {
                collect(name, fn)
              }
            `,
          }
        }
        if (url === 'mock:paths-mismatch') {
          return {
            format: 'module',
            shortCircuit: true,
            source: `
              const realPaths = globalThis[Symbol.for('vowen.test.pathsTestRealPaths')]
              export const isPathSeparator = realPaths.isPathSeparator
              export const normalizePath = realPaths.normalizePath
            `,
          }
        }
        return nextLoad(url, context)
      },
      resolve(specifier, context, nextResolve) {
        if (context.parentURL?.includes('paths.test.mts?mismatch=1')) {
          if (specifier === 'node:test') {
            return { shortCircuit: true, url: 'mock:node-test-collector' }
          }
          if (specifier === './paths.mts') {
            return { shortCircuit: true, url: 'mock:paths-mismatch' }
          }
        }
        return nextResolve(specifier, context)
      },
    })

    t.after(() => {
      delete globals[COLLECTOR_KEY]
      delete globals[REAL_PATHS_KEY]
      hooks.deregister()
    })

    await import('../../../../../.vowen/scripts/check/_shared/paths.test.mts?mismatch=1')
    assert.equal(callbacks.length, 3)
    assert.throws(() => callbacks[0]!.fn(), assert.AssertionError)
    callbacks[1]!.fn()
    callbacks[2]!.fn()
  })
})
