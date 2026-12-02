import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { beforeEach, describe, it, mock } from 'node:test'
import { pathToFileURL } from 'node:url'

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface InfraMockState {
  spawnCalls: SpawnCall[]
  spawnShouldReject: boolean
  unrefCalls: number
}

const MOCK_KEY = Symbol.for('vowen.ai.infra.test.mocks')
const mockState: InfraMockState = {
  spawnCalls: [],
  spawnShouldReject: false,
  unrefCalls: 0,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'ai/infra.mts')).href
const CHILD_PROCESS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/child-process.mts'),
).href
const MOCK_QUERY = '?infra-mock=1'

const CHILD_PROCESS_WRAPPER = `
const state = globalThis[Symbol.for('vowen.ai.infra.test.mocks')]
export function spawn(command, args = [], options = {}) {
  state.spawnCalls.push({ args, command, options })
  const promise = state.spawnShouldReject
    ? Promise.reject(new Error('spawn failed'))
    : Promise.resolve({ code: 0, signal: null, stdout: '', stderr: '' })
  Object.defineProperty(promise, 'process', {
    value: {
      unref() {
        state.unrefCalls += 1
      },
    },
  })
  return promise
}
`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === CHILD_PROCESS_URL) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${CHILD_PROCESS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: CHILD_PROCESS_WRAPPER,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  findRepoRoot,
  firstLine,
  parsePortArg,
  probeHttpOk,
  spawnDetachedServer,
  stripContextSuffix,
} = await import('../../../../.vowen/scripts/ai/infra.mts')

describe('infra', () => {
  beforeEach(() => {
    mockState.spawnCalls = []
    mockState.spawnShouldReject = false
    mockState.unrefCalls = 0
  })

  describe('probeHttpOk', () => {
    function createMockClient(
      mode: 'error' | 'response' | 'timeout',
      statusCode?: number,
    ) {
      const calls: Array<{ options: { timeout: number }; url: string }> = []
      let destroyed = false
      let resumed = false
      const client = {
        get(
          url: string,
          options: { timeout: number },
          cb: (res: { resume: () => void; statusCode?: number }) => void,
        ) {
          calls.push({ options, url })
          const req = new EventEmitter() as EventEmitter & {
            destroy: () => void
          }
          req.destroy = () => {
            destroyed = true
          }
          queueMicrotask(() => {
            if (mode === 'response') {
              cb({
                resume() {
                  resumed = true
                },
                statusCode,
              })
            } else if (mode === 'error') {
              req.emit('error', new Error('ECONNREFUSED'))
            } else {
              req.emit('timeout')
            }
          })
          return req
        },
      }
      return {
        calls,
        client,
        isDestroyed: () => destroyed,
        isResumed: () => resumed,
      }
    }

    it('uses node:http for http URLs and resolves true on 2xx status codes', async t => {
      const fake = createMockClient('response', 200)
      const origGetBuiltin = process.getBuiltinModule
      t.mock.method(process, 'getBuiltinModule', (id: string) =>
        id === 'node:http' ? fake.client : origGetBuiltin.call(process, id),
      )

      const ok = await probeHttpOk('http://127.0.0.1:7778/health')
      assert.equal(ok, true)
      assert.equal(fake.isResumed(), true)
      assert.deepEqual(fake.calls, [
        { options: { timeout: 750 }, url: 'http://127.0.0.1:7778/health' },
      ])
    })

    it('uses node:https for https URLs and passes custom timeoutMs', async t => {
      const fake = createMockClient('response', 299)
      const origGetBuiltin = process.getBuiltinModule
      t.mock.method(process, 'getBuiltinModule', (id: string) =>
        id === 'node:https' ? fake.client : origGetBuiltin.call(process, id),
      )

      const ok = await probeHttpOk('https://example.invalid/health', {
        timeoutMs: 250,
      })
      assert.equal(ok, true)
      assert.deepEqual(fake.calls, [
        { options: { timeout: 250 }, url: 'https://example.invalid/health' },
      ])
    })

    it('resolves false on non-2xx or missing statusCode', async t => {
      const origGetBuiltin = process.getBuiltinModule
      const non2xx = createMockClient('response', 300)
      t.mock.method(process, 'getBuiltinModule', (id: string) =>
        id === 'node:http' ? non2xx.client : origGetBuiltin.call(process, id),
      )
      assert.equal(await probeHttpOk('http://127.0.0.1:7778/health'), false)

      const below200 = createMockClient('response', 199)
      mock.restoreAll()
      t.mock.method(process, 'getBuiltinModule', (id: string) =>
        id === 'node:http' ? below200.client : origGetBuiltin.call(process, id),
      )
      assert.equal(await probeHttpOk('http://127.0.0.1:7778/health'), false)

      const missingCode = createMockClient('response', undefined)
      mock.restoreAll()
      t.mock.method(process, 'getBuiltinModule', (id: string) =>
        id === 'node:http'
          ? missingCode.client
          : origGetBuiltin.call(process, id),
      )
      assert.equal(await probeHttpOk('http://127.0.0.1:7778/health'), false)
    })

    it('resolves false on request error or timeout and destroys timed-out requests', async t => {
      const origGetBuiltin = process.getBuiltinModule
      const errClient = createMockClient('error')
      t.mock.method(process, 'getBuiltinModule', (id: string) =>
        id === 'node:http'
          ? errClient.client
          : origGetBuiltin.call(process, id),
      )
      assert.equal(await probeHttpOk('http://127.0.0.1:7778/health'), false)

      const timeoutClient = createMockClient('timeout')
      mock.restoreAll()
      t.mock.method(process, 'getBuiltinModule', (id: string) =>
        id === 'node:http'
          ? timeoutClient.client
          : origGetBuiltin.call(process, id),
      )
      assert.equal(await probeHttpOk('http://127.0.0.1:7778/health'), false)
      assert.equal(timeoutClient.isDestroyed(), true)
    })
  })

  describe('spawnDetachedServer', () => {
    it('does nothing when the target script does not exist', () => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-infra-missing-'))
      try {
        spawnDetachedServer(path.join(dir, 'missing.mts'), ['--port=8080'])
        assert.equal(mockState.spawnCalls.length, 0)
        assert.equal(mockState.unrefCalls, 0)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })

    it('spawns detached server with default and custom env and swallows rejections', async t => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-infra-spawn-'))
      t.after(() => rmSync(dir, { recursive: true, force: true }))
      const scriptPath = path.join(dir, 'server.mts')
      writeFileSync(scriptPath, '// stub')

      spawnDetachedServer(scriptPath, ['--port=8081'])
      assert.equal(mockState.spawnCalls.length, 1)
      assert.equal(mockState.spawnCalls[0]?.command, process.execPath)
      assert.deepEqual(mockState.spawnCalls[0]?.args, [
        scriptPath,
        '--port=8081',
      ])
      assert.equal(mockState.spawnCalls[0]?.options['detached'], true)
      assert.equal(mockState.spawnCalls[0]?.options['stdio'], 'ignore')
      assert.equal(mockState.spawnCalls[0]?.options['env'], process.env)
      assert.equal(mockState.unrefCalls, 1)

      mockState.spawnShouldReject = true
      const customEnv = { CUSTOM_VAR: '1' }
      spawnDetachedServer(scriptPath, [], customEnv)
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(mockState.spawnCalls.length, 2)
      assert.equal(mockState.spawnCalls[1]?.options['env'], customEnv)
      assert.equal(mockState.unrefCalls, 2)
    })
  })

  describe('findRepoRoot', () => {
    it('walks up to the nearest directory containing package.json', t => {
      const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-infra-root-'))
      t.after(() => rmSync(root, { recursive: true, force: true }))
      writeFileSync(path.join(root, 'package.json'), '{}')
      const nested = path.join(root, 'a', 'b')
      mkdirSync(nested, { recursive: true })
      const fileUrl = pathToFileURL(path.join(nested, 'mod.mts')).href
      assert.equal(findRepoRoot(fileUrl), root)
    })

    it('stops at filesystem root when parent equals dir', () => {
      const rootFileUrl = pathToFileURL('/nonexistent-vowen-dir/mod.mts').href
      assert.equal(findRepoRoot(rootFileUrl), path.parse('/').root)
    })

    it('returns the eighth ancestor directory when no package.json exists within 8 levels', t => {
      const base = mkdtempSync(path.join(os.tmpdir(), 'vowen-infra-deep-'))
      t.after(() => rmSync(base, { recursive: true, force: true }))
      const deep = path.join(
        base,
        'd1',
        'd2',
        'd3',
        'd4',
        'd5',
        'd6',
        'd7',
        'd8',
        'd9',
      )
      mkdirSync(deep, { recursive: true })
      const expected = path.join(base, 'd1')
      const fileUrl = pathToFileURL(path.join(deep, 'mod.mts')).href
      assert.equal(findRepoRoot(fileUrl), expected)
    })
  })

  describe('parsePortArg', () => {
    it('parses --port=N and --port N and ignores invalid or missing values', () => {
      assert.equal(parsePortArg(['--port=8080'], 3000), 8080)
      assert.equal(parsePortArg(['--port', '9090'], 3000), 9090)
      assert.equal(
        parsePortArg(['--port=0', '--port=-5', '--port=abc'], 3000),
        3000,
      )
      assert.equal(parsePortArg(['--port', '0', '--port', 'nope'], 3000), 3000)
      assert.equal(parsePortArg(['--port'], 3000), 3000)
      assert.equal(parsePortArg(['--other', '--port=7778'], 3000), 7778)
    })
  })

  describe('firstLine', () => {
    it('returns trimmed first line and truncates with ellipsis when exceeding maxLen', () => {
      assert.equal(firstLine('  hello\nworld  '), 'hello')
      assert.equal(firstLine('   \n  '), '')
      assert.equal(firstLine('abcdef', { maxLen: 6 }), 'abcdef')
      assert.equal(firstLine('abcdefg', { maxLen: 4 }), 'abcd…')
      const long = 'a'.repeat(205)
      assert.equal(firstLine(long), `${'a'.repeat(200)}…`)
    })
  })

  describe('stripContextSuffix', () => {
    it('strips trailing bracketed context suffix from model ids', () => {
      assert.equal(
        stripContextSuffix('claude-sonnet-4-6[1m]'),
        'claude-sonnet-4-6',
      )
      assert.equal(stripContextSuffix('claude-opus-4-8[2m]'), 'claude-opus-4-8')
      assert.equal(stripContextSuffix('gpt-6-luna'), 'gpt-6-luna')
    })
  })
})
