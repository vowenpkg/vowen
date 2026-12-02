import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import process from 'node:process'
import { describe, it } from 'node:test'

const COLLECTOR_KEY = Symbol.for('vowen.test.coverDebugTestCollector')

describe('cover/debug.test.mts', () => {
  it('runs its namespace filter test with and without pre-existing SOCKET_DEBUG', async t => {
    const callbacks: Array<{ fn: () => void; name: string }> = []
    const globals = globalThis as Record<symbol, unknown>
    globals[COLLECTOR_KEY] = (name: string, fn: () => void) => {
      callbacks.push({ fn, name })
    }

    const hadKey = Object.hasOwn(process.env, 'SOCKET_DEBUG')
    const previous = process.env['SOCKET_DEBUG']
    const hooks = registerHooks({
      load(url, context, nextLoad) {
        if (url === 'mock:cover-debug-test-node-test') {
          return {
            format: 'module',
            shortCircuit: true,
            source: `
              const collect = globalThis[Symbol.for('vowen.test.coverDebugTestCollector')]
              export function test(name, fn) {
                collect(name, fn)
              }
            `,
          }
        }
        return nextLoad(url, context)
      },
      resolve(specifier, context, nextResolve) {
        if (
          context.parentURL?.endsWith('/.vowen/scripts/cover/debug.test.mts') &&
          specifier === 'node:test'
        ) {
          return { shortCircuit: true, url: 'mock:cover-debug-test-node-test' }
        }
        return nextResolve(specifier, context)
      },
    })

    t.after(() => {
      hooks.deregister()
      delete globals[COLLECTOR_KEY]
      if (hadKey) {
        process.env['SOCKET_DEBUG'] = previous
      } else {
        delete process.env['SOCKET_DEBUG']
      }
    })

    await import('../../../../.vowen/scripts/cover/debug.test.mts')
    assert.equal(callbacks.length, 1)
    assert.equal(
      callbacks[0]!.name,
      'filters coverage debug output and formats multiline caller output',
    )

    delete process.env['SOCKET_DEBUG']
    callbacks[0]!.fn()
    assert.equal(process.env['SOCKET_DEBUG'], undefined)

    process.env['SOCKET_DEBUG'] = 'existing'
    callbacks[0]!.fn()
    assert.equal(process.env['SOCKET_DEBUG'], 'existing')
  })
})
