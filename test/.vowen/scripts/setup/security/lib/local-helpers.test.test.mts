import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { mock } from 'node:test'

interface RegisteredState {
  afterEach: Array<() => Promise<void> | void>
  badAddress: 'null' | 'string' | null
  failClose: boolean
  listeners: Map<
    number,
    (
      request: Record<string, unknown>,
      response: { end: (chunk?: string | Buffer) => void },
    ) => void
  >
  nextPort: number
  suites: Array<{
    name: string
    tests: Array<{ name: string; fn: () => Promise<void> | void }>
  }>
}

const STATE_KEY = Symbol.for('vowen.test.securityLocalHelpersVitestShim')
const state: RegisteredState = {
  afterEach: [],
  badAddress: null,
  failClose: false,
  listeners: new Map(),
  nextPort: 41_000,
  suites: [],
}
;(globalThis as Record<PropertyKey, unknown>)[STATE_KEY] = state

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:vitest-shim-security-local-helpers') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import assert from 'node:assert/strict'
          const state = globalThis[Symbol.for('vowen.test.securityLocalHelpersVitestShim')]
          let currentSuite = null

          export function afterEach(fn) {
            state.afterEach.push(fn)
          }

          export function describe(name, fn) {
            const suite = { name, tests: [] }
            state.suites.push(suite)
            const prev = currentSuite
            currentSuite = suite
            try {
              fn()
            } finally {
              currentSuite = prev
            }
          }

          export function it(name, fn) {
            currentSuite.tests.push({ name, fn })
          }

          export function expect(actual) {
            const matchers = {
              toBe(expected) {
                assert.strictEqual(actual, expected)
              },
              toBeUndefined() {
                assert.strictEqual(actual, undefined)
              },
              toEqual(expected) {
                assert.deepEqual(actual, expected)
              },
              toHaveLength(expected) {
                assert.equal(actual.length, expected)
              },
              toThrow(expected) {
                assert.throws(actual, expected)
              },
            }
            return {
              ...matchers,
              rejects: {
                async toThrow(expected) {
                  await assert.rejects(actual, expected)
                },
              },
            }
          }
        `,
      }
    }
    if (url === 'mock:node-http-security-local-helpers') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.securityLocalHelpersVitestShim')]
          export function createServer(listener) {
            const port = state.nextPort++
            state.listeners.set(port, listener)
            return {
              listen(_port, _host, cb) {
                if (typeof cb === 'function') cb()
                return this
              },
              address() {
                if (state.badAddress === 'null') return null
                if (state.badAddress === 'string') return '/tmp/fake.sock'
                return { address: '127.0.0.1', family: 'IPv4', port }
              },
              closeAllConnections() {},
              close(cb) {
                state.listeners.delete(port)
                if (typeof cb === 'function') {
                  cb(state.failClose ? new Error('close failed') : undefined)
                }
              },
            }
          }
        `,
      }
    }
    if (url === 'mock:http-download-security-local-helpers') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { createHash } from 'node:crypto'
          import { writeFileSync } from 'node:fs'
          const state = globalThis[Symbol.for('vowen.test.securityLocalHelpersVitestShim')]
          export async function httpDownload(targetUrl, destPath, options = {}) {
            const parsed = new URL(targetUrl)
            const listener = state.listeners.get(Number(parsed.port))
            if (!listener) {
              throw new Error('No mock server for ' + targetUrl)
            }
            let body = Buffer.alloc(0)
            listener(
              { headers: options.headers ?? {}, method: 'GET', url: parsed.pathname },
              {
                end(chunk) {
                  if (chunk !== undefined) {
                    body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
                  }
                },
              },
            )
            const integrity = 'sha512-' + createHash('sha512').update(body).digest('base64')
            if (options.integrity && options.integrity !== integrity) {
              throw new Error('Integrity verification failed for ' + targetUrl)
            }
            writeFileSync(destPath, body)
            return {
              headers: {},
              integrity,
              ok: true,
              path: destPath,
              sha256: createHash('sha256').update(body).digest('hex'),
              size: body.length,
              status: 200,
              statusText: 'OK',
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    const parentPath = context.parentURL?.split('?')[0]
    if (
      parentPath?.endsWith(
        '/.vowen/scripts/setup/security/lib/local-helpers.test.mts',
      )
    ) {
      if (specifier === 'vitest') {
        return {
          shortCircuit: true,
          url: 'mock:vitest-shim-security-local-helpers',
        }
      }
      if (specifier === 'node:http') {
        return {
          shortCircuit: true,
          url: 'mock:node-http-security-local-helpers',
        }
      }
    }
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/setup/security/lib/local-helpers.mts',
      ) &&
      specifier === './http/download.mts'
    ) {
      return {
        shortCircuit: true,
        url: 'mock:http-download-security-local-helpers',
      }
    }
    return nextResolve(specifier, context)
  },
})

test('executes .vowen/scripts/setup/security/lib/local-helpers.test.mts vitest suite under node:test', async t => {
  const tempCwd = mkdtempSync(path.join(os.tmpdir(), 'vowen-lh-test-suite-'))
  const priorHome = process.env['VOWEN_HOME']
  process.env['VOWEN_HOME'] = path.join(tempCwd, 'initial-home')

  mock.method(process, 'cwd', () => tempCwd)
  t.after(() => {
    mock.restoreAll()
    hooks.deregister()
    delete (globalThis as Record<PropertyKey, unknown>)[STATE_KEY]
    if (priorHome === undefined) {
      delete process.env['VOWEN_HOME']
    } else {
      process.env['VOWEN_HOME'] = priorHome
    }
    rmSync(tempCwd, { force: true, recursive: true })
  })

  state.suites.length = 0
  state.afterEach.length = 0
  state.badAddress = null
  state.failClose = false

  await import('../../../../../../.vowen/scripts/setup/security/lib/local-helpers.test.mts')

  assert.equal(state.suites.length, 1)
  const suite = state.suites[0]!
  assert.equal(suite.name, 'security setup local helpers')
  assert.equal(suite.tests.length, 3)

  for (const entry of suite.tests) {
    await t.test(entry.name, async () => {
      try {
        await entry.fn()
      } finally {
        for (const hook of state.afterEach) {
          await hook()
        }
      }
    })
  }

  await t.test('rejects when mock server address is invalid', async () => {
    state.badAddress = 'string'
    try {
      await assert.rejects(
        () => Promise.resolve(suite.tests[0]!.fn()),
        /test server did not bind to a TCP port/u,
      )
    } finally {
      state.badAddress = null
      for (const hook of state.afterEach) {
        await hook()
      }
    }
  })

  await t.test('propagates server close error in finally', async () => {
    state.failClose = true
    try {
      await assert.rejects(
        () => Promise.resolve(suite.tests[0]!.fn()),
        /close failed/u,
      )
    } finally {
      state.failClose = false
      for (const hook of state.afterEach) {
        await hook()
      }
    }
  })

  // Sanity check that crypto/fs imports are used cleanly
  assert.equal(createHash('sha256').update('a').digest('hex').length, 64)
  writeFileSync(path.join(tempCwd, 'marker'), '')
})
