import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { withEnv } from '../../../.vowen/scripts/env/rewire.mts'

type HttpJsonHandler = (
  url: string,
  options?: {
    body?: string | undefined
    headers?: Record<string, string> | undefined
    method?: string | undefined
  },
) => unknown | Promise<unknown>

const HTTP_JSON_MOCK_SYMBOL = Symbol.for('vowen.test.depotCi.httpJson')
const globals = globalThis as Record<symbol, unknown>

const httpMockSource = `
const sym = Symbol.for('vowen.test.depotCi.httpJson')
export async function httpJson(url, options) {
  const handler = globalThis[sym]
  if (typeof handler !== 'function') {
    throw new Error('Unexpected httpJson call without mock handler')
  }
  return await handler(url, options)
}
`
const httpMockUrl = `data:text/javascript,${encodeURIComponent(httpMockSource)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/depot-ci.mts') &&
      specifier === './http-request.mts'
    ) {
      return { shortCircuit: true, url: httpMockUrl }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete globals[HTTP_JSON_MOCK_SYMBOL]
})

const depotCi = await import('../../../.vowen/scripts/depot-ci.mts')

function withHttpMock(handler: HttpJsonHandler): () => void {
  const previous = globals[HTTP_JSON_MOCK_SYMBOL]
  globals[HTTP_JSON_MOCK_SYMBOL] = handler
  return () => {
    if (previous === undefined) {
      delete globals[HTTP_JSON_MOCK_SYMBOL]
    } else {
      globals[HTTP_JSON_MOCK_SYMBOL] = previous
    }
  }
}

test('depotToken resolves explicit token, env token, and throws when unset', async () => {
  assert.equal(
    depotCi.depotToken({ token: 'explicit-token' }),
    'explicit-token',
  )

  await withEnv({ DEPOT_TOKEN: 'env-token' }, () => {
    assert.equal(depotCi.depotToken(), 'env-token')
  })

  await withEnv({ DEPOT_TOKEN: undefined }, () => {
    assert.throws(() => depotCi.depotToken(), /DEPOT_TOKEN is not set/u)
  })
})

test('depotCall and RPC wrappers send Connect-RPC POST requests with bearer auth', async t => {
  const calls: Array<{
    body: string | undefined
    headers: Record<string, string> | undefined
    method: string | undefined
    url: string
  }> = []
  const restore = withHttpMock((url, options) => {
    calls.push({
      body: options?.body,
      headers: options?.headers,
      method: options?.method,
      url,
    })
    return { ok: true }
  })
  t.after(restore)

  await withEnv({ DEPOT_TOKEN: 'secret-env-token' }, async () => {
    assert.deepEqual(await depotCi.depotCall('CustomMethod', { a: 1 }), {
      ok: true,
    })
    await depotCi.listRuns()
    await depotCi.listRuns({
      request: {
        pageSize: 10,
        pageToken: 'page-2',
        pr: '99',
        repo: 'owner/repo',
        sha: 'deadbeef',
        status: ['FAILED'],
        trigger: 'push',
      },
      token: 'override-token',
    })
    await depotCi.getRunStatus('run-1', { token: 'tok-1' })
    await depotCi.getJobSummary('job-2', { token: 'tok-2' })
    await depotCi.getFailureDiagnosis(
      'job-2',
      'FAILURE_DIAGNOSIS_TARGET_TYPE_JOB',
      { token: 'tok-3' },
    )
    await depotCi.listArtifacts(
      { runId: 'run-1', pageSize: 5 },
      { token: 'tok-4' },
    )
    await depotCi.getArtifactDownloadUrl('art-9', { token: 'tok-5' })
  })

  assert.deepEqual(
    calls.map(c => ({
      auth: c.headers?.['Authorization'],
      body: JSON.parse(c.body ?? '{}'),
      method: c.method,
      url: c.url,
    })),
    [
      {
        auth: 'Bearer secret-env-token',
        body: { a: 1 },
        method: 'POST',
        url: 'https://api.depot.dev/depot.ci.v1.CIService/CustomMethod',
      },
      {
        auth: 'Bearer secret-env-token',
        body: {},
        method: 'POST',
        url: 'https://api.depot.dev/depot.ci.v1.CIService/ListRuns',
      },
      {
        auth: 'Bearer override-token',
        body: {
          pageSize: 10,
          pageToken: 'page-2',
          pr: '99',
          repo: 'owner/repo',
          sha: 'deadbeef',
          status: ['FAILED'],
          trigger: 'push',
        },
        method: 'POST',
        url: 'https://api.depot.dev/depot.ci.v1.CIService/ListRuns',
      },
      {
        auth: 'Bearer tok-1',
        body: { runId: 'run-1' },
        method: 'POST',
        url: 'https://api.depot.dev/depot.ci.v1.CIService/GetRunStatus',
      },
      {
        auth: 'Bearer tok-2',
        body: { jobId: 'job-2' },
        method: 'POST',
        url: 'https://api.depot.dev/depot.ci.v1.CIService/GetJobSummary',
      },
      {
        auth: 'Bearer tok-3',
        body: {
          targetId: 'job-2',
          targetType: 'FAILURE_DIAGNOSIS_TARGET_TYPE_JOB',
        },
        method: 'POST',
        url: 'https://api.depot.dev/depot.ci.v1.CIService/GetFailureDiagnosis',
      },
      {
        auth: 'Bearer tok-4',
        body: { pageSize: 5, runId: 'run-1' },
        method: 'POST',
        url: 'https://api.depot.dev/depot.ci.v1.CIService/ListArtifacts',
      },
      {
        auth: 'Bearer tok-5',
        body: { artifactId: 'art-9' },
        method: 'POST',
        url: 'https://api.depot.dev/depot.ci.v1.CIService/GetArtifactDownloadURL',
      },
    ],
  )
})

test('main handles runs, diagnose, missing run-id, and unknown commands', async t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })

  const stdout: string[] = []
  const stderr: string[] = []
  const requests: Array<{ body: unknown; url: string }> = []
  const restoreHttp = withHttpMock((url, options) => {
    requests.push({ body: JSON.parse(options?.body ?? '{}'), url })
    if (url.endsWith('/ListRuns')) {
      return {
        nextPageToken: '',
        runs: [
          {
            createdAt: '2026-01-01T00:00:00Z',
            headSha: '1234567890abcdef',
            ref: 'refs/heads/main',
            repo: 'owner/repo',
            runId: 'run-abc',
            sha: '1234567890abcdef',
            status: 'FAILED',
            trigger: 'pull_request',
          },
        ],
      }
    }
    return { summary: 'test failure' }
  })
  t.after(restoreHttp)

  const writeOut = t.mock.method(
    process.stdout,
    'write',
    (chunk: string | Uint8Array) => {
      stdout.push(String(chunk))
      return true
    },
  )
  const writeErr = t.mock.method(
    process.stderr,
    'write',
    (chunk: string | Uint8Array) => {
      stderr.push(String(chunk))
      return true
    },
  )
  t.after(() => {
    writeOut.mock.restore()
    writeErr.mock.restore()
  })

  await withEnv({ DEPOT_TOKEN: 'main-token' }, async () => {
    process.exitCode = 0
    await depotCi.main([
      'runs',
      '--repo',
      'owner/repo',
      '--status',
      'failed',
      '--sha',
      '12345678',
      '--pr',
      '12',
      '--trigger',
      'pull_request',
      '--ignored',
    ])
    assert.equal(process.exitCode, 0)
    assert.deepEqual(requests[0], {
      body: {
        pr: '12',
        repo: 'owner/repo',
        sha: '12345678',
        status: ['failed'],
        trigger: 'pull_request',
      },
      url: 'https://api.depot.dev/depot.ci.v1.CIService/ListRuns',
    })
    assert.equal(
      stdout[0],
      'FAILED    owner/repo@12345678 pull_request run-abc\n',
    )

    process.exitCode = 0
    await depotCi.main(['diagnose'])
    assert.equal(process.exitCode, 1)
    assert.match(stderr[0] ?? '', /usage: depot-ci\.mts diagnose <run-id>/u)

    process.exitCode = 0
    await depotCi.main(['diagnose', 'run-abc'])
    assert.equal(process.exitCode, 0)
    assert.deepEqual(requests[1], {
      body: {
        targetId: 'run-abc',
        targetType: 'FAILURE_DIAGNOSIS_TARGET_TYPE_RUN',
      },
      url: 'https://api.depot.dev/depot.ci.v1.CIService/GetFailureDiagnosis',
    })
    assert.equal(
      stdout[1],
      `${JSON.stringify({ summary: 'test failure' }, undefined, 2)}\n`,
    )

    process.exitCode = 0
    await depotCi.main(['bogus'])
    assert.equal(process.exitCode, 1)
    assert.match(stderr[1] ?? '', /usage: depot-ci\.mts <runs\|diagnose>/u)
  })
})

test('depot-ci CLI entrypoint supports --help and mocked runs execution', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-depot-ci-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const script = fileURLToPath(
    new URL('../../../.vowen/scripts/depot-ci.mts', import.meta.url),
  )

  const helpResult = spawnSync(process.execPath, [script, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpResult.status, 0, helpResult.stderr)
  assert.match(
    helpResult.stdout,
    /Usage: node \.vowen\/scripts\/depot-ci\.mts <runs\|diagnose>/u,
  )

  const httpMock = path.join(dir, 'http-mock.mjs')
  const preload = path.join(dir, 'preload.mjs')
  writeFileSync(
    httpMock,
    `export async function httpJson(url) {
  if (url.endsWith('/ListRuns')) {
    return {
      nextPageToken: '',
      runs: [
        {
          createdAt: '2026-01-01T00:00:00Z',
          headSha: 'abcdef123456',
          ref: 'refs/heads/main',
          repo: 'org/app',
          runId: 'run-99',
          sha: 'abcdef123456',
          status: 'PASSED',
          trigger: 'push',
        },
      ],
    }
  }
  return {}
}
`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/depot-ci.mts') &&
      specifier === './http-request.mts'
    ) {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(httpMock).href)} }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const runsResult = spawnSync(
    process.execPath,
    ['--import', preload, script, 'runs', '--repo', 'org/app'],
    {
      encoding: 'utf8',
      env: { ...process.env, DEPOT_TOKEN: 'cli-test-token' },
    },
  )
  assert.equal(runsResult.status, 0, runsResult.stderr)
  assert.equal(runsResult.stdout, 'PASSED    org/app@abcdef12 push run-99\n')
})
