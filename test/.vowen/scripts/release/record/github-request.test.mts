import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

interface CaptureCall {
  args: string[]
  cmd: string
  cwd: string
  options: { env?: NodeJS.ProcessEnv | undefined } | undefined
}

interface CaptureResult {
  code: number
  stdout: string
}

interface GithubRequestMockState {
  captureCalls: CaptureCall[]
  captureHandler: (
    cmd: string,
    args: readonly string[],
    cwd: string,
    options?: { env?: NodeJS.ProcessEnv | undefined },
  ) => Promise<CaptureResult> | CaptureResult
  rootPath: string
}

const MOCK_KEY = Symbol.for('vowen.test.releaseRecordGithubRequestMocks')
const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-gh-req-test-'))

const mockState: GithubRequestMockState = {
  captureCalls: [],
  captureHandler: () => ({ code: 0, stdout: '' }),
  rootPath: tempRoot,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:github-request-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseRecordGithubRequestMocks')]
          export const rootPath = state.rootPath
          export async function runCapture(cmd, args, cwd, options) {
            state.captureCalls.push({ cmd, args: [...args], cwd, options })
            return state.captureHandler(cmd, args, cwd, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/release/record/github-request.mts',
      ) &&
      specifier === '../../registry/shared.mts'
    ) {
      return { shortCircuit: true, url: 'mock:github-request-shared' }
    }
    return nextResolve(specifier, context)
  },
})

const {
  parseReleaseRecordResponse,
  releaseRecordList,
  releaseRecordRequest,
  resolveReleaseRecordRepository,
} =
  await import('../../../../../.vowen/scripts/release/record/github-request.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { recursive: true, force: true })
})

function resetMocks(): void {
  mockState.captureCalls.length = 0
  mockState.captureHandler = () => ({ code: 0, stdout: '' })
}

async function withProcessEnv(
  overrides: Record<string, string | undefined>,
  fn: () => Promise<void>,
): Promise<void> {
  const prev = new Map<string, string | undefined>()
  for (const [k, v] of Object.entries(overrides)) {
    prev.set(k, process.env[k])
    if (v === undefined) {
      delete process.env[k]
    } else {
      process.env[k] = v
    }
  }
  try {
    await fn()
  } finally {
    for (const [k, v] of prev) {
      if (v === undefined) {
        delete process.env[k]
      } else {
        process.env[k] = v
      }
    }
  }
}

function httpResponse(status: number, body: string): string {
  return `HTTP/2 ${status}\r\ncontent-type: application/json\r\n\r\n${body}`
}

test('parseReleaseRecordResponse parses 2xx and 404 JSON responses and rejects malformed or error responses', () => {
  assert.deepEqual(
    parseReleaseRecordResponse(
      httpResponse(200, '{"ok":true}'),
      'GET',
      'repos/o/r',
    ),
    { status: 200, data: { ok: true } },
  )
  assert.deepEqual(
    parseReleaseRecordResponse(
      httpResponse(404, '{"message":"Not Found"}'),
      'GET',
      'repos/o/r',
    ),
    { status: 404, data: { message: 'Not Found' } },
  )
  assert.throws(
    () => parseReleaseRecordResponse('not http', 'GET', 'repos/o/r'),
    {
      message:
        'Release record API returned no HTTP response. Read the record before retrying.',
    },
  )
  assert.throws(
    () =>
      parseReleaseRecordResponse(
        httpResponse(200, '{bad json'),
        'GET',
        'repos/o/r',
      ),
    {
      message: 'Release record API returned invalid JSON (HTTP 200).',
    },
  )
  assert.throws(
    () =>
      parseReleaseRecordResponse(
        httpResponse(422, '{"message":"fail"}'),
        'POST',
        'repos/o/r/git/refs',
      ),
    {
      message:
        'Release record API refused POST repos/o/r/git/refs (HTTP 422). No registry mutation is authorized; reconcile the record and retry.',
    },
  )
  assert.throws(
    () =>
      parseReleaseRecordResponse(httpResponse(100, '{}'), 'GET', 'repos/o/r'),
    {
      message:
        'Release record API refused GET repos/o/r (HTTP 100). No registry mutation is authorized; reconcile the record and retry.',
    },
  )
})

test('releaseRecordRequest sends GET without temp input file and maps RELEASE_LEDGER_TOKEN to GH_TOKEN', async () => {
  resetMocks()
  mockState.captureHandler = () => ({
    code: 0,
    stdout: httpResponse(200, '{"id":1}'),
  })

  await withProcessEnv(
    { RELEASE_LEDGER_TOKEN: 'secret-ledger-token', GH_TOKEN: 'old-token' },
    async () => {
      const response = await releaseRecordRequest('repos/owner/repo')
      assert.deepEqual(response, { status: 200, data: { id: 1 } })
    },
  )

  assert.equal(mockState.captureCalls.length, 1)
  const call = mockState.captureCalls[0]!
  assert.equal(call.cmd, 'gh')
  assert.deepEqual(call.args, [
    'api',
    '--hostname',
    'github.com',
    '--include',
    '--method',
    'GET',
    'repos/owner/repo',
  ])
  assert.equal(call.cwd, tempRoot)
  assert.equal(call.options?.env?.['RELEASE_LEDGER_TOKEN'], undefined)
  assert.equal(call.options?.env?.['GH_TOKEN'], 'secret-ledger-token')
})

test('releaseRecordRequest writes body to temp input file, preserves existing GH_TOKEN when unset, and cleans up temp dir on error', async () => {
  resetMocks()
  let capturedInputPath: string | undefined
  let capturedBody: string | undefined

  mockState.captureHandler = (_cmd, args) => {
    const inputIdx = args.indexOf('--input')
    assert.ok(inputIdx >= 0)
    capturedInputPath = args[inputIdx + 1]
    assert.ok(capturedInputPath)
    capturedBody = readFileSync(capturedInputPath, 'utf8')
    return {
      code: 0,
      stdout: httpResponse(201, '{"created":true}'),
    }
  }

  await withProcessEnv(
    { RELEASE_LEDGER_TOKEN: undefined, GH_TOKEN: 'existing-token' },
    async () => {
      const res = await releaseRecordRequest('repos/owner/repo/rulesets', {
        method: 'POST',
        body: { name: 'vowen-release-ledger' },
      })
      assert.deepEqual(res, { status: 201, data: { created: true } })
    },
  )

  assert.equal(capturedBody, JSON.stringify({ name: 'vowen-release-ledger' }))
  assert.ok(capturedInputPath)
  assert.equal(existsSync(path.dirname(capturedInputPath)), false)
  assert.equal(
    mockState.captureCalls[0]!.options?.env?.['GH_TOKEN'],
    'existing-token',
  )

  resetMocks()
  let errorInputDir: string | undefined
  mockState.captureHandler = (_cmd, args) => {
    const inputIdx = args.indexOf('--input')
    errorInputDir = path.dirname(args[inputIdx + 1]!)
    throw new Error('spawn failed')
  }

  await assert.rejects(
    () =>
      releaseRecordRequest('repos/owner/repo/rulesets', {
        method: 'POST',
        body: { x: 1 },
      }),
    { message: 'spawn failed' },
  )
  assert.ok(errorInputDir)
  assert.equal(existsSync(errorInputDir), false)
})

test('releaseRecordList paginates across 100-item pages, handles query parameters, and rejects non-array responses', async () => {
  resetMocks()
  const page1 = Array.from({ length: 100 }, (_, i) => ({ id: i + 1 }))
  const page2 = [{ id: 101 }, { id: 102 }]
  let callIndex = 0
  mockState.captureHandler = () => {
    callIndex += 1
    return {
      code: 0,
      stdout: httpResponse(
        200,
        JSON.stringify(callIndex === 1 ? page1 : page2),
      ),
    }
  }

  const items = await releaseRecordList('repos/owner/repo/rulesets')
  assert.equal(items.length, 102)
  assert.deepEqual(
    mockState.captureCalls[0]!.args.at(-1),
    'repos/owner/repo/rulesets?per_page=100&page=1',
  )
  assert.deepEqual(
    mockState.captureCalls[1]!.args.at(-1),
    'repos/owner/repo/rulesets?per_page=100&page=2',
  )

  resetMocks()
  mockState.captureHandler = () => ({
    code: 0,
    stdout: httpResponse(200, JSON.stringify([{ ok: true }])),
  })
  const queryItems = await releaseRecordList(
    'repos/owner/repo/rulesets?foo=bar',
  )
  assert.deepEqual(queryItems, [{ ok: true }])
  assert.deepEqual(
    mockState.captureCalls[0]!.args.at(-1),
    'repos/owner/repo/rulesets?foo=bar&per_page=100&page=1',
  )

  resetMocks()
  mockState.captureHandler = () => ({
    code: 0,
    stdout: httpResponse(200, JSON.stringify({ not: 'an-array' })),
  })
  await assert.rejects(() => releaseRecordList('repos/owner/repo/rulesets'), {
    name: 'TypeError',
    message: 'Release ledger history or protection listing is invalid.',
  })
})

test('resolveReleaseRecordRepository parses GitHub origin URL and rejects non-zero exit or non-GitHub URLs', async () => {
  resetMocks()
  mockState.captureHandler = () => ({
    code: 0,
    stdout: 'https://github.com/Acme/Vowen.git\n',
  })
  assert.equal(await resolveReleaseRecordRepository(), 'Acme/Vowen')
  assert.deepEqual(mockState.captureCalls[0]!.args, [
    'remote',
    'get-url',
    'origin',
  ])

  resetMocks()
  mockState.captureHandler = () => ({
    code: 1,
    stdout: 'https://github.com/Acme/Vowen.git\n',
  })
  await assert.rejects(() => resolveReleaseRecordRepository(), {
    message: 'Cannot resolve a GitHub release ledger repository from origin.',
  })

  resetMocks()
  mockState.captureHandler = () => ({
    code: 0,
    stdout: 'https://gitlab.com/Acme/Vowen.git\n',
  })
  await assert.rejects(() => resolveReleaseRecordRepository(), {
    message: 'Cannot resolve a GitHub release ledger repository from origin.',
  })
})
