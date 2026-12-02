import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { beforeEach, describe, it, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

interface HttpsCallRecord {
  body: string | undefined
  options: {
    headers: Record<string, string>
    host: string
    method: string
    path: string
    port: number
  }
  timeoutMs: number | undefined
}

type HttpsStep =
  | {
      chunks?: Array<string | Buffer>
      kind: 'response'
      statusCode?: number | undefined
    }
  | { error: unknown; kind: 'error' }
  | { kind: 'timeout' }

interface HttpsMockState {
  calls: HttpsCallRecord[]
  queue: HttpsStep[]
}

const HTTPS_MOCK_SYMBOL = Symbol.for(
  'vowen.test.mintAppInstallationToken.httpsMock',
)
const globals = globalThis as Record<symbol, unknown>

const httpsState: HttpsMockState = {
  calls: [],
  queue: [],
}
globals[HTTPS_MOCK_SYMBOL] = httpsState

const httpsMockUrl = `data:text/javascript,${encodeURIComponent(`
import { EventEmitter } from 'node:events'

const sym = Symbol.for('vowen.test.mintAppInstallationToken.httpsMock')

export function request(options, onResponse) {
  const state = globalThis[sym]
  const req = new EventEmitter()
  const chunks = []
  let timeoutMs
  let timeoutCb
  let destroyedErr

  req.setTimeout = (ms, cb) => {
    timeoutMs = ms
    timeoutCb = cb
    return req
  }
  req.destroy = err => {
    destroyedErr = err
    queueMicrotask(() => {
      if (destroyedErr !== undefined) {
        req.emit('error', destroyedErr)
      }
    })
    return req
  }
  req.write = chunk => {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
  }
  req.end = () => {
    const body = chunks.length > 0 ? Buffer.concat(chunks).toString('utf8') : undefined
    state.calls.push({ body, options, timeoutMs })
    const step = state.queue.shift()
    if (!step) {
      queueMicrotask(() => req.emit('error', new Error('Unexpected HTTPS call in test')))
      return
    }
    if (step.kind === 'timeout') {
      queueMicrotask(() => timeoutCb?.())
      return
    }
    if (step.kind === 'error') {
      queueMicrotask(() => req.emit('error', step.error))
      return
    }
    const res = new EventEmitter()
    res.statusCode = step.statusCode
    onResponse(res)
    queueMicrotask(() => {
      for (const piece of step.chunks ?? []) {
        res.emit('data', Buffer.isBuffer(piece) ? piece : Buffer.from(piece))
      }
      res.emit('end')
    })
  }
  return req
}
`)}`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === 'node:https' &&
      context.parentURL?.endsWith(
        '/github-release-ledger-read-app-token/mint-app-installation-token.mjs',
      )
    ) {
      return { shortCircuit: true, url: httpsMockUrl }
    }
    return nextResolve(specifier, context)
  },
})

const MINTER_URL = new URL(
  '../../../../../../../../template/base/universal/.github/actions/vowen/github-release-ledger-read-app-token/mint-app-installation-token.mts',
  import.meta.url,
)
const MINTER_PATH = fileURLToPath(MINTER_URL)

const minter = await import(MINTER_URL.href)
const {
  appCredentialEnvironment,
  appInstallationIdentityOutputs,
  appInstallationPermissionMetadata,
  findMissingAppPermissions,
  formatAppPermissionLabel,
  formatAppPermissionShortfall,
  formatAppTokenMintFailure,
  parsePermissions,
  parseRepositories,
  requestAppInstallationToken,
  runAppInstallationMinter,
} = minter

const { privateKey: TEST_PRIVATE_KEY } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { format: 'pem', type: 'pkcs8' },
  publicKeyEncoding: { format: 'pem', type: 'spki' },
})

class ExitSentinel extends Error {
  readonly code: number | undefined
  constructor(code?: number) {
    super(`process.exit(${String(code)})`)
    this.code = code
  }
}

const envSnapshots = new WeakMap<TestContext, Map<string, string | undefined>>()

function withEnvOverrides(
  t: TestContext,
  overrides: Record<string, string | undefined>,
): void {
  let previous = envSnapshots.get(t)
  if (!previous) {
    previous = new Map<string, string | undefined>()
    envSnapshots.set(t, previous)
    t.after(() => {
      for (const [key, value] of previous!.entries()) {
        if (value === undefined) {
          delete process.env[key]
        } else {
          process.env[key] = value
        }
      }
    })
  }
  for (const key of Object.keys(overrides)) {
    if (!previous.has(key)) {
      previous.set(key, process.env[key])
    }
    const value = overrides[key]
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
}

function stubProcessIoAndExit(t: TestContext): {
  stderr: string[]
  stdout: string[]
} {
  const stderr: string[] = []
  const stdout: string[] = []
  t.mock.method(process, 'exit', (code?: number) => {
    throw new ExitSentinel(code)
  })
  t.mock.method(
    process.stderr,
    'write',
    (chunk: string | Uint8Array): boolean => {
      stderr.push(
        typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'),
      )
      return true
    },
  )
  t.mock.method(
    process.stdout,
    'write',
    (chunk: string | Uint8Array): boolean => {
      stdout.push(
        typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'),
      )
      return true
    },
  )
  return { stderr, stdout }
}

function createTempOutput(t: TestContext): { dir: string; outputPath: string } {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mint-app-token-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const outputPath = path.join(dir, 'github-output.txt')
  return { dir, outputPath }
}

function writeChildHttpsHook(dir: string, stepJson: string): string {
  const hookPath = path.join(dir, 'https-hook.mjs')
  const moduleCode = `
import { EventEmitter } from 'node:events'
const step = ${stepJson}
export function request(options, onResponse) {
  const req = new EventEmitter()
  req.setTimeout = () => req
  req.destroy = err => {
    queueMicrotask(() => req.emit('error', err))
    return req
  }
  req.write = () => {}
  req.end = () => {
    const next = Array.isArray(step) ? step.shift() : step
    if (next.kind === 'error') {
      const err = next.errorType === 'emptyError'
        ? new Error('')
        : next.errorType === 'null'
          ? null
          : next.errorType === 'object'
            ? {}
            : next.errorType === 'emptyString'
              ? ''
              : next.errorType === 'string'
                ? 'plain-failure'
                : new Error('explicit-failure')
      queueMicrotask(() => req.emit('error', err))
      return
    }
    const res = new EventEmitter()
    res.statusCode = next.statusCode
    onResponse(res)
    queueMicrotask(() => {
      res.emit('data', Buffer.from(next.body))
      res.emit('end')
    })
  }
  return req
}
`
  const mockUrl = `data:text/javascript,${encodeURIComponent(moduleCode)}`
  writeFileSync(
    hookPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'node:https' && context.parentURL?.endsWith('/mint-app-installation-token.mjs')) {
      return { shortCircuit: true, url: ${JSON.stringify(mockUrl)} }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )
  return hookPath
}

beforeEach(() => {
  httpsState.calls = []
  httpsState.queue = []
})

describe('mint-app-installation-token.mjs', () => {
  describe('pure helpers', () => {
    it('parsePermissions handles blank, valid, malformed, and non-object inputs', () => {
      assert.equal(parsePermissions(undefined), undefined)
      assert.equal(parsePermissions(''), undefined)
      assert.equal(parsePermissions('   \n\t '), undefined)
      assert.deepEqual(parsePermissions(' {"contents": "read"} '), {
        contents: 'read',
      })
      assert.throws(
        () => parsePermissions('{bad json'),
        /PERMISSIONS is not valid JSON/u,
      )
      for (const bad of ['null', '[]', '123', '"read"', '{}']) {
        assert.throws(
          () => parsePermissions(bad),
          /PERMISSIONS must be a non-empty JSON object/u,
        )
      }
    })

    it('formatAppPermissionLabel formats snake_case scopes', () => {
      assert.equal(formatAppPermissionLabel('pull_requests'), 'Pull requests')
      assert.equal(formatAppPermissionLabel('contents'), 'Contents')
      assert.equal(formatAppPermissionLabel(''), '')
    })

    it('findMissingAppPermissions checks rank and sorts missing scopes', () => {
      assert.deepEqual(findMissingAppPermissions(undefined), [])
      assert.deepEqual(
        findMissingAppPermissions({
          granted: { contents: 'admin', issues: 'write', metadata: 'read' },
          requested: {
            contents: 'write',
            issues: 'read',
            metadata: 'read',
            unknown: 'weird',
          },
        }),
        [],
      )
      assert.deepEqual(
        findMissingAppPermissions({
          granted: { contents: 'read' },
          requested: {
            pull_requests: 'write',
            contents: 'write',
            actions: 'read',
          },
        }),
        [
          { granted: undefined, scope: 'actions', wanted: 'read' },
          { granted: 'read', scope: 'contents', wanted: 'write' },
          { granted: undefined, scope: 'pull_requests', wanted: 'write' },
        ],
      )
    })

    it('formatAppPermissionShortfall renders missing permissions guidance', () => {
      const empty = formatAppPermissionShortfall(undefined)
      assert.match(empty, /does not grant every requested permission/u)

      const formatted = formatAppPermissionShortfall({
        missing: [
          { granted: undefined, scope: 'actions', wanted: 'read' },
          { granted: 'read', scope: 'pull_requests', wanted: 'write' },
        ],
        owner: 'my-org',
        slug: 'my-app',
      })
      assert.match(formatted, /the my-app GitHub App installation on my-org/u)
      assert.match(formatted, /Saw: actions = <not granted>; wanted read\./u)
      assert.match(formatted, /Saw: pull_requests = read; wanted write\./u)
      assert.match(formatted, /Actions -> Read-only/u)
      assert.match(formatted, /Pull requests -> Read and write/u)
    })

    it('formatAppTokenMintFailure covers 5xx, 422, and other HTTP errors', () => {
      const serverErr = formatAppTokenMintFailure({
        installationId: 42,
        owner: 'acme',
        slug: 'vowen-bot',
        status: 503,
      })
      assert.match(serverErr, /HTTP 503/u)
      assert.match(serverErr, /server error/u)

      const unprocessable = formatAppTokenMintFailure({
        installationId: 42,
        owner: 'acme',
        slug: 'vowen-bot',
        status: 422,
      })
      assert.match(unprocessable, /HTTP 422/u)
      assert.match(unprocessable, /requested permissions\/repositories/u)

      const unauthorized = formatAppTokenMintFailure({
        installationId: 42,
        owner: 'acme',
        slug: 'vowen-bot',
        status: 401,
      })
      assert.match(unauthorized, /HTTP 401/u)
      assert.match(unauthorized, /verify the vowen-bot App credentials/u)
    })

    it('parseRepositories parses comma/newline lists and rejects empty inputs', () => {
      assert.throws(() => parseRepositories(undefined), /Saw: a blank value/u)
      assert.throws(() => parseRepositories('   \n '), /Saw: a blank value/u)
      assert.throws(
        () => parseRepositories(' , \n , '),
        /Saw: no repository names/u,
      )
      assert.deepEqual(parseRepositories(' repo-a, repo-b \n repo-c , '), [
        'repo-a',
        'repo-b',
        'repo-c',
      ])
    })

    it('appCredentialEnvironment resolves default, pr, release, and rejects others', () => {
      assert.deepEqual(
        { ...appCredentialEnvironment(undefined) },
        { clientId: 'CLIENT_ID', privateKey: 'APP_PRIVATE_KEY' },
      )
      assert.deepEqual(
        { ...appCredentialEnvironment('pr') },
        {
          clientId: 'VOWEN_PR_CLIENT_ID',
          privateKey: 'VOWEN_PR_APP_PRIVATE_KEY',
        },
      )
      assert.deepEqual(
        { ...appCredentialEnvironment('release') },
        {
          clientId: 'VOWEN_RELEASE_CLIENT_ID',
          privateKey: 'VOWEN_RELEASE_APP_PRIVATE_KEY',
        },
      )
      assert.throws(
        () => appCredentialEnvironment('invalid'),
        /App credential role is invalid/u,
      )
    })

    it('appInstallationIdentityOutputs and appInstallationPermissionMetadata validate fields', () => {
      assert.equal(appInstallationIdentityOutputs(undefined), '')
      assert.equal(appInstallationIdentityOutputs({ app_id: 0, id: 10 }), '')
      assert.equal(appInstallationIdentityOutputs({ app_id: 10, id: -1 }), '')
      assert.equal(appInstallationIdentityOutputs({ app_id: 1.5, id: 10 }), '')
      assert.equal(
        appInstallationIdentityOutputs({ app_id: 10, id: 20 }),
        'app-id=10\ninstallation-id=20\n',
      )

      assert.deepEqual(appInstallationPermissionMetadata(undefined), {
        permissions: {},
        repositoryAccessVerified: false,
        repositorySelection: undefined,
        slug: undefined,
      })

      assert.deepEqual(
        appInstallationPermissionMetadata({
          app_id: 7,
          app_slug: 'BAD SLUG!',
          id: 99,
          permissions: {
            actions: 'read',
            checks: 'invalid',
            contents: 'write',
            metadata: 'admin',
          },
          repository_selection: 'custom',
        }),
        {
          appId: 7,
          installationId: 99,
          permissions: {
            actions: 'read',
            contents: 'write',
            metadata: 'admin',
          },
          repositoryAccessVerified: false,
          repositorySelection: undefined,
          slug: undefined,
        },
      )

      assert.deepEqual(
        appInstallationPermissionMetadata({
          app_id: 7,
          app_slug: 'vowen-release-app',
          id: 99,
          permissions: { contents: 'read' },
          repository_selection: 'selected',
        }),
        {
          appId: 7,
          installationId: 99,
          permissions: { contents: 'read' },
          repositoryAccessVerified: false,
          repositorySelection: 'selected',
          slug: 'vowen-release-app',
        },
      )
    })
  })

  describe('requestAppInstallationToken and gh transport', () => {
    it('retries transient 5xx responses and stops after 3 attempts', async () => {
      const sleeps: number[] = []
      let attempts = 0
      const response = await requestAppInstallationToken({
        body: '{}',
        jwt: 'jwt-1',
        method: 'POST',
        path: '/app/installations/1/access_tokens',
        requestImpl: async () => {
          attempts += 1
          return { body: 'err', status: 502 }
        },
        sleepImpl: async ms => {
          sleeps.push(ms)
        },
      })
      assert.equal(attempts, 3)
      assert.deepEqual(sleeps, [1000, 2000])
      assert.equal(response.status, 502)
    })

    it('uses default gh and sleep implementations for 500 retry then 201 and undefined status', async t => {
      const delays: number[] = []
      t.mock.method(globalThis, 'setTimeout', (fn: () => void, ms?: number) => {
        delays.push(ms ?? 0)
        fn()
        return 0 as unknown as NodeJS.Timeout
      })
      httpsState.queue.push(
        { chunks: ['upstream'], kind: 'response', statusCode: 500 },
        { chunks: ['{"token":"ok"}'], kind: 'response', statusCode: 201 },
        { chunks: [], kind: 'response', statusCode: undefined },
      )

      const first = await requestAppInstallationToken({
        body: '{"repositories":["r1"]}',
        jwt: 'jwt-token',
        method: 'POST',
        path: '/app/installations/5/access_tokens',
      })
      assert.equal(first.status, 201)
      assert.equal(first.body, '{"token":"ok"}')
      assert.deepEqual(delays, [1000])
      assert.equal(httpsState.calls.length, 2)
      assert.equal(
        httpsState.calls[0]?.options.headers['content-type'],
        'application/json',
      )
      assert.equal(httpsState.calls[0]?.body, '{"repositories":["r1"]}')

      const second = await requestAppInstallationToken({
        jwt: 'jwt-token',
        method: 'GET',
        path: '/orgs/acme/installation',
      })
      assert.equal(second.status, 0)
      assert.equal(second.body, '')
      assert.equal(
        httpsState.calls[2]?.options.headers['content-type'],
        undefined,
      )
    })

    it('rejects on request timeout and request error', async () => {
      httpsState.queue.push({ kind: 'timeout' })
      await assert.rejects(
        () =>
          requestAppInstallationToken({
            jwt: 'jwt',
            method: 'GET',
            path: '/orgs/acme/installation',
          }),
        /GET \/orgs\/acme\/installation timed out/u,
      )

      httpsState.queue.push({ error: new Error('ECONNRESET'), kind: 'error' })
      await assert.rejects(
        () =>
          requestAppInstallationToken({
            jwt: 'jwt',
            method: 'POST',
            path: '/app/installations/1/access_tokens',
          }),
        /ECONNRESET/u,
      )
    })
  })

  describe('runAppInstallationMinter', () => {
    it('mints token using default gh transport, masks stdout, and writes GITHUB_OUTPUT', async t => {
      const { outputPath } = createTempOutput(t)
      const { stderr, stdout } = stubProcessIoAndExit(t)
      withEnvOverrides(t, {
        APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
        CLIENT_ID: 'Iv1.12345',
        CREDENTIAL_ROLE: undefined,
        INSPECT_PERMISSIONS: undefined,
        OWNER: 'acme-org',
        PERMISSIONS: '{"contents":"write"}',
        REPOSITORIES: 'repo-one,repo-two',
        GITHUB_OUTPUT: outputPath,
      })

      httpsState.queue.push(
        {
          chunks: [
            JSON.stringify({
              app_id: 77,
              app_slug: 'vowen-bot',
              id: 901,
              permissions: { contents: 'write' },
            }),
          ],
          kind: 'response',
          statusCode: 200,
        },
        {
          chunks: [JSON.stringify({ token: 'ghs_secret_123' })],
          kind: 'response',
          statusCode: 201,
        },
      )

      await runAppInstallationMinter()

      assert.deepEqual(stderr, [])
      assert.deepEqual(stdout, ['::add-mask::ghs_secret_123\n'])
      const output = readFileSync(outputPath, 'utf8')
      assert.equal(
        output,
        'token=ghs_secret_123\napp-id=77\ninstallation-id=901\nslug=vowen-bot\n',
      )
      assert.equal(httpsState.calls.length, 2)
      assert.equal(
        httpsState.calls[0]?.options.path,
        '/orgs/acme-org/installation',
      )
      assert.equal(
        httpsState.calls[1]?.options.path,
        '/app/installations/901/access_tokens',
      )
      assert.deepEqual(JSON.parse(httpsState.calls[1]?.body ?? ''), {
        permissions: { contents: 'write' },
        repositories: ['repo-one', 'repo-two'],
      })
    })

    it('supports CREDENTIAL_ROLE without masking stdout and without permissions/slug', async t => {
      const { outputPath } = createTempOutput(t)
      const { stdout } = stubProcessIoAndExit(t)
      withEnvOverrides(t, {
        CREDENTIAL_ROLE: 'release',
        GITHUB_OUTPUT: outputPath,
        INSPECT_PERMISSIONS: undefined,
        OWNER: 'acme-org',
        PERMISSIONS: undefined,
        REPOSITORIES: 'repo-one',
        VOWEN_RELEASE_APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
        VOWEN_RELEASE_CLIENT_ID: 'Iv1.release',
      })

      httpsState.queue.push({
        chunks: [JSON.stringify({ token: 'ghs_release_tok' })],
        kind: 'response',
        statusCode: 201,
      })

      await runAppInstallationMinter(async () => ({
        body: JSON.stringify({ id: 55 }),
        status: 200,
      }))

      assert.deepEqual(stdout, [])
      assert.equal(readFileSync(outputPath, 'utf8'), 'token=ghs_release_tok\n')
      assert.deepEqual(JSON.parse(httpsState.calls[0]?.body ?? ''), {
        repositories: ['repo-one'],
      })
    })

    it('supports INSPECT_PERMISSIONS=1 mode without minting a token', async t => {
      const { outputPath } = createTempOutput(t)
      stubProcessIoAndExit(t)
      withEnvOverrides(t, {
        APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
        CLIENT_ID: 'Iv1.inspect',
        CREDENTIAL_ROLE: undefined,
        GITHUB_OUTPUT: outputPath,
        INSPECT_PERMISSIONS: '1',
        OWNER: 'acme-org',
        REPOSITORIES: 'repo-one',
      })

      await runAppInstallationMinter(async () => ({
        body: JSON.stringify({
          app_id: 12,
          app_slug: 'vowen-inspect',
          id: 34,
          permissions: { metadata: 'read' },
          repository_selection: 'all',
        }),
        status: 200,
      }))

      assert.deepEqual(JSON.parse(readFileSync(outputPath, 'utf8')), {
        appId: 12,
        installationId: 34,
        permissions: { metadata: 'read' },
        repositoryAccessVerified: false,
        repositorySelection: 'all',
        slug: 'vowen-inspect',
      })
      assert.equal(httpsState.calls.length, 0)
    })

    it('exits with diagnostic or redacted stderr on env, lookup, preflight, and mint failures', async t => {
      const { stderr } = stubProcessIoAndExit(t)

      withEnvOverrides(t, {
        CLIENT_ID: '',
        CREDENTIAL_ROLE: undefined,
        INSPECT_PERMISSIONS: undefined,
      })
      await assert.rejects(() => runAppInstallationMinter(), ExitSentinel)
      assert.match(stderr.join(''), /required env CLIENT_ID is not set/u)

      stderr.length = 0
      withEnvOverrides(t, {
        CREDENTIAL_ROLE: 'pr',
        INSPECT_PERMISSIONS: undefined,
        VOWEN_PR_CLIENT_ID: undefined,
      })
      await assert.rejects(() => runAppInstallationMinter(), ExitSentinel)
      assert.match(stderr.join(''), /protected credential child/u)

      stderr.length = 0
      withEnvOverrides(t, {
        APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
        CLIENT_ID: 'Iv1.err',
        CREDENTIAL_ROLE: undefined,
        INSPECT_PERMISSIONS: '1',
        OWNER: 'acme-org',
        REPOSITORIES: 'repo-one',
      })
      await assert.rejects(
        () =>
          runAppInstallationMinter(async () => ({
            body: 'Not Found',
            status: 404,
          })),
        ExitSentinel,
      )
      assert.match(stderr.join(''), /protected credential child/u)

      stderr.length = 0
      withEnvOverrides(t, {
        APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
        CLIENT_ID: 'Iv1.err',
        CREDENTIAL_ROLE: undefined,
        INSPECT_PERMISSIONS: undefined,
        OWNER: 'acme-org',
        PERMISSIONS: undefined,
        REPOSITORIES: 'repo-one',
      })
      await assert.rejects(
        () =>
          runAppInstallationMinter(async () => ({
            body: 'Forbidden',
            status: 403,
          })),
        ExitSentinel,
      )
      assert.match(stderr.join(''), /installation lookup failed: HTTP 403/u)

      stderr.length = 0
      await assert.rejects(
        () =>
          runAppInstallationMinter(async () => ({
            body: JSON.stringify({ app_slug: 'x' }),
            status: 200,
          })),
        ExitSentinel,
      )
      assert.match(stderr.join(''), /installation lookup returned no id/u)

      stderr.length = 0
      withEnvOverrides(t, {
        PERMISSIONS: '{"contents":"write"}',
      })
      await assert.rejects(
        () =>
          runAppInstallationMinter(async () => ({
            body: JSON.stringify({ id: 10, permissions: { contents: 'read' } }),
            status: 200,
          })),
        ExitSentinel,
      )
      assert.match(stderr.join(''), /the <app> GitHub App installation/u)

      stderr.length = 0
      withEnvOverrides(t, {
        PERMISSIONS: '{"contents":"read"}',
      })
      httpsState.queue.push({
        chunks: ['{"message":"bad"}'],
        kind: 'response',
        statusCode: 422,
      })
      await assert.rejects(
        () =>
          runAppInstallationMinter(async () => ({
            body: JSON.stringify({
              id: 10,
              permissions: { contents: 'read' },
            }),
            status: 200,
          })),
        ExitSentinel,
      )
      assert.match(stderr.join(''), /token mint failed: HTTP 422/u)
      assert.match(stderr.join(''), /Ask the <app> App owner/u)

      stderr.length = 0
      httpsState.queue.push({
        chunks: [JSON.stringify({})],
        kind: 'response',
        statusCode: 201,
      })
      await assert.rejects(
        () =>
          runAppInstallationMinter(async () => ({
            body: JSON.stringify({
              app_slug: 'my-bot',
              id: 10,
              permissions: { contents: 'read' },
            }),
            status: 200,
          })),
        ExitSentinel,
      )
      assert.match(stderr.join(''), /token mint returned no token/u)
    })
  })

  describe('CLI entrypoint', () => {
    it('runs entrypoint end-to-end with mocked HTTPS and covers errorMessage branches', t => {
      const { dir, outputPath } = createTempOutput(t)
      const successHook = writeChildHttpsHook(
        dir,
        JSON.stringify([
          {
            body: JSON.stringify({
              app_id: 1,
              app_slug: 'cli-bot',
              id: 2,
              permissions: { contents: 'read' },
            }),
            kind: 'response',
            statusCode: 200,
          },
          {
            body: JSON.stringify({ token: 'ghs_cli_ok' }),
            kind: 'response',
            statusCode: 201,
          },
        ]),
      )

      const okEnv: NodeJS.ProcessEnv = {
        ...process.env,
        APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
        CLIENT_ID: 'Iv1.cli',
        GITHUB_OUTPUT: outputPath,
        OWNER: 'acme',
        PERMISSIONS: '{"contents":"read"}',
        REPOSITORIES: 'repo-one',
      }
      delete okEnv['CREDENTIAL_ROLE']
      delete okEnv['INSPECT_PERMISSIONS']

      const okRes = spawnSync(
        process.execPath,
        ['--import', successHook, MINTER_PATH],
        {
          encoding: 'utf8',
          env: okEnv,
        },
      )
      assert.equal(okRes.status, 0, okRes.stderr)
      assert.equal(okRes.stdout, '::add-mask::ghs_cli_ok\n')
      assert.match(readFileSync(outputPath, 'utf8'), /token=ghs_cli_ok/u)

      const badRoleRes = spawnSync(process.execPath, [MINTER_PATH], {
        encoding: 'utf8',
        env: {
          ...process.env,
          CREDENTIAL_ROLE: 'unsupported',
        },
      })
      assert.equal(badRoleRes.status, 1)
      assert.match(badRoleRes.stderr, /protected credential child/u)

      const errorCases = [
        { errorType: 'emptyError', expected: 'Unknown error' },
        { errorType: 'null', expected: 'Unknown error' },
        { errorType: 'object', expected: 'Unknown error' },
        { errorType: 'emptyString', expected: 'Unknown error' },
        { errorType: 'string', expected: 'plain-failure' },
      ]
      for (const testCase of errorCases) {
        const errHook = writeChildHttpsHook(
          dir,
          JSON.stringify({ errorType: testCase.errorType, kind: 'error' }),
        )
        const env: NodeJS.ProcessEnv = {
          ...process.env,
          APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
          CLIENT_ID: 'Iv1.cli',
          GITHUB_OUTPUT: outputPath,
          OWNER: 'acme',
          REPOSITORIES: 'repo-one',
        }
        delete env['CREDENTIAL_ROLE']
        delete env['INSPECT_PERMISSIONS']
        const errRes = spawnSync(
          process.execPath,
          ['--import', errHook, MINTER_PATH],
          { encoding: 'utf8', env },
        )
        assert.equal(errRes.status, 1)
        assert.equal(
          errRes.stderr.trim(),
          `[mint-app-token] ${testCase.expected}`,
        )
      }
    })
  })
})
