import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it, mock } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  SCRIPT_META,
  initializeCiFixStore,
  main,
} from '../../../../../../../.vowen/scripts/ci/fix/task/store/init.mts'
import {
  CI_FIX_STORE_BRANCH,
  CI_FIX_STORE_PATH,
  CI_FIX_STORE_POLICY_REVISION,
} from '../../../../../../../.vowen/scripts/ci/fix/task/store/transport.mts'
import type {
  CiFixGithubRuntime,
  CiFixRuntimeRequest,
} from '../../../../../../../.vowen/scripts/ci/fix/task/store/transport.mts'
import type {
  CiFixGithubIdentity,
  CiFixGithubResponse,
} from '../../../../../../../.vowen/scripts/ci/fix/task/store/types.mts'

const VALID_SHA_40 = 'a'.repeat(40)
const VALID_SHA_64 = 'b'.repeat(64)
const REPO = 'octocat/hello-world'
const REPO_ID = 303
const APP_ID = 101
const INSTALLATION_ID = 202

const INIT_SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../../../../.vowen/scripts/ci/fix/task/store/init.mts',
    import.meta.url,
  ),
)
const PATHS_MODULE_URL = pathToFileURL(
  fileURLToPath(
    new URL('../../../../../../../.vowen/scripts/paths.mts', import.meta.url),
  ),
).href

function validSnapshotObject(
  nowMs = 1_700_000_000_000,
): Record<string, unknown> {
  return {
    schemaVersion: 1,
    revision: 1,
    control: {
      mode: 'stopped',
      epoch: 1,
      policyRevision: CI_FIX_STORE_POLICY_REVISION,
      actor: 'store-init',
      updatedAtMs: nowMs,
    },
    tasks: [],
    reservations: [],
    outbox: [],
    operations: [],
  }
}

function base64Snapshot(snapshot = validSnapshotObject()): string {
  return Buffer.from(`${JSON.stringify(snapshot)}\n`, 'utf8').toString('base64')
}

interface FakeRuntimeOptions {
  identity?: CiFixGithubIdentity
  repoMetadata?: Record<string, unknown>
  defaultRef?: Record<string, unknown>
  initializeBranchStatus?: number
  onRequest?: (
    request: CiFixRuntimeRequest,
    callIndex: number,
  ) => CiFixGithubResponse
}

function makeRuntime(options: FakeRuntimeOptions = {}): {
  runtime: CiFixGithubRuntime
  requests: CiFixRuntimeRequest[]
} {
  const requests: CiFixRuntimeRequest[] = []
  const identity: CiFixGithubIdentity = options.identity ?? {
    repository: REPO,
    repositoryId: REPO_ID,
    appId: APP_ID,
    installationId: INSTALLATION_ID,
  }
  const repoMetadata = options.repoMetadata ?? {
    id: REPO_ID,
    full_name: REPO,
    default_branch: 'main',
  }
  const defaultRef = options.defaultRef ?? {
    object: { sha: VALID_SHA_40 },
  }

  const runtime: CiFixGithubRuntime = {
    appId: APP_ID,
    installationId: INSTALLATION_ID,
    repository: REPO,
    storeConfig: repositoryId => ({
      branch: CI_FIX_STORE_BRANCH,
      controllerAppId: APP_ID,
      controllerInstallationId: INSTALLATION_ID,
      path: CI_FIX_STORE_PATH,
      repository: REPO,
      repositoryId,
    }),
    read: async <T,>(endpoint: string): Promise<T> => {
      if (endpoint === `/repos/${REPO}`) {
        return repoMetadata as T
      }
      return defaultRef as T
    },
    transport: {
      identity: async () => identity,
      initializeBranch: async () => ({
        status: options.initializeBranchStatus ?? 201,
        data: {},
      }),
      request: async request => {
        requests.push(request)
        if (options.onRequest) {
          return options.onRequest(request, requests.length)
        }
        if (
          request.method === 'GET' &&
          request.endpoint.includes('/git/ref/')
        ) {
          return { status: 200, data: { object: { sha: VALID_SHA_40 } } }
        }
        if (request.method === 'GET') {
          return { status: 404, data: {} }
        }
        return { status: 201, data: {} }
      },
    },
  }
  return { runtime, requests }
}

describe('initializeCiFixStore', () => {
  it('validates initialization time', async () => {
    const { runtime } = makeRuntime()
    for (const badNow of [-1, 1.5, Number.NaN]) {
      await assert.rejects(
        () => initializeCiFixStore(runtime, { nowMs: badNow }),
        {
          name: 'TypeError',
          message: 'CI fix store initialization time is invalid',
        },
      )
    }
  })

  it('rejects mismatched app identity and repository metadata', async () => {
    const badIdentities: CiFixGithubIdentity[] = [
      {
        repository: 'other/repo',
        repositoryId: REPO_ID,
        appId: APP_ID,
        installationId: INSTALLATION_ID,
      },
      {
        repository: REPO,
        repositoryId: REPO_ID,
        appId: 999,
        installationId: INSTALLATION_ID,
      },
      {
        repository: REPO,
        repositoryId: REPO_ID,
        appId: APP_ID,
        installationId: 999,
      },
      {
        repository: REPO,
        repositoryId: 0,
        appId: APP_ID,
        installationId: INSTALLATION_ID,
      },
    ]
    for (const identity of badIdentities) {
      const { runtime } = makeRuntime({ identity })
      await assert.rejects(() => initializeCiFixStore(runtime), {
        message: /Where: App identity/,
      })
    }

    const badRepos: Array<Record<string, unknown>> = [
      { id: 999, full_name: REPO, default_branch: 'main' },
      { id: REPO_ID, full_name: 'other/repo', default_branch: 'main' },
      { id: REPO_ID, full_name: REPO, default_branch: 123 },
      { id: REPO_ID, full_name: REPO, default_branch: '' },
    ]
    for (const repoMetadata of badRepos) {
      const { runtime } = makeRuntime({ repoMetadata })
      await assert.rejects(() => initializeCiFixStore(runtime), {
        message: /Where: repository metadata/,
      })
    }

    const badRefs: Array<Record<string, unknown>> = [
      { object: null },
      { object: { sha: 'not-a-sha' } },
    ]
    for (const defaultRef of badRefs) {
      const { runtime } = makeRuntime({ defaultRef })
      await assert.rejects(() => initializeCiFixStore(runtime), {
        message: /Where: default branch ref/,
      })
    }
  })

  it('creates missing store branch and store snapshot on fresh repository', async () => {
    let refCalls = 0
    const { runtime, requests } = makeRuntime({
      identity: {
        repository: 'Octocat/Hello-World',
        repositoryId: REPO_ID,
        appId: APP_ID,
        installationId: INSTALLATION_ID,
      },
      defaultRef: { object: { sha: VALID_SHA_64 } },
      initializeBranchStatus: 201,
      onRequest: request => {
        if (
          request.method === 'GET' &&
          request.endpoint.includes('/git/ref/')
        ) {
          refCalls += 1
          return refCalls === 1
            ? { status: 404, data: {} }
            : { status: 200, data: { object: { sha: VALID_SHA_64 } } }
        }
        if (request.method === 'GET') {
          return { status: 404, data: {} }
        }
        return { status: 201, data: {} }
      },
    })

    const result = await initializeCiFixStore(runtime, {
      nowMs: 1_700_000_000_000,
    })
    assert.deepEqual(result, { status: 'created', repositoryId: REPO_ID })
    assert.equal(requests.length, 4)
    const putBody = requests[3]?.body as { branch: string; content: string }
    assert.equal(putBody.branch, CI_FIX_STORE_BRANCH)
    const decoded = JSON.parse(
      Buffer.from(putBody.content, 'base64').toString('utf8'),
    ) as Record<string, unknown>
    assert.equal(decoded['schemaVersion'], 1)
  })

  it('handles branch creation race (422) and PUT 200 responses', async () => {
    let refCalls = 0
    const { runtime } = makeRuntime({
      initializeBranchStatus: 422,
      onRequest: request => {
        if (
          request.method === 'GET' &&
          request.endpoint.includes('/git/ref/')
        ) {
          refCalls += 1
          return refCalls === 1
            ? { status: 404, data: {} }
            : { status: 200, data: {} }
        }
        if (request.method === 'GET') {
          return { status: 404, data: {} }
        }
        return { status: 200, data: {} }
      },
    })

    const result = await initializeCiFixStore(runtime)
    assert.deepEqual(result, { status: 'created', repositoryId: REPO_ID })
  })

  it('throws on branch creation and branch read failures', async () => {
    const { runtime: createErr } = makeRuntime({
      initializeBranchStatus: 500,
      onRequest: () => ({ status: 404, data: {} }),
    })
    await assert.rejects(() => initializeCiFixStore(createErr), {
      message: /Where: create store branch\. Saw: GitHub returned HTTP 500/,
    })

    const { runtime: readErr } = makeRuntime({
      onRequest: () => ({ status: 500, data: {} }),
    })
    await assert.rejects(() => initializeCiFixStore(readErr), {
      message: /Where: read store branch\. Saw: GitHub returned HTTP 500/,
    })
  })

  it('preserves and validates an existing store file', async () => {
    const encoded = base64Snapshot()
    const formattedEncoded = `${encoded.slice(0, 12)}\n${encoded.slice(12)}`
    const { runtime } = makeRuntime({
      onRequest: request => {
        if (
          request.method === 'GET' &&
          request.endpoint.includes('/git/ref/')
        ) {
          return { status: 200, data: {} }
        }
        return {
          status: 200,
          data: { encoding: 'base64', content: formattedEncoded },
        }
      },
    })

    const result = await initializeCiFixStore(runtime)
    assert.deepEqual(result, { status: 'exists', repositoryId: REPO_ID })

    const { runtime: wrongEncoding } = makeRuntime({
      onRequest: request => {
        if (
          request.method === 'GET' &&
          request.endpoint.includes('/git/ref/')
        ) {
          return { status: 200, data: {} }
        }
        return { status: 200, data: { encoding: 'utf8', content: 'abc' } }
      },
    })
    await assert.rejects(() => initializeCiFixStore(wrongEncoding), {
      message: /unsupported content encoding/,
    })

    const { runtime: badEncoding } = makeRuntime({
      onRequest: request => {
        if (
          request.method === 'GET' &&
          request.endpoint.includes('/git/ref/')
        ) {
          return { status: 200, data: {} }
        }
        return { status: 200, data: null }
      },
    })
    await assert.rejects(() => initializeCiFixStore(badEncoding), {
      message: /unsupported content encoding/,
    })

    const oversized = Buffer.alloc(256 * 1024 + 1, 97).toString('base64')
    const { runtime: tooLarge } = makeRuntime({
      onRequest: request => {
        if (
          request.method === 'GET' &&
          request.endpoint.includes('/git/ref/')
        ) {
          return { status: 200, data: {} }
        }
        return { status: 200, data: { encoding: 'base64', content: oversized } }
      },
    })
    await assert.rejects(() => initializeCiFixStore(tooLarge), {
      message: /snapshot exceeds the bounded size/,
    })

    const { runtime: readFileErr } = makeRuntime({
      onRequest: request => {
        if (
          request.method === 'GET' &&
          request.endpoint.includes('/git/ref/')
        ) {
          return { status: 200, data: {} }
        }
        return { status: 500, data: {} }
      },
    })
    await assert.rejects(() => initializeCiFixStore(readFileErr), {
      message: /Where: read store file\. Saw: GitHub returned HTTP 500/,
    })
  })

  it('handles PUT races (409/422) and PUT failures', async () => {
    let contentGets = 0
    const { runtime: racedOk } = makeRuntime({
      onRequest: request => {
        if (
          request.method === 'GET' &&
          request.endpoint.includes('/git/ref/')
        ) {
          return { status: 200, data: {} }
        }
        if (request.method === 'GET') {
          contentGets += 1
          return contentGets === 1
            ? { status: 404, data: {} }
            : {
                status: 200,
                data: { encoding: 'base64', content: base64Snapshot() },
              }
        }
        return { status: 409, data: {} }
      },
    })
    assert.deepEqual(await initializeCiFixStore(racedOk), {
      status: 'exists',
      repositoryId: REPO_ID,
    })

    const { runtime: racedFail } = makeRuntime({
      onRequest: request => {
        if (
          request.method === 'GET' &&
          request.endpoint.includes('/git/ref/')
        ) {
          return { status: 200, data: {} }
        }
        if (request.method === 'GET') {
          return { status: 404, data: {} }
        }
        return { status: 422, data: {} }
      },
    })
    await assert.rejects(() => initializeCiFixStore(racedFail), {
      message: /Where: create store file\. Saw: GitHub returned HTTP 422/,
    })
  })

  it('guards against an oversized generated snapshot', async t => {
    const byteLengthMock = mock.method(
      Buffer,
      'byteLength',
      () => 256 * 1024 + 1,
    )
    t.after(() => byteLengthMock.mock.restore())

    const { runtime } = makeRuntime()
    await assert.rejects(() => initializeCiFixStore(runtime), {
      message: 'CI fix store initializer produced an oversized snapshot',
    })
  })
})

describe('main and CLI entrypoint', () => {
  it('returns initialization result from main() and validates flags', async () => {
    const { runtime } = makeRuntime()
    const result = await main({ argv: ['--json'], runtime })
    assert.deepEqual(result, {
      exitCode: 0,
      data: {
        initialization: { status: 'created', repositoryId: REPO_ID },
        storeBranch: CI_FIX_STORE_BRANCH,
        storePath: CI_FIX_STORE_PATH,
      },
    })
    assert.equal(SCRIPT_META.json, 'result')

    await assert.rejects(() => main({ argv: ['--unknown'], runtime }))
  })

  it('runs the CLI entrypoint for --describe --json and mocked main() execution', t => {
    const describeRes = spawnSync(
      process.execPath,
      [INIT_SCRIPT_PATH, '--describe', '--json'],
      { encoding: 'utf8' },
    )
    assert.equal(describeRes.status, 0, describeRes.stderr)
    const manifest = JSON.parse(describeRes.stdout) as {
      description?: string
      name?: string
    }
    assert.equal(manifest.name, 'init.mts')
    assert.equal(manifest.description, SCRIPT_META.describe)

    const dir = mkdtempSync(path.join(os.tmpdir(), 'ci-fix-store-init-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const preloadPath = path.join(dir, 'preload.mjs')
    const snapshotContent = base64Snapshot()
    writeFileSync(
      preloadPath,
      `
import { registerHooks } from 'node:module'

registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context)
    if (resolved.url === ${JSON.stringify(PATHS_MODULE_URL)}) {
      return { shortCircuit: true, url: 'mock:init-cli-paths' }
    }
    return resolved
  },
  load(url, context, nextLoad) {
    if (url === 'mock:init-cli-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export function loadVowenConfig() {
            return {
              location: { path: '/tmp/vowen.json' },
              value: {
                github: {
                  ciFix: {
                    mode: 'observe',
                    repositoryId: ${REPO_ID},
                    controllerAppId: ${APP_ID},
                    controllerInstallationId: ${INSTALLATION_ID},
                  },
                },
              },
            }
          }
        \`,
      }
    }
    return nextLoad(url, context)
  },
})

globalThis.fetch = async input => {
  const url = String(input)
  if (url.endsWith('/repos/${REPO}')) {
    return new Response(
      JSON.stringify({ id: ${REPO_ID}, full_name: '${REPO}', default_branch: 'main' }),
      { status: 200 },
    )
  }
  if (url.endsWith('/git/ref/heads/main')) {
    return new Response(
      JSON.stringify({ object: { sha: '${VALID_SHA_40}' } }),
      { status: 200 },
    )
  }
  if (url.includes('/git/ref/heads/${CI_FIX_STORE_BRANCH}')) {
    return new Response(
      JSON.stringify({ ref: 'refs/heads/${CI_FIX_STORE_BRANCH}', object: { sha: '${VALID_SHA_40}' } }),
      { status: 200 },
    )
  }
  return new Response(
    JSON.stringify({ encoding: 'base64', content: '${snapshotContent}' }),
    { status: 200 },
  )
}
`,
    )

    const runRes = spawnSync(
      process.execPath,
      ['--import', pathToFileURL(preloadPath).href, INIT_SCRIPT_PATH, '--json'],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          GITHUB_REPOSITORY: REPO,
          CI_FIX_STORE_APP_ID: String(APP_ID),
          CI_FIX_STORE_TOKEN: 'app-token',
          CI_FIX_STORE_INSTALLATION_ID: String(INSTALLATION_ID),
          GITHUB_TOKEN: 'read-token',
        },
      },
    )
    assert.equal(runRes.status, 0, runRes.stderr)
    const parsed = JSON.parse(runRes.stdout) as {
      ok: boolean
      exitCode: number
      data: {
        initialization: { status: string; repositoryId: number }
        storeBranch: string
        storePath: string
      }
    }
    assert.deepEqual(parsed, {
      ok: true,
      exitCode: 0,
      data: {
        initialization: { status: 'exists', repositoryId: REPO_ID },
        storeBranch: CI_FIX_STORE_BRANCH,
        storePath: CI_FIX_STORE_PATH,
      },
    })
  })
})
