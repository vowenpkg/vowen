import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

interface VitestSuite {
  name: string
  tests: Array<{ fn: () => Promise<void> | void; name: string }>
}

interface ShimState {
  afterEach: Array<() => Promise<void> | void>
  badServerAddress: 'null' | 'string' | null
  nextPort: number
  servers: Map<
    number,
    (req: { url: string }, res: Record<string, unknown>) => void
  >
  suites: VitestSuite[]
}

const STATE_KEY = Symbol.for('vowen.test.setupSecurityHttpTestVitestShim')
const state: ShimState = {
  afterEach: [],
  badServerAddress: null,
  nextPort: 41_000,
  servers: new Map(),
  suites: [],
}
;(globalThis as Record<PropertyKey, unknown>)[STATE_KEY] = state

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:vitest-shim-setup-security-http') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import assert from 'node:assert/strict'

          const state = globalThis[Symbol.for('vowen.test.setupSecurityHttpTestVitestShim')]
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
            return {
              toBe(expected) {
                assert.strictEqual(actual, expected)
              },
              toEqual(expected) {
                assert.deepEqual(actual, expected)
              },
              rejects: {
                async toThrow(expected) {
                  await assert.rejects(actual, err => {
                    if (expected !== undefined) {
                      const msg = err instanceof Error ? err.message : String(err)
                      if (expected instanceof RegExp) {
                        assert.match(msg, expected)
                      } else {
                        assert.ok(msg.includes(String(expected)))
                      }
                    }
                    return true
                  })
                },
              },
            }
          }
        `,
      }
    }
    if (url === 'mock:node-http-setup-security-http') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupSecurityHttpTestVitestShim')]

          export function createServer(listener) {
            let boundPort = null
            const server = {
              listen(_port, _host, cb) {
                if (state.badServerAddress === null) {
                  state.nextPort += 1
                  boundPort = state.nextPort
                  state.servers.set(boundPort, listener)
                }
                if (typeof cb === 'function') {
                  queueMicrotask(cb)
                }
                return server
              },
              address() {
                if (state.badServerAddress === 'null') {
                  return null
                }
                if (state.badServerAddress === 'string') {
                  return '/tmp/fake.sock'
                }
                return { address: '127.0.0.1', family: 'IPv4', port: boundPort }
              },
              close(cb) {
                if (boundPort !== null) {
                  state.servers.delete(boundPort)
                }
                if (typeof cb === 'function') {
                  queueMicrotask(() => cb(null))
                }
              },
              closeAllConnections() {},
            }
            return server
          }
        `,
      }
    }
    if (url === 'mock:http-helper-setup-security-http') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { writeFile } from 'node:fs/promises'
          const state = globalThis[Symbol.for('vowen.test.setupSecurityHttpTestVitestShim')]

          function invokeListener(targetUrl, timeoutMs) {
            const parsed = new URL(targetUrl)
            const port = Number(parsed.port)
            const listener = state.servers.get(port)
            if (!listener) {
              return Promise.reject(new Error('No mock server on port ' + port))
            }
            return new Promise((resolve, reject) => {
              let settled = false
              const chunks = []
              let statusCode = 200
              let timer = null
              if (timeoutMs !== undefined) {
                timer = setTimeout(() => {
                  if (!settled) {
                    settled = true
                    reject(new Error('Request timed out after ' + timeoutMs + 'ms'))
                  }
                }, timeoutMs)
              }
              const res = {
                set statusCode(code) {
                  statusCode = code
                },
                get statusCode() {
                  return statusCode
                },
                writeHead(code) {
                  statusCode = code
                },
                write(chunk) {
                  chunks.push(Buffer.from(chunk))
                },
                end(chunk) {
                  if (chunk !== undefined) {
                    chunks.push(Buffer.from(chunk))
                  }
                  if (!settled) {
                    settled = true
                    if (timer) {
                      clearTimeout(timer)
                    }
                    resolve({
                      status: statusCode,
                      body: Buffer.concat(chunks),
                    })
                  }
                },
                destroy(err) {
                  if (!settled) {
                    settled = true
                    if (timer) {
                      clearTimeout(timer)
                    }
                    reject(err || new Error('Connection destroyed prematurely'))
                  }
                },
              }
              listener({ url: parsed.pathname + parsed.search }, res)
            })
          }

          export async function httpRequest(targetUrl, options = {}) {
            const retries = options.retries ?? 0
            let lastError = null
            for (let attempt = 0; attempt <= retries; attempt += 1) {
              try {
                const res = await invokeListener(targetUrl, options.timeout)
                if (options.throwOnError && res.status >= 400) {
                  throw new Error('HTTP ' + res.status)
                }
                return {
                  status: res.status,
                  text() {
                    return res.body.toString('utf8')
                  },
                }
              } catch (err) {
                lastError = err
                if (attempt === retries) {
                  throw lastError
                }
              }
            }
            throw lastError
          }

          export async function httpDownload(targetUrl, destPath) {
            const res = await invokeListener(targetUrl)
            await writeFile(destPath, res.body)
            return { path: destPath, size: res.body.length }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/setup/security/lib/http.test.mts',
      )
    ) {
      if (specifier === 'vitest') {
        return {
          shortCircuit: true,
          url: 'mock:vitest-shim-setup-security-http',
        }
      }
      if (specifier === 'node:http') {
        return {
          shortCircuit: true,
          url: 'mock:node-http-setup-security-http',
        }
      }
      if (
        specifier === './http/download.mts' ||
        specifier === './http/request.mts'
      ) {
        return {
          shortCircuit: true,
          url: 'mock:http-helper-setup-security-http',
        }
      }
    }
    return nextResolve(specifier, context)
  },
})

test('executes .vowen/scripts/setup/security/lib/http.test.mts vitest suite in isolated tmpdir', async t => {
  const origCwd = process.cwd()
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-http-test-cwd-'))
  mkdirSync(path.join(tempDir, '.vowen/scripts/setup/security/lib'), {
    recursive: true,
  })
  process.chdir(tempDir)

  t.after(() => {
    process.chdir(origCwd)
    rmSync(tempDir, { recursive: true, force: true })
    delete (globalThis as Record<PropertyKey, unknown>)[STATE_KEY]
    hooks.deregister()
  })

  state.suites.length = 0
  state.afterEach.length = 0
  state.badServerAddress = null

  await import('../../../../../../.vowen/scripts/setup/security/lib/http.test.mts')

  assert.equal(state.suites.length, 1)
  const suite = state.suites[0]!
  assert.equal(suite.name, 'security setup HTTP helpers')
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

  for (const entry of suite.tests) {
    await t.test(
      `${entry.name} throws when server fails to bind TCP port`,
      async () => {
        writeFileSync(
          path.join(
            tempDir,
            '.vowen/scripts/setup/security/lib/.http-download-test.stale.download',
          ),
          'stale',
        )
        state.badServerAddress = 'string'
        try {
          await assert.rejects(
            () => Promise.resolve(entry.fn()),
            /test server did not bind to a TCP port/,
          )
        } finally {
          state.badServerAddress = null
          for (const hook of state.afterEach) {
            await hook()
          }
        }
      },
    )
  }
})
