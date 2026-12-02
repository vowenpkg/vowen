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

interface AiahMockState {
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

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-aiah-test-'))
const MOCK_KEY = Symbol.for('vowen.aiah.test.mocks')

function createDefaultState(): AiahMockState {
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
const TARGET_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'ai/aiah.mts')).href
const CHILD_PROCESS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/child-process.mts'),
).href
const EXECUTABLE_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'setup/security/lib/executable.mts'),
).href
const STRICT_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'fs/strict.mts')).href
const MOCK_QUERY = '?aiah-mock=1'

const MOCK_MODULES = new Map<string, string>([
  [
    CHILD_PROCESS_URL,
    `
const s = () => globalThis[Symbol.for('vowen.aiah.test.mocks')]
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
const s = () => globalThis[Symbol.for('vowen.aiah.test.mocks')]
export function whichSync() {
  return s().whichResult
}
`,
  ],
  [
    STRICT_URL,
    `
import { rm } from 'node:fs/promises'
const s = () => globalThis[Symbol.for('vowen.aiah.test.mocks')]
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
  AIAH_SKIP_EXIT,
  isAiahLoopbackUrl,
  localAssistEnabled,
  aiahServerAnswers,
  aiahServerUrl,
  resolveAiahBin,
  runAiah,
  runAiahBatch,
  spawnAiah,
  spawnAiahRaw,
} = await import('../../../../.vowen/scripts/ai/aiah.mts')

describe('aiah', () => {
  after(() => {
    rmSync(tempRoot, { recursive: true, force: true })
  })

  beforeEach(() => {
    Object.assign(mockState, createDefaultState())
  })

  it('resolves aiah binary from AIAH_BIN or PATH', () => {
    assert.equal(AIAH_SKIP_EXIT, 69)

    const fakeBin = path.join(tempRoot, 'fake-aiah')
    writeFileSync(fakeBin, '#!/bin/sh\n', 'utf8')

    assert.equal(resolveAiahBin({ AIAH_BIN: fakeBin }), fakeBin)
    assert.equal(
      resolveAiahBin({ AIAH_BIN: path.join(tempRoot, 'missing-aiah') }),
      undefined,
    )

    mockState.whichResult = '/usr/local/bin/aiah'
    assert.equal(resolveAiahBin({}), '/usr/local/bin/aiah')

    mockState.whichResult = null
    assert.equal(resolveAiahBin({}), undefined)

    const prevEnvBin = process.env['AIAH_BIN']
    try {
      delete process.env['AIAH_BIN']
      assert.equal(resolveAiahBin(), undefined)
    } finally {
      if (prevEnvBin !== undefined) {
        process.env['AIAH_BIN'] = prevEnvBin
      }
    }
  })

  it('validates loopback server URLs and resolves default server URL', () => {
    assert.equal(isAiahLoopbackUrl('http://127.0.0.1:8080'), true)
    assert.equal(isAiahLoopbackUrl('http://127.4.5.6:9000'), true)
    assert.equal(isAiahLoopbackUrl('http://localhost:8080'), true)
    assert.equal(isAiahLoopbackUrl('http://sub.localhost:8080'), true)
    assert.equal(isAiahLoopbackUrl('http://[::1]:8080'), true)
    assert.equal(isAiahLoopbackUrl('http://[::ffff:7f00:1]:8080'), true)

    assert.equal(isAiahLoopbackUrl('not a url'), false)
    assert.equal(isAiahLoopbackUrl('https://127.0.0.1:8080'), false)
    assert.equal(isAiahLoopbackUrl('http://user@127.0.0.1:8080'), false)
    assert.equal(isAiahLoopbackUrl('http://:pass@127.0.0.1:8080'), false)
    assert.equal(isAiahLoopbackUrl('http://example.com:8080'), false)
    assert.equal(isAiahLoopbackUrl('http://192.168.1.10:8080'), false)
    assert.equal(isAiahLoopbackUrl('http://[::2]:8080'), false)

    assert.equal(aiahServerUrl({}), 'http://127.0.0.1:8080')
    assert.equal(
      aiahServerUrl({ AIAH_LLAMA_URL: 'http://localhost:11434' }),
      'http://localhost:11434',
    )
    assert.equal(
      aiahServerUrl({ AIAH_LLAMA_URL: 'https://remote.example/v1' }),
      'http://127.0.0.1:8080',
    )

    const prevUrl = process.env['AIAH_LLAMA_URL']
    try {
      delete process.env['AIAH_LLAMA_URL']
      assert.equal(aiahServerUrl(), 'http://127.0.0.1:8080')
    } finally {
      if (prevUrl !== undefined) {
        process.env['AIAH_LLAMA_URL'] = prevUrl
      }
    }
  })

  it('probes loopback server health without real network calls', async t => {
    assert.equal(await aiahServerAnswers('https://example.com'), false)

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
    assert.equal(await aiahServerAnswers('http://127.0.0.1:8080'), true)

    mode = '500'
    assert.equal(await aiahServerAnswers('http://127.0.0.1:8080'), false)

    mode = 'no-status'
    assert.equal(await aiahServerAnswers('http://127.0.0.1:8080'), false)

    mode = 'error'
    assert.equal(await aiahServerAnswers('http://127.0.0.1:8080'), false)

    mode = 'timeout'
    assert.equal(await aiahServerAnswers('http://127.0.0.1:8080'), false)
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

  it('maps spawnAiahRaw exit codes, spawn errors, and non-string streams', async () => {
    const cfg = { bin: '/bin/aiah', cwd: tempRoot, timeoutMs: 2000 }

    mockState.spawnImpl = async () => ({
      code: 0,
      signal: null,
      stdout: '{"ok":true}',
      stderr: '',
    })
    assert.deepEqual(await spawnAiahRaw(['summarize'], cfg, 5000), {
      outcome: 'ok',
      stdout: '{"ok":true}',
    })
    assert.deepEqual(mockState.spawnCalls[0], {
      command: '/bin/aiah',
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
    assert.deepEqual(await spawnAiahRaw([], cfg, 5000), {
      outcome: 'ok',
      stdout: '',
    })

    // Non-spawn error maps to failed.
    mockState.spawnImpl = async () => {
      throw new Error('unexpected boom')
    }
    assert.deepEqual(await spawnAiahRaw(['triage'], cfg, 5000), {
      outcome: 'failed',
      reason: 'unexpected boom',
    })

    // String errno code maps to skipped.
    mockState.spawnImpl = async () => {
      throw Object.assign(new Error('not found'), { code: 'ENOENT' })
    }
    assert.deepEqual(await spawnAiahRaw(['triage'], cfg, 5000), {
      outcome: 'skipped',
      reason: 'aiah bin not runnable: ENOENT',
    })

    // Exit 69 (AIAH_SKIP_EXIT) maps to skipped with first stderr line or fallback.
    mockState.spawnImpl = async () => {
      throw Object.assign(new Error('skip'), {
        code: 69,
        stdout: '',
        stderr: `\n  ${'x'.repeat(250)}  \nsecond line`,
      })
    }
    assert.deepEqual(await spawnAiahRaw(['triage'], cfg, 5000), {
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
    assert.deepEqual(await spawnAiahRaw(['triage'], cfg, 5000), {
      outcome: 'skipped',
      reason: 'no aiah backend available',
    })

    // Other non-zero exit maps to failed.
    mockState.spawnImpl = async () => {
      throw Object.assign(new Error('fail'), {
        code: 2,
        stdout: '',
        stderr: 'bad payload',
      })
    }
    assert.deepEqual(await spawnAiahRaw([], cfg, 5000), {
      outcome: 'failed',
      reason: 'aiah run exited 2: bad payload',
    })
  })

  it('parses JSON in spawnAiah and runs single-shot tasks via temp file', async t => {
    const cfg = { bin: '/bin/aiah', cwd: tempRoot, timeoutMs: 1000 }

    mockState.spawnImpl = async () => {
      throw Object.assign(new Error('skip'), { code: 69, stderr: 'no engine' })
    }
    assert.deepEqual(await spawnAiah(['commit-msg'], cfg), {
      outcome: 'skipped',
      reason: 'no engine',
    })

    mockState.spawnImpl = async () => ({
      code: 0,
      signal: null,
      stdout: '{bad json',
      stderr: '',
    })
    assert.deepEqual(await spawnAiah([], cfg), {
      outcome: 'failed',
      reason: 'aiah run printed unparseable JSON',
    })
    assert.deepEqual(await spawnAiah(['pricing'], cfg), {
      outcome: 'failed',
      reason: 'aiah pricing printed unparseable JSON',
    })

    mockState.spawnImpl = async () => ({
      code: 0,
      signal: null,
      stdout: '{"summary":"ok"}',
      stderr: '',
    })
    assert.deepEqual(await runAiah('summarize', 'diff text', cfg), {
      outcome: 'ok',
      value: { summary: 'ok' },
    })
    assert.equal(mockState.strictDeleteCalls.length, 1)

    // Tolerates strictDelete failure in finally.
    mockState.strictDeleteThrows = true
    assert.deepEqual(await runAiah('summarize', 'diff text', cfg), {
      outcome: 'ok',
      value: { summary: 'ok' },
    })

    // Handles mkdtemp failure cleanly without throwing.
    t.mock.method(os, 'tmpdir', () =>
      path.join(tempRoot, 'does-not-exist', 'nested'),
    )
    const errRun = await runAiah('summarize', 'diff text', cfg)
    assert.equal(errRun.outcome, 'failed')
  })

  it('runs batch tasks, parses JSONL, and handles empty/bad/error batches', async t => {
    const cfg = { bin: '/bin/aiah', cwd: tempRoot, timeoutMs: 1500 }

    assert.deepEqual(await runAiahBatch([], cfg), {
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
    assert.deepEqual(await runAiahBatch(entries, cfg), {
      outcome: 'skipped',
      reason: 'no aiah backend available',
    })

    mockState.spawnImpl = async () => ({
      code: 0,
      signal: null,
      stdout:
        '{"id":"1","ok":true,"value":"minor"}\r\n\r\n{"id":"2","ok":false,"error":"timeout"}\n',
      stderr: '',
    })
    mockState.strictDeleteThrows = true
    assert.deepEqual(await runAiahBatch(entries, cfg), {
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
    assert.deepEqual(await runAiahBatch(entries, cfg), {
      outcome: 'failed',
      reason: 'aiah batch printed an unparseable result line',
    })

    t.mock.method(os, 'tmpdir', () =>
      path.join(tempRoot, 'does-not-exist', 'nested'),
    )
    const errBatch = await runAiahBatch(entries, cfg)
    assert.equal(errBatch.outcome, 'failed')
  })
})
