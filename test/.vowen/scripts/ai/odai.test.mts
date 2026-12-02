import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface SpawnCall {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
}

interface OdaiMockState {
  whichResult: string | null
  spawnCalls: SpawnCall[]
  spawnImpl?: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => Promise<{
    code: number
    signal: null
    stdout: unknown
    stderr: unknown
  }>
  strictDeleteCalls: Array<{ target: string; options: Record<string, unknown> }>
  strictDeleteThrows: boolean
}

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-odai-test-'))
const MOCK_KEY = Symbol.for('vowen.odai.test.mocks')

function createDefaultState(): OdaiMockState {
  return {
    whichResult: null,
    spawnCalls: [],
    spawnImpl: undefined,
    strictDeleteCalls: [],
    strictDeleteThrows: false,
  }
}

const mockState = createDefaultState()
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'ai/odai.mts')).href
const CHILD_PROCESS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/child-process.mts'),
).href
const EXECUTABLE_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'setup/security/lib/executable.mts'),
).href
const STRICT_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'fs/strict.mts')).href
const MOCK_QUERY = '?odai-mock=1'

const MOCK_MODULES = new Map<string, string>([
  [
    CHILD_PROCESS_URL,
    `
const s = () => globalThis[Symbol.for('vowen.odai.test.mocks')]
export function isSpawnError(value) {
  if (!(value instanceof Error)) return false
  return Object.hasOwn(value, 'code') || Object.hasOwn(value, 'errno') || Object.hasOwn(value, 'syscall')
}
export function spawn(command, args = [], options = {}) {
  s().spawnCalls.push({ command, args, options })
  if (s().spawnImpl) {
    return s().spawnImpl(command, args, options)
  }
  return Promise.resolve({ code: 0, signal: null, stdout: '{}', stderr: '' })
}
`,
  ],
  [
    EXECUTABLE_URL,
    `
const s = () => globalThis[Symbol.for('vowen.odai.test.mocks')]
export function whichSync() {
  return s().whichResult
}
`,
  ],
  [
    STRICT_URL,
    `
import { rm } from 'node:fs/promises'
const s = () => globalThis[Symbol.for('vowen.odai.test.mocks')]
export async function strictDelete(target, options = {}) {
  s().strictDeleteCalls.push({ target, options })
  if (s().strictDeleteThrows) {
    throw new Error('delete failed')
  }
  await rm(target, { recursive: true, force: true })
}
`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (MOCK_MODULES.has(resolved.url)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const baseUrl = url.endsWith(MOCK_QUERY)
      ? url.slice(0, -MOCK_QUERY.length)
      : ''
    const source = MOCK_MODULES.get(baseUrl)
    if (source !== undefined) {
      return {
        format: 'module',
        shortCircuit: true,
        source,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  ODAI_SKIP_EXIT,
  isOdaiLoopbackUrl,
  localAssistEnabled,
  odaiServerAnswers,
  odaiServerUrl,
  resolveOdaiBin,
  runOdai,
  runOdaiBatch,
  spawnOdai,
  spawnOdaiRaw,
} = await import('../../../../.vowen/scripts/ai/odai.mts')

describe('odai', () => {
  after(() => {
    rmSync(tempRoot, { recursive: true, force: true })
  })

  beforeEach(() => {
    Object.assign(mockState, createDefaultState())
  })

  it('resolves odai binary from ODAI_BIN or PATH', () => {
    assert.equal(ODAI_SKIP_EXIT, 69)

    const fakeBin = path.join(tempRoot, 'fake-odai')
    writeFileSync(fakeBin, '#!/bin/sh\n', 'utf8')

    assert.equal(resolveOdaiBin({ ODAI_BIN: fakeBin }), fakeBin)
    assert.equal(
      resolveOdaiBin({ ODAI_BIN: path.join(tempRoot, 'missing-odai') }),
      undefined,
    )

    mockState.whichResult = '/usr/local/bin/odai'
    assert.equal(resolveOdaiBin({}), '/usr/local/bin/odai')

    mockState.whichResult = null
    assert.equal(resolveOdaiBin({}), undefined)

    const prevEnvBin = process.env['ODAI_BIN']
    try {
      delete process.env['ODAI_BIN']
      assert.equal(resolveOdaiBin(), undefined)
    } finally {
      if (prevEnvBin !== undefined) {
        process.env['ODAI_BIN'] = prevEnvBin
      }
    }
  })

  it('validates loopback server URLs and resolves default server URL', () => {
    assert.equal(isOdaiLoopbackUrl('http://127.0.0.1:8080'), true)
    assert.equal(isOdaiLoopbackUrl('http://127.4.5.6:9000'), true)
    assert.equal(isOdaiLoopbackUrl('http://localhost:8080'), true)
    assert.equal(isOdaiLoopbackUrl('http://sub.localhost:8080'), true)
    assert.equal(isOdaiLoopbackUrl('http://[::1]:8080'), true)
    assert.equal(isOdaiLoopbackUrl('http://[::ffff:7f00:1]:8080'), true)

    assert.equal(isOdaiLoopbackUrl('not a url'), false)
    assert.equal(isOdaiLoopbackUrl('https://127.0.0.1:8080'), false)
    assert.equal(isOdaiLoopbackUrl('http://user@127.0.0.1:8080'), false)
    assert.equal(isOdaiLoopbackUrl('http://:pass@127.0.0.1:8080'), false)
    assert.equal(isOdaiLoopbackUrl('http://example.com:8080'), false)
    assert.equal(isOdaiLoopbackUrl('http://192.168.1.10:8080'), false)
    assert.equal(isOdaiLoopbackUrl('http://[::2]:8080'), false)

    assert.equal(odaiServerUrl({}), 'http://127.0.0.1:8080')
    assert.equal(
      odaiServerUrl({ ODAI_LLAMA_URL: 'http://localhost:11434' }),
      'http://localhost:11434',
    )
    assert.equal(
      odaiServerUrl({ ODAI_LLAMA_URL: 'https://remote.example/v1' }),
      'http://127.0.0.1:8080',
    )

    const prevUrl = process.env['ODAI_LLAMA_URL']
    try {
      delete process.env['ODAI_LLAMA_URL']
      assert.equal(odaiServerUrl(), 'http://127.0.0.1:8080')
    } finally {
      if (prevUrl !== undefined) {
        process.env['ODAI_LLAMA_URL'] = prevUrl
      }
    }
  })

  it('probes loopback server health without real network calls', async t => {
    assert.equal(await odaiServerAnswers('https://example.com'), false)

    let mode: '200' | '500' | 'no-status' | 'error' | 'timeout' = '200'
    let destroyed = false
    const originalGetBuiltin = process.getBuiltinModule.bind(process)
    t.mock.method(process, 'getBuiltinModule', (name: string) => {
      if (name !== 'node:http') {
        return originalGetBuiltin(name as never)
      }
      return {
        get(_url: string, _opts: unknown, cb: (res: unknown) => void) {
          const req = new EventEmitter() as EventEmitter & {
            destroy: () => void
          }
          req.destroy = () => {
            destroyed = true
          }
          queueMicrotask(() => {
            if (mode === 'error') {
              req.emit('error', new Error('ECONNREFUSED'))
              return
            }
            if (mode === 'timeout') {
              req.emit('timeout')
              return
            }
            const res = {
              statusCode:
                mode === '200' ? 200 : mode === '500' ? 500 : undefined,
              resume() {},
            }
            cb(res)
          })
          return req
        },
      }
    })

    mode = '200'
    assert.equal(await odaiServerAnswers('http://127.0.0.1:8080'), true)

    mode = '500'
    assert.equal(await odaiServerAnswers('http://127.0.0.1:8080'), false)

    mode = 'no-status'
    assert.equal(await odaiServerAnswers('http://127.0.0.1:8080'), false)

    mode = 'error'
    assert.equal(await odaiServerAnswers('http://127.0.0.1:8080'), false)

    mode = 'timeout'
    assert.equal(await odaiServerAnswers('http://127.0.0.1:8080'), false)
    assert.equal(destroyed, true)
  })

  it('checks per-repo ai.localAssist opt-in safely', () => {
    const emptyRepo = path.join(tempRoot, 'repo-empty')
    mkdirSync(emptyRepo, { recursive: true })
    assert.equal(localAssistEnabled(emptyRepo), false)

    const writeRepoConfig = (name: string, data: unknown) => {
      const repo = path.join(tempRoot, name)
      mkdirSync(path.join(repo, '.config', 'repo'), { recursive: true })
      writeFileSync(
        path.join(repo, '.config', 'repo', 'vowen.json'),
        JSON.stringify(data),
        'utf8',
      )
      return repo
    }

    assert.equal(localAssistEnabled(writeRepoConfig('repo-no-ai', {})), false)
    assert.equal(
      localAssistEnabled(writeRepoConfig('repo-null-ai', { ai: null })),
      false,
    )
    assert.equal(
      localAssistEnabled(writeRepoConfig('repo-array-ai', { ai: [] })),
      false,
    )
    assert.equal(
      localAssistEnabled(
        writeRepoConfig('repo-false', { ai: { localAssist: false } }),
      ),
      false,
    )
    assert.equal(
      localAssistEnabled(
        writeRepoConfig('repo-true', { ai: { localAssist: true } }),
      ),
      true,
    )
  })

  it('maps spawnOdaiRaw exit codes, spawn errors, and non-string streams', async () => {
    const cfg = { bin: '/bin/odai', cwd: tempRoot, timeoutMs: 2000 }

    mockState.spawnImpl = async () => ({
      code: 0,
      signal: null,
      stdout: '{"ok":true}',
      stderr: '',
    })
    assert.deepEqual(await spawnOdaiRaw(['summarize'], cfg, 5000), {
      outcome: 'ok',
      stdout: '{"ok":true}',
    })
    assert.deepEqual(mockState.spawnCalls[0], {
      command: '/bin/odai',
      args: ['summarize', '--timeout', '2000'],
      options: { cwd: tempRoot, stdioString: true, timeout: 5000 },
    })

    // Non-string stdout/stderr collapse to empty strings.
    mockState.spawnImpl = async () => ({
      code: 0,
      signal: null,
      stdout: Buffer.from('ignored'),
      stderr: Buffer.from('ignored'),
    })
    assert.deepEqual(await spawnOdaiRaw([], cfg, 5000), {
      outcome: 'ok',
      stdout: '',
    })

    // Non-spawn error maps to failed.
    mockState.spawnImpl = async () => {
      throw new Error('unexpected boom')
    }
    assert.deepEqual(await spawnOdaiRaw(['triage'], cfg, 5000), {
      outcome: 'failed',
      reason: 'unexpected boom',
    })

    // String errno code maps to skipped.
    mockState.spawnImpl = async () => {
      throw Object.assign(new Error('not found'), { code: 'ENOENT' })
    }
    assert.deepEqual(await spawnOdaiRaw(['triage'], cfg, 5000), {
      outcome: 'skipped',
      reason: 'odai bin not runnable: ENOENT',
    })

    // Exit 69 (ODAI_SKIP_EXIT) maps to skipped with first stderr line or fallback.
    mockState.spawnImpl = async () => {
      throw Object.assign(new Error('skip'), {
        code: 69,
        stdout: '',
        stderr: `\n  ${'x'.repeat(250)}  \nsecond line`,
      })
    }
    assert.deepEqual(await spawnOdaiRaw(['triage'], cfg, 5000), {
      outcome: 'skipped',
      reason: 'x'.repeat(200),
    })

    mockState.spawnImpl = async () => {
      throw Object.assign(new Error('skip'), {
        code: 69,
        stdout: Buffer.from(''),
        stderr: Buffer.from(''),
      })
    }
    assert.deepEqual(await spawnOdaiRaw(['triage'], cfg, 5000), {
      outcome: 'skipped',
      reason: 'no odai backend available',
    })

    // Other non-zero exit maps to failed.
    mockState.spawnImpl = async () => {
      throw Object.assign(new Error('fail'), {
        code: 2,
        stdout: '',
        stderr: 'bad payload',
      })
    }
    assert.deepEqual(await spawnOdaiRaw([], cfg, 5000), {
      outcome: 'failed',
      reason: 'odai run exited 2: bad payload',
    })
  })

  it('parses JSON in spawnOdai and runs single-shot tasks via temp file', async t => {
    const cfg = { bin: '/bin/odai', cwd: tempRoot, timeoutMs: 1000 }

    mockState.spawnImpl = async () => {
      throw Object.assign(new Error('skip'), { code: 69, stderr: 'no engine' })
    }
    assert.deepEqual(await spawnOdai(['commit-msg'], cfg), {
      outcome: 'skipped',
      reason: 'no engine',
    })

    mockState.spawnImpl = async () => ({
      code: 0,
      signal: null,
      stdout: '{bad json',
      stderr: '',
    })
    assert.deepEqual(await spawnOdai([], cfg), {
      outcome: 'failed',
      reason: 'odai run printed unparseable JSON',
    })
    assert.deepEqual(await spawnOdai(['pricing'], cfg), {
      outcome: 'failed',
      reason: 'odai pricing printed unparseable JSON',
    })

    mockState.spawnImpl = async () => ({
      code: 0,
      signal: null,
      stdout: '{"summary":"ok"}',
      stderr: '',
    })
    assert.deepEqual(await runOdai('summarize', 'diff text', cfg), {
      outcome: 'ok',
      value: { summary: 'ok' },
    })
    assert.equal(mockState.strictDeleteCalls.length, 1)

    // Tolerates strictDelete failure in finally.
    mockState.strictDeleteThrows = true
    assert.deepEqual(await runOdai('summarize', 'diff text', cfg), {
      outcome: 'ok',
      value: { summary: 'ok' },
    })

    // Handles mkdtemp failure cleanly without throwing.
    t.mock.method(os, 'tmpdir', () =>
      path.join(tempRoot, 'does-not-exist', 'nested'),
    )
    const errRun = await runOdai('summarize', 'diff text', cfg)
    assert.equal(errRun.outcome, 'failed')
  })

  it('runs batch tasks, parses JSONL, and handles empty/bad/error batches', async t => {
    const cfg = { bin: '/bin/odai', cwd: tempRoot, timeoutMs: 1500 }

    assert.deepEqual(await runOdaiBatch([], cfg), {
      outcome: 'skipped',
      reason: 'empty batch — nothing to run',
    })

    const entries = [
      { id: '1', task: 'classify-deps' as const, input: 'pkg-a' },
      { id: '2', task: 'weekly-update' as const, input: { notes: ['a'] } },
    ]

    mockState.spawnImpl = async () => {
      throw Object.assign(new Error('skip'), { code: 69, stderr: '' })
    }
    assert.deepEqual(await runOdaiBatch(entries, cfg), {
      outcome: 'skipped',
      reason: 'no odai backend available',
    })

    mockState.spawnImpl = async () => ({
      code: 0,
      signal: null,
      stdout:
        '{"id":"1","ok":true,"value":"minor"}\r\n\r\n{"id":"2","ok":false,"error":"timeout"}\n',
      stderr: '',
    })
    mockState.strictDeleteThrows = true
    assert.deepEqual(await runOdaiBatch(entries, cfg), {
      outcome: 'ok',
      lines: [
        { id: '1', ok: true, value: 'minor' },
        { id: '2', ok: false, error: 'timeout' },
      ],
    })
    const lastSpawn = mockState.spawnCalls.at(-1)
    assert.equal(lastSpawn?.options['timeout'], 1500 * 2 + 30_000)

    mockState.spawnImpl = async () => ({
      code: 0,
      signal: null,
      stdout: '{"id":"1","ok":true,"value":1}\n{not-json}\n',
      stderr: '',
    })
    mockState.strictDeleteThrows = false
    assert.deepEqual(await runOdaiBatch(entries, cfg), {
      outcome: 'failed',
      reason: 'odai batch printed an unparseable result line',
    })

    t.mock.method(os, 'tmpdir', () =>
      path.join(tempRoot, 'does-not-exist', 'nested'),
    )
    const errBatch = await runOdaiBatch(entries, cfg)
    assert.equal(errBatch.outcome, 'failed')
  })
})
