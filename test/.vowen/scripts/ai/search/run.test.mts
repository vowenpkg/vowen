import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type {
  CodeSearchResult,
  SearchBackend,
} from '../../../../../.vowen/scripts/ai/search/types.mts'

interface RunMockState {
  spawnImpl?:
    | ((
        cmd: string,
        args: readonly string[],
        options: unknown,
      ) => Promise<unknown>)
    | undefined
  verifyImpl?: ((options: unknown) => Promise<unknown>) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.searchRunMocks')
const mockState: RunMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const RUN_PATH = path.join(SCRIPTS_DIR, 'ai/search/run.mts')
const RUN_URL = pathToFileURL(RUN_PATH).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === RUN_URL) {
      if (specifier === '../../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:search-run-child-process' }
      }
      if (specifier === '../balancer/typesafe/client.mts') {
        return { shortCircuit: true, url: 'mock:search-run-typesafe-client' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:search-run-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.searchRunMocks')]
          export async function spawn(cmd, args, options) {
            if (state.spawnImpl) {
              return state.spawnImpl(cmd, args, options)
            }
            return { code: 0, signal: null, stdout: '', stderr: '' }
          }
        `,
      }
    }
    if (url === 'mock:search-run-typesafe-client') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.searchRunMocks')]
          export async function verifyTypeSafeLocalModels(options) {
            if (state.verifyImpl) {
              return state.verifyImpl(options)
            }
            return { ok: true }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { codeSearchCommand, parseCodeSearchArgs } =
  await import('../../../../../.vowen/scripts/ai/search/run.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function stubBackend(): SearchBackend {
  return {
    async search() {
      return []
    },
    async close() {},
  }
}

function makeResult(status: CodeSearchResult['status']): CodeSearchResult {
  return {
    status,
    strategy: 'fallback',
    actions: [],
    evidence: [],
    errors: status === 'ok' ? [] : [status],
    rounds: status === 'error' ? 0 : 1,
  }
}

describe('parseCodeSearchArgs', () => {
  it('parses valid queries, --send, doctor, and doctor --fix', () => {
    assert.deepEqual(
      { ...parseCodeSearchArgs(['find auth']) },
      { allowSend: false, doctor: false, fix: false, query: 'find auth' },
    )
    assert.deepEqual(
      { ...parseCodeSearchArgs(['find auth', '--send']) },
      { allowSend: true, doctor: false, fix: false, query: 'find auth' },
    )
    assert.deepEqual(
      { ...parseCodeSearchArgs(['doctor']) },
      { allowSend: false, doctor: true, fix: false, query: 'doctor' },
    )
    assert.deepEqual(
      { ...parseCodeSearchArgs(['doctor', '--fix']) },
      { allowSend: false, doctor: true, fix: true, query: 'doctor' },
    )
  })

  it('rejects invalid argument counts, oversized or control-char queries, and invalid flag combinations', () => {
    const invalidCases = [
      [],
      ['one', 'two'],
      ['   '],
      ['a'.repeat(2049)],
      ['bad\nquery'],
      ['query', '--fix'],
      ['doctor', '--send'],
    ]
    for (const args of invalidCases) {
      assert.throws(
        () => parseCodeSearchArgs(args),
        /Code search input rejected/,
      )
    }
  })
})

describe('codeSearchCommand', () => {
  it('maps search result statuses to exit codes and closes backend', async () => {
    const cases: Array<[CodeSearchResult['status'], number]> = [
      ['ok', 0],
      ['partial', 0],
      ['error', 1],
      ['timed_out', 124],
      ['aborted', 130],
    ]
    for (const [status, expectedExit] of cases) {
      let closed = false
      const res = await codeSearchCommand(['alpha'], {
        root: '/tmp',
        createBackend: async () => ({
          async search() {
            return []
          },
          async close() {
            closed = true
          },
        }),
        search: async () => makeResult(status),
      })
      assert.equal(closed, true)
      assert.equal(res.exitCode, expectedExit)
      assert.equal(res.data.status, status)
    }
  })

  it('handles pre-aborted, mid-flight aborted, timeout-reason aborted, and non-abort errors', async () => {
    const preAborted = new AbortController()
    preAborted.abort('stop-now')
    const preRes = await codeSearchCommand(['alpha'], {
      signal: preAborted.signal,
    })
    assert.equal(preRes.exitCode, 130)
    assert.equal(preRes.data.status, 'aborted')

    const timeoutAborted = new AbortController()
    timeoutAborted.abort(new DOMException('timed out', 'TimeoutError'))
    const timeoutRes = await codeSearchCommand(['alpha'], {
      signal: timeoutAborted.signal,
    })
    assert.equal(timeoutRes.exitCode, 124)
    assert.equal(timeoutRes.data.status, 'timed_out')

    // Signal aborts right before search resolves -> hits post-search signal.aborted check
    const postSearchAbort = new AbortController()
    const postRes = await codeSearchCommand(['alpha'], {
      root: '/tmp',
      signal: postSearchAbort.signal,
      createBackend: async () => stubBackend(),
      search: async () => {
        postSearchAbort.abort('late-cancel')
        return makeResult('ok')
      },
    })
    assert.equal(postRes.exitCode, 130)
    assert.equal(postRes.data.status, 'aborted')

    // Non-abort error is rethrown
    await assert.rejects(
      () =>
        codeSearchCommand(['alpha'], {
          root: '/tmp',
          createBackend: async () => {
            throw new Error('backend connect failed')
          },
        }),
      /backend connect failed/,
    )
  })

  it('runs doctor diagnostics for healthy, failing, --fix, and aborted cases', async t => {
    t.after(() => {
      mockState.spawnImpl = undefined
      mockState.verifyImpl = undefined
    })

    // 1. Healthy doctor using default verifyTypeSafeLocalModels mock
    const healthy = await codeSearchCommand(['doctor'], {
      root: '/tmp',
      createBackend: async () => stubBackend(),
    })
    assert.equal(healthy.exitCode, 0)
    assert.deepEqual(healthy.data, {
      fffAvailable: true,
      jevAvailable: true,
      fallbackAvailable: true,
      fixes: [],
    })

    // 2. Doctor --fix using default repairFffBackend (spawn) + failing FFF and Jev
    let spawnedArgs: readonly string[] = []
    mockState.spawnImpl = async (_cmd, args) => {
      spawnedArgs = args
      return { code: 0, signal: null, stdout: '', stderr: '' }
    }
    const failing = await codeSearchCommand(['doctor', '--fix'], {
      root: '/tmp',
      createBackend: async () => {
        throw new Error('no fff')
      },
      verifyJudgment: async () => {
        throw new Error('no jev')
      },
    })
    assert.ok(spawnedArgs[0]?.endsWith('setup/fff.mts'))
    assert.equal(failing.exitCode, 1)
    assert.deepEqual(failing.data, {
      fffAvailable: false,
      jevAvailable: false,
      fallbackAvailable: false,
      fixes: [
        'Run pnpm run search:code doctor --fix to install pinned FFF.',
        'Run pnpm run ai-balancer:service refresh to restore Jev.',
      ],
    })

    // 3. Doctor --fix with custom repairBackend that rejects normally
    await assert.rejects(
      () =>
        codeSearchCommand(['doctor', '--fix'], {
          repairBackend: async () => {
            throw new Error('repair failed')
          },
        }),
      /repair failed/,
    )

    // 4. Doctor --fix aborted synchronously inside repairBackend (hits awaitSearchOperation signal.aborted check)
    const repairAbort = new AbortController()
    const abortedRepair = await codeSearchCommand(['doctor', '--fix'], {
      signal: repairAbort.signal,
      repairBackend: () => {
        repairAbort.abort('cancelled-repair')
        return new Promise(() => {})
      },
    })
    assert.equal(abortedRepair.exitCode, 130)

    // 5. Doctor aborted if verifyJudgment is already-aborted or aborts mid-flight
    const verifyAbort = new AbortController()
    const abortedVerify = await codeSearchCommand(['doctor'], {
      signal: verifyAbort.signal,
      createBackend: async () => stubBackend(),
      verifyJudgment: () =>
        new Promise(() => {
          setImmediate(() => verifyAbort.abort('cancelled-verify'))
        }),
    })
    assert.equal(abortedVerify.exitCode, 130)
  })

  it('executes as a standalone CLI entrypoint via registerHooks preload', t => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-search-cli-'))
    t.after(() => {
      rmSync(tempDir, { recursive: true, force: true })
    })

    const preloadPath = path.join(tempDir, 'preload.mjs')
    const fffClientUrl = pathToFileURL(
      path.join(SCRIPTS_DIR, 'mcp/fff/client.mts'),
    ).href
    const controllerUrl = pathToFileURL(
      path.join(SCRIPTS_DIR, 'ai/search/controller.mts'),
    ).href

    writeFileSync(
      preloadPath,
      `
import { registerHooks } from 'node:module'
const targetUrl = ${JSON.stringify(RUN_URL)}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetUrl && specifier === '../../mcp/fff/client.mts') {
      return { shortCircuit: true, url: 'mock:cli-fff-client' }
    }
    if (context.parentURL === targetUrl && specifier === './controller.mts') {
      return { shortCircuit: true, url: 'mock:cli-controller' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:cli-fff-client') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export async function createFffSearchBackend() {
            return { async search() { return [] }, async close() {} }
          }
        \`,
      }
    }
    if (url === 'mock:cli-controller') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export async function runCodeSearch(input) {
            return {
              status: 'ok',
              strategy: 'fallback',
              fallbackReason: 'send-disabled',
              actions: [],
              evidence: [{ path: 'src/a.ts', line: 1, text: input.query }],
              errors: [],
              rounds: 1,
            }
          }
        \`,
      }
    }
    return nextLoad(url, context)
  },
})
void ${JSON.stringify(fffClientUrl)}
void ${JSON.stringify(controllerUrl)}
`,
      'utf8',
    )

    const result = spawnSync(
      process.execPath,
      [
        '--import',
        pathToFileURL(preloadPath).href,
        RUN_PATH,
        'alpha',
        '--json',
      ],
      { encoding: 'utf8' },
    )
    assert.equal(result.status, 0, result.stderr)
    const parsed = JSON.parse(result.stdout) as {
      ok: boolean
      exitCode: number
      data: CodeSearchResult
    }
    assert.equal(parsed.ok, true)
    assert.equal(parsed.exitCode, 0)
    assert.equal(parsed.data.status, 'ok')
    assert.equal(parsed.data.evidence[0]?.text, 'alpha')
  })
})
