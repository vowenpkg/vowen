import assert from 'node:assert/strict'
import { createVerify, generateKeyPairSync } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'

const TARGET_PATH = fileURLToPath(
  new URL(
    '../../../../../../../../template/base/universal/.github/actions/vowen/github-payload-app-token/mint-app-installation-token.mts',
    import.meta.url,
  ),
)
const TARGET_URL = pathToFileURL(TARGET_PATH).href

const MOCK_HTTPS_KEY = Symbol.for(
  'vowen.test.githubPayloadAppToken.httpsRequest',
)
const MOCK_PROCESS_KEY = Symbol.for(
  'vowen.test.githubPayloadAppToken.processState',
)

interface MockRequestOptions {
  headers: Record<string, string>
  host: string
  method: string
  path: string
  port: number
}

interface MockResponseSpec {
  chunks?: string[]
  statusCode?: number | undefined
}

type HttpsRequestHandler = (
  options: MockRequestOptions,
  callback: (res: EventEmitter & { statusCode?: number | undefined }) => void,
) => EventEmitter & {
  destroy: (err?: Error) => void
  end: () => void
  setTimeout: (ms: number, cb: () => void) => void
  write: (chunk: string) => void
}

interface MockProcessState {
  argv?: string[]
  env?: Record<string, string | undefined>
  exit?: (code?: number) => never
  stderrWrite?: (chunk: string | Uint8Array) => boolean
  stdoutWrite?: (chunk: string | Uint8Array) => boolean
}

const mockGlobal = globalThis as Record<PropertyKey, unknown>

registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:github-payload-app-token-https') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function request(options, callback) {
            const fn = globalThis[Symbol.for('vowen.test.githubPayloadAppToken.httpsRequest')]
            if (!fn) {
              throw new Error('Unexpected real https.request call in test')
            }
            return fn(options, callback)
          }
        `,
      }
    }
    if (url === 'mock:github-payload-app-token-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import realProcess from 'node:process'
          const stateKey = Symbol.for('vowen.test.githubPayloadAppToken.processState')
          const proxy = {
            get argv() {
              return globalThis[stateKey]?.argv ?? realProcess.argv
            },
            get env() {
              return globalThis[stateKey]?.env ?? realProcess.env
            },
            exit(code) {
              const fn = globalThis[stateKey]?.exit
              if (fn) {
                return fn(code)
              }
              return realProcess.exit(code)
            },
            stderr: {
              write(chunk) {
                const fn = globalThis[stateKey]?.stderrWrite
                if (fn) {
                  return fn(chunk)
                }
                return realProcess.stderr.write(chunk)
              },
            },
            stdout: {
              write(chunk) {
                const fn = globalThis[stateKey]?.stdoutWrite
                if (fn) {
                  return fn(chunk)
                }
                return realProcess.stdout.write(chunk)
              },
            },
          }
          export default proxy
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(TARGET_URL)) {
      if (specifier === 'node:https') {
        return {
          shortCircuit: true,
          url: 'mock:github-payload-app-token-https',
        }
      }
      if (specifier === 'node:process') {
        return {
          shortCircuit: true,
          url: 'mock:github-payload-app-token-process',
        }
      }
    }
    return nextResolve(specifier, context)
  },
})

interface MintModule {
  appCredentialEnvironment: (role?: string) => {
    clientId: string
    privateKey: string
  }
  appInstallationIdentityOutputs: (installation?: {
    app_id?: unknown
    id?: unknown
  }) => string
  appInstallationPermissionMetadata: (installation?: {
    app_id?: unknown
    app_slug?: unknown
    id?: unknown
    permissions?: Record<string, unknown>
    repository_selection?: unknown
  }) => {
    appId?: number
    installationId?: number
    permissions: Record<string, string>
    repositoryAccessVerified: boolean
    repositorySelection: string | undefined
    slug: string | undefined
  }
  findMissingAppPermissions: (config?: {
    granted?: Record<string, string>
    requested?: Record<string, string>
  }) => Array<{ granted: string | undefined; scope: string; wanted: string }>
  formatAppPermissionLabel: (scope: string) => string
  formatAppPermissionShortfall: (config?: {
    missing?: Array<{
      granted?: string | undefined
      scope: string
      wanted: string
    }>
    owner?: string
    slug?: string
  }) => string
  formatAppTokenMintFailure: (config: {
    installationId: number
    owner: string
    slug: string
    status: number
  }) => string
  parsePermissions: (rawInput?: string) => Record<string, string> | undefined
  parseRepositories: (rawInput?: string) => string[]
  requestAppInstallationToken: (config: {
    body?: string
    jwt: string
    method: string
    path: string
    requestImpl?: (
      method: string,
      path: string,
      jwt: string,
      body?: string,
    ) => Promise<{ body: string; status: number }>
    sleepImpl?: (ms: number) => Promise<void>
  }) => Promise<{ body: string; status: number }>
  runAppInstallationMinter: (
    api?: (
      method: string,
      path: string,
      jwt: string,
      body?: string,
    ) => Promise<{ body: string; status: number }>,
  ) => Promise<void>
}

const mintMod = (await import(TARGET_URL)) as MintModule

const TEST_KEYS = generateKeyPairSync('rsa', { modulusLength: 2048 })
const TEST_PRIVATE_PEM = TEST_KEYS.privateKey
  .export({ format: 'pem', type: 'pkcs8' })
  .toString()
const TEST_PUBLIC_PEM = TEST_KEYS.publicKey
  .export({ format: 'pem', type: 'spki' })
  .toString()

class ExitError extends Error {
  readonly code: number

  constructor(code: number) {
    super(`process.exit(${code})`)
    this.code = code
  }
}

function setupRunEnv(
  t: test.TestContext,
  overrides: Record<string, string | undefined>,
): {
  outputFile: string
  stderr: string[]
  stdout: string[]
} {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-app-token-'))
  const outputFile = path.join(dir, 'github-output.txt')
  const stdout: string[] = []
  const stderr: string[] = []
  const env: Record<string, string | undefined> = {
    GITHUB_OUTPUT: outputFile,
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value !== undefined) {
      env[key] = value
    }
  }

  const state: MockProcessState = {
    env,
    exit(code?: number): never {
      throw new ExitError(code ?? 0)
    },
    stderrWrite(chunk: string | Uint8Array): boolean {
      stderr.push(String(chunk))
      return true
    },
    stdoutWrite(chunk: string | Uint8Array): boolean {
      stdout.push(String(chunk))
      return true
    },
  }
  mockGlobal[MOCK_PROCESS_KEY] = state

  t.after(() => {
    delete mockGlobal[MOCK_HTTPS_KEY]
    delete mockGlobal[MOCK_PROCESS_KEY]
    rmSync(dir, { force: true, recursive: true })
  })

  return { outputFile, stderr, stdout }
}

function createHttpsResponder(
  responder: (
    options: MockRequestOptions,
    writtenBody: string | undefined,
  ) => MockResponseSpec | { error: Error } | { timeout: true },
): {
  calls: Array<{ body: string | undefined; options: MockRequestOptions }>
} {
  const calls: Array<{
    body: string | undefined
    options: MockRequestOptions
  }> = []
  const handler: HttpsRequestHandler = (options, callback) => {
    const req = new EventEmitter() as EventEmitter & {
      destroy: (err?: Error) => void
      end: () => void
      setTimeout: (ms: number, cb: () => void) => void
      write: (chunk: string) => void
    }
    let writtenBody: string | undefined
    let timeoutCb: (() => void) | undefined

    req.write = (chunk: string) => {
      writtenBody = (writtenBody ?? '') + chunk
    }
    req.setTimeout = (_ms: number, cb: () => void) => {
      timeoutCb = cb
    }
    req.destroy = (err?: Error) => {
      if (err) {
        queueMicrotask(() => req.emit('error', err))
      }
    }
    req.end = () => {
      calls.push({ body: writtenBody, options })
      const outcome = responder(options, writtenBody)
      if ('timeout' in outcome) {
        queueMicrotask(() => timeoutCb?.())
        return
      }
      if ('error' in outcome) {
        queueMicrotask(() => req.emit('error', outcome.error))
        return
      }
      const res = new EventEmitter() as EventEmitter & {
        statusCode?: number | undefined
      }
      res.statusCode = outcome.statusCode
      queueMicrotask(() => {
        callback(res)
        for (const chunk of outcome.chunks ?? []) {
          res.emit('data', Buffer.from(chunk))
        }
        res.emit('end')
      })
    }
    return req
  }
  mockGlobal[MOCK_HTTPS_KEY] = handler
  return { calls }
}

test('parsePermissions parses non-empty JSON objects and rejects invalid inputs', () => {
  assert.equal(mintMod.parsePermissions(), undefined)
  assert.equal(mintMod.parsePermissions('   \n '), undefined)
  assert.deepEqual(mintMod.parsePermissions('{"contents":"write"}'), {
    contents: 'write',
  })

  assert.throws(
    () => mintMod.parsePermissions('{bad-json'),
    /PERMISSIONS is not valid JSON/,
  )
  for (const invalid of ['null', '[]', '"read"', '42', '{}']) {
    assert.throws(
      () => mintMod.parsePermissions(invalid),
      /PERMISSIONS must be a non-empty JSON object/,
    )
  }
})

test('parseRepositories splits comma and newline separated names and rejects blank inputs', () => {
  assert.throws(() => mintMod.parseRepositories(), /Saw: a blank value/)
  assert.throws(() => mintMod.parseRepositories('  \t '), /Saw: a blank value/)
  assert.throws(
    () => mintMod.parseRepositories(', ,\n ,'),
    /Saw: no repository names/,
  )
  assert.deepEqual(
    mintMod.parseRepositories('repo-one, repo-two\n repo-three , '),
    ['repo-one', 'repo-two', 'repo-three'],
  )
})

test('formatAppPermissionLabel formats snake_case scopes for UI display', () => {
  assert.equal(mintMod.formatAppPermissionLabel('contents'), 'Contents')
  assert.equal(
    mintMod.formatAppPermissionLabel('pull_requests'),
    'Pull requests',
  )
  assert.equal(
    mintMod.formatAppPermissionLabel('security_events'),
    'Security events',
  )
})

test('findMissingAppPermissions compares requested vs granted permission ranks', () => {
  assert.deepEqual(mintMod.findMissingAppPermissions(), [])
  assert.deepEqual(
    mintMod.findMissingAppPermissions({
      granted: { contents: 'admin', issues: 'write', metadata: 'read' },
      requested: { contents: 'write', issues: 'read', metadata: 'read' },
    }),
    [],
  )
  assert.deepEqual(
    mintMod.findMissingAppPermissions({
      granted: { contents: 'read', unknown_have: 'bogus' },
      requested: {
        actions: 'read',
        contents: 'write',
        unknown_both: 'bogus',
        unknown_have: 'admin',
      },
    }),
    [
      { granted: undefined, scope: 'actions', wanted: 'read' },
      { granted: 'read', scope: 'contents', wanted: 'write' },
      { granted: 'bogus', scope: 'unknown_have', wanted: 'admin' },
    ],
  )
})

test('formatAppPermissionShortfall formats guidance for missing permissions', () => {
  const emptyText = mintMod.formatAppPermissionShortfall()
  assert.match(emptyText, /the  GitHub App installation on  does not grant/)

  const text = mintMod.formatAppPermissionShortfall({
    missing: [
      { granted: undefined, scope: 'metadata', wanted: 'read' },
      { granted: 'read', scope: 'pull_requests', wanted: 'write' },
    ],
    owner: 'acme',
    slug: 'vowen-bot',
  })
  assert.match(text, /vowen-bot GitHub App installation on acme/)
  assert.match(text, /Saw: metadata = <not granted>; wanted read\./)
  assert.match(text, /Saw: pull_requests = read; wanted write\./)
  assert.match(text, /Metadata -> Read-only/)
  assert.match(text, /Pull requests -> Read and write/)
})

test('formatAppTokenMintFailure formats 5xx, 422, and other HTTP errors', () => {
  const serverErr = mintMod.formatAppTokenMintFailure({
    installationId: 42,
    owner: 'acme',
    slug: 'vowen-bot',
    status: 503,
  })
  assert.match(serverErr, /HTTP 503/)
  assert.match(serverErr, /GitHub returned a server error/)

  const unprocessable = mintMod.formatAppTokenMintFailure({
    installationId: 42,
    owner: 'acme',
    slug: 'vowen-bot',
    status: 422,
  })
  assert.match(unprocessable, /HTTP 422/)
  assert.match(unprocessable, /rejected the requested repositories/)

  const forbidden = mintMod.formatAppTokenMintFailure({
    installationId: 42,
    owner: 'acme',
    slug: 'vowen-bot',
    status: 403,
  })
  assert.match(forbidden, /HTTP 403/)
  assert.match(forbidden, /verify the vowen-bot App credentials/)
})

test('appCredentialEnvironment resolves default, pr, release, and invalid roles', () => {
  const baseEnv = mintMod.appCredentialEnvironment()
  assert.equal(Object.getPrototypeOf(baseEnv), null)
  assert.deepEqual(
    { ...baseEnv },
    { clientId: 'CLIENT_ID', privateKey: 'APP_PRIVATE_KEY' },
  )

  assert.deepEqual(
    { ...mintMod.appCredentialEnvironment('pr') },
    { clientId: 'VOWEN_PR_CLIENT_ID', privateKey: 'VOWEN_PR_APP_PRIVATE_KEY' },
  )
  assert.deepEqual(
    { ...mintMod.appCredentialEnvironment('release') },
    {
      clientId: 'VOWEN_RELEASE_CLIENT_ID',
      privateKey: 'VOWEN_RELEASE_APP_PRIVATE_KEY',
    },
  )
  assert.throws(
    () => mintMod.appCredentialEnvironment('invalid'),
    /App credential role is invalid/,
  )
})

test('appInstallationIdentityOutputs and appInstallationPermissionMetadata validate installation fields', () => {
  assert.equal(mintMod.appInstallationIdentityOutputs(), '')
  assert.equal(
    mintMod.appInstallationIdentityOutputs({ app_id: 0, id: 10 }),
    '',
  )
  assert.equal(
    mintMod.appInstallationIdentityOutputs({ app_id: 7, id: -1 }),
    '',
  )
  assert.equal(
    mintMod.appInstallationIdentityOutputs({ app_id: 1.5, id: 10 }),
    '',
  )
  assert.equal(
    mintMod.appInstallationIdentityOutputs({ app_id: 7, id: 99 }),
    'app-id=7\ninstallation-id=99\n',
  )

  assert.deepEqual(mintMod.appInstallationPermissionMetadata(), {
    permissions: {},
    repositoryAccessVerified: false,
    repositorySelection: undefined,
    slug: undefined,
  })

  assert.deepEqual(
    mintMod.appInstallationPermissionMetadata({
      app_id: 12,
      app_slug: 'vowen-release-app',
      id: 34,
      permissions: {
        contents: 'write',
        ignored_unknown: 'write',
        issues: 'invalid-level',
        metadata: 'read',
        packages: 'admin',
      },
      repository_selection: 'selected',
    }),
    {
      appId: 12,
      installationId: 34,
      permissions: {
        contents: 'write',
        metadata: 'read',
        packages: 'admin',
      },
      repositoryAccessVerified: false,
      repositorySelection: 'selected',
      slug: 'vowen-release-app',
    },
  )

  assert.deepEqual(
    mintMod.appInstallationPermissionMetadata({
      app_id: 12,
      app_slug: 'Invalid_Slug',
      id: 'bad',
      permissions: {},
      repository_selection: 'unknown',
    }),
    {
      permissions: {},
      repositoryAccessVerified: false,
      repositorySelection: undefined,
      slug: undefined,
    },
  )
})

test('requestAppInstallationToken retries transient 5xx responses and uses gh defaults', async t => {
  t.after(() => {
    delete mockGlobal[MOCK_HTTPS_KEY]
  })

  const delays: number[] = []
  let attempts = 0
  const retryStatuses = [500, 502, 201]
  const res1 = await mintMod.requestAppInstallationToken({
    body: '{"repositories":["repo"]}',
    jwt: 'jwt-1',
    method: 'POST',
    path: '/app/installations/1/access_tokens',
    requestImpl: async () => {
      const status = retryStatuses[attempts] ?? 201
      attempts += 1
      return { body: `status-${status}`, status }
    },
    sleepImpl: async ms => {
      delays.push(ms)
    },
  })
  assert.deepEqual(res1, { body: 'status-201', status: 201 })
  assert.deepEqual(delays, [1000, 2000])

  let exhaustedCalls = 0
  const exhaustedDelays: number[] = []
  const res2 = await mintMod.requestAppInstallationToken({
    jwt: 'jwt-2',
    method: 'POST',
    path: '/app/installations/1/access_tokens',
    requestImpl: async () => {
      exhaustedCalls += 1
      return { body: 'still-down', status: 504 }
    },
    sleepImpl: async ms => {
      exhaustedDelays.push(ms)
    },
  })
  assert.equal(exhaustedCalls, 3)
  assert.deepEqual(exhaustedDelays, [1000, 2000])
  assert.deepEqual(res2, { body: 'still-down', status: 504 })

  let ghAttempts = 0
  const { calls } = createHttpsResponder(() => {
    ghAttempts += 1
    if (ghAttempts === 1) {
      return { chunks: ['retry'], statusCode: 503 }
    }
    return { chunks: ['{"token":"ok"}'], statusCode: undefined }
  })
  const res3 = await mintMod.requestAppInstallationToken({
    body: '{"repositories":["r"]}',
    jwt: 'jwt-3',
    method: 'POST',
    path: '/app/installations/2/access_tokens',
  })
  assert.equal(ghAttempts, 2)
  assert.equal(res3.status, 0)
  assert.equal(res3.body, '{"token":"ok"}')
  assert.equal(calls[0]?.options.headers['content-type'], 'application/json')
  assert.equal(
    calls[0]?.options.headers['content-length'],
    String(Buffer.byteLength('{"repositories":["r"]}')),
  )

  createHttpsResponder(() => ({ timeout: true }))
  await assert.rejects(
    mintMod.requestAppInstallationToken({
      jwt: 'jwt-4',
      method: 'GET',
      path: '/orgs/acme/installation',
    }),
    /GET \/orgs\/acme\/installation timed out/,
  )

  createHttpsResponder(() => ({ error: new Error('socket hang up') }))
  await assert.rejects(
    mintMod.requestAppInstallationToken({
      jwt: 'jwt-5',
      method: 'GET',
      path: '/orgs/acme/installation',
    }),
    /socket hang up/,
  )
})

test('runAppInstallationMinter mints tokens via default gh transport and validates JWT', async t => {
  const { outputFile, stderr, stdout } = setupRunEnv(t, {
    APP_PRIVATE_KEY: TEST_PRIVATE_PEM,
    CLIENT_ID: 'Iv1.client123',
    OWNER: 'acme/org',
    PERMISSIONS: '{"contents":"write"}',
    REPOSITORIES: 'repo-a,repo-b',
  })

  const { calls } = createHttpsResponder(options => {
    if (
      options.method === 'GET' &&
      options.path === '/orgs/acme%2Forg/installation'
    ) {
      return {
        chunks: [
          JSON.stringify({
            app_id: 101,
            app_slug: 'vowen-app',
            id: 202,
            permissions: { contents: 'write', metadata: 'read' },
          }),
        ],
        statusCode: 200,
      }
    }
    if (
      options.method === 'POST' &&
      options.path === '/app/installations/202/access_tokens'
    ) {
      return {
        chunks: [JSON.stringify({ token: 'ghs_minted_secret' })],
        statusCode: 201,
      }
    }
    throw new Error(`Unexpected request: ${options.method} ${options.path}`)
  })

  await mintMod.runAppInstallationMinter()

  assert.equal(stderr.length, 0)
  assert.deepEqual(stdout, ['::add-mask::ghs_minted_secret\n'])
  assert.equal(
    readFileSync(outputFile, 'utf8'),
    'token=ghs_minted_secret\napp-id=101\ninstallation-id=202\nslug=vowen-app\n',
  )
  assert.equal(calls.length, 2)
  assert.equal(calls[0]?.options.headers['content-type'], undefined)
  assert.equal(
    calls[1]?.body,
    JSON.stringify({
      permissions: { contents: 'write' },
      repositories: ['repo-a', 'repo-b'],
    }),
  )

  const authHeader = calls[0]?.options.headers['authorization'] ?? ''
  const jwt = authHeader.replace(/^Bearer /, '')
  const [head, payload, sig] = jwt.split('.')
  const verifier = createVerify('RSA-SHA256')
  verifier.update(`${head}.${payload}`)
  assert.equal(verifier.verify(TEST_PUBLIC_PEM, sig, 'base64url'), true)
  const decodedClaims = JSON.parse(
    Buffer.from(payload ?? '', 'base64url').toString('utf8'),
  ) as { exp: number; iat: number; iss: string }
  assert.equal(decodedClaims.iss, 'Iv1.client123')
  assert.equal(decodedClaims.exp - decodedClaims.iat, 600)
})

test('runAppInstallationMinter handles CREDENTIAL_ROLE, INSPECT_PERMISSIONS, and missing optional fields', async t => {
  const { outputFile, stdout } = setupRunEnv(t, {
    CREDENTIAL_ROLE: 'pr',
    OWNER: 'acme',
    REPOSITORIES: 'repo-a',
    VOWEN_PR_APP_PRIVATE_KEY: TEST_PRIVATE_PEM,
    VOWEN_PR_CLIENT_ID: 'Iv1.pr123',
  })

  createHttpsResponder(options => {
    if (options.method === 'GET') {
      return {
        chunks: [
          JSON.stringify({
            app_id: 0,
            app_slug: '',
            id: 303,
            permissions: {},
          }),
        ],
        statusCode: 200,
      }
    }
    return {
      chunks: [JSON.stringify({ token: 'ghs_pr_token' })],
      statusCode: 201,
    }
  })

  await mintMod.runAppInstallationMinter()
  assert.deepEqual(stdout, [])
  assert.equal(readFileSync(outputFile, 'utf8'), 'token=ghs_pr_token\n')

  const inspectEnv = setupRunEnv(t, {
    APP_PRIVATE_KEY: TEST_PRIVATE_PEM,
    CLIENT_ID: 'Iv1.inspect',
    INSPECT_PERMISSIONS: '1',
    OWNER: 'acme',
    REPOSITORIES: 'repo-a',
  })

  await mintMod.runAppInstallationMinter(async () => ({
    body: JSON.stringify({
      app_id: 55,
      app_slug: 'vowen-inspect',
      id: 66,
      permissions: { contents: 'read' },
      repository_selection: 'all',
    }),
    status: 200,
  }))
  assert.deepEqual(
    JSON.parse(readFileSync(inspectEnv.outputFile, 'utf8')) as unknown,
    {
      appId: 55,
      installationId: 66,
      permissions: { contents: 'read' },
      repositoryAccessVerified: false,
      repositorySelection: 'all',
      slug: 'vowen-inspect',
    },
  )
})

test('runAppInstallationMinter exits with clear or redacted errors across failure paths', async t => {
  const missingEnv = setupRunEnv(t, {})
  await assert.rejects(
    mintMod.runAppInstallationMinter(async () => ({ body: '', status: 200 })),
    ExitError,
  )
  assert.match(missingEnv.stderr.join(''), /required env CLIENT_ID is not set/)

  const redactedEnv = setupRunEnv(t, {
    CREDENTIAL_ROLE: 'release',
    OWNER: 'acme',
    REPOSITORIES: 'repo-a',
    VOWEN_RELEASE_APP_PRIVATE_KEY: TEST_PRIVATE_PEM,
    VOWEN_RELEASE_CLIENT_ID: 'Iv1.rel',
  })
  await assert.rejects(
    mintMod.runAppInstallationMinter(async () => ({
      body: 'not found',
      status: 404,
    })),
    ExitError,
  )
  assert.match(
    redactedEnv.stderr.join(''),
    /Local App token mint failed\. Where: protected credential child\./,
  )

  const inspectFail = setupRunEnv(t, {
    APP_PRIVATE_KEY: TEST_PRIVATE_PEM,
    CLIENT_ID: 'Iv1.client',
    INSPECT_PERMISSIONS: '1',
    OWNER: 'acme',
    REPOSITORIES: 'repo-a',
  })
  await assert.rejects(
    mintMod.runAppInstallationMinter(async () => ({
      body: 'forbidden',
      status: 403,
    })),
    ExitError,
  )
  assert.match(
    inspectFail.stderr.join(''),
    /Where: protected credential child\./,
  )

  const badInstStatus = setupRunEnv(t, {
    APP_PRIVATE_KEY: TEST_PRIVATE_PEM,
    CLIENT_ID: 'Iv1.client',
    OWNER: 'acme',
    REPOSITORIES: 'repo-a',
  })
  await assert.rejects(
    mintMod.runAppInstallationMinter(async () => ({
      body: 'missing',
      status: 404,
    })),
    ExitError,
  )
  assert.match(
    badInstStatus.stderr.join(''),
    /installation lookup failed: HTTP 404/,
  )

  const noInstId = setupRunEnv(t, {
    APP_PRIVATE_KEY: TEST_PRIVATE_PEM,
    CLIENT_ID: 'Iv1.client',
    OWNER: 'acme',
    REPOSITORIES: 'repo-a',
  })
  await assert.rejects(
    mintMod.runAppInstallationMinter(async () => ({
      body: JSON.stringify({ app_slug: 'vowen' }),
      status: 200,
    })),
    ExitError,
  )
  assert.match(noInstId.stderr.join(''), /installation lookup returned no id/)

  const shortfallEnv = setupRunEnv(t, {
    APP_PRIVATE_KEY: TEST_PRIVATE_PEM,
    CLIENT_ID: 'Iv1.client',
    OWNER: 'acme',
    PERMISSIONS: '{"contents":"write"}',
    REPOSITORIES: 'repo-a',
  })
  await assert.rejects(
    mintMod.runAppInstallationMinter(async () => ({
      body: JSON.stringify({ id: 77, permissions: { contents: 'read' } }),
      status: 200,
    })),
    ExitError,
  )
  assert.match(
    shortfallEnv.stderr.join(''),
    /the <app> GitHub App installation on acme does not grant/,
  )

  const badMintStatus = setupRunEnv(t, {
    APP_PRIVATE_KEY: TEST_PRIVATE_PEM,
    CLIENT_ID: 'Iv1.client',
    OWNER: 'acme',
    REPOSITORIES: 'repo-a',
  })
  createHttpsResponder(() => ({
    chunks: ['unprocessable'],
    statusCode: 422,
  }))
  await assert.rejects(
    mintMod.runAppInstallationMinter(async () => ({
      body: JSON.stringify({ id: 88 }),
      status: 200,
    })),
    ExitError,
  )
  assert.match(badMintStatus.stderr.join(''), /token mint failed: HTTP 422/)

  const noTokenEnv = setupRunEnv(t, {
    APP_PRIVATE_KEY: TEST_PRIVATE_PEM,
    CLIENT_ID: 'Iv1.client',
    OWNER: 'acme',
    REPOSITORIES: 'repo-a',
  })
  createHttpsResponder(() => ({
    chunks: [JSON.stringify({})],
    statusCode: 201,
  }))
  await assert.rejects(
    mintMod.runAppInstallationMinter(async () => ({
      body: JSON.stringify({ app_slug: 'vowen', id: 89 }),
      status: 200,
    })),
    ExitError,
  )
  assert.match(noTokenEnv.stderr.join(''), /token mint returned no token/)
})

async function runEntrypointWorker(options: {
  env: Record<string, string | undefined>
  httpsMode:
    | 'success'
    | 'throw-empty-error'
    | 'throw-empty-string'
    | 'throw-error'
    | 'throw-null'
    | 'throw-object'
    | 'throw-string'
    | 'throw-undefined'
  outputFile: string
}): Promise<{
  exitCode?: number
  stderr: string
  stdout: string
}> {
  return await new Promise((resolve, reject) => {
    const worker = new Worker(
      `
      import { registerHooks } from 'node:module'
      import process from 'node:process'
      import { parentPort, workerData } from 'node:worker_threads'

      for (const key of [
        'APP_PRIVATE_KEY',
        'CLIENT_ID',
        'CREDENTIAL_ROLE',
        'GITHUB_OUTPUT',
        'INSPECT_PERMISSIONS',
        'OWNER',
        'PERMISSIONS',
        'REPOSITORIES',
      ]) {
        delete process.env[key]
      }
      for (const [key, value] of Object.entries(workerData.env)) {
        if (value !== undefined) {
          process.env[key] = value
        }
      }
      process.argv[1] = workerData.targetPath

      const stdout = []
      const stderr = []
      process.stdout.write = (chunk) => {
        stdout.push(String(chunk))
        return true
      }
      process.stderr.write = (chunk) => {
        stderr.push(String(chunk))
        return true
      }

      let settled = false
      function finish(exitCode) {
        if (settled) return
        settled = true
        parentPort.postMessage({
          exitCode,
          stderr: stderr.join(''),
          stdout: stdout.join(''),
        })
      }

      process.exit = (code) => {
        finish(code ?? 0)
      }

      globalThis[Symbol.for('vowen.worker.httpsMode')] = workerData.httpsMode
      globalThis[Symbol.for('vowen.worker.onOutputEnd')] = () => finish(undefined)

      registerHooks({
        resolve(specifier, context, nextResolve) {
          if (context.parentURL?.startsWith(workerData.targetUrl)) {
            if (specifier === 'node:https') {
              return { shortCircuit: true, url: 'mock:worker-https' }
            }
            if (specifier === 'node:fs') {
              return { shortCircuit: true, url: 'mock:worker-fs' }
            }
          }
          return nextResolve(specifier, context)
        },
        load(url, context, nextLoad) {
          if (url === 'mock:worker-fs') {
            return {
              format: 'module',
              shortCircuit: true,
              source: \`
                import * as realFs from 'node:fs'
                export * from 'node:fs'
                export function appendFileSync(file, data) {
                  realFs.appendFileSync(file, data)
                  if (String(data).startsWith('slug=')) {
                    queueMicrotask(() => globalThis[Symbol.for('vowen.worker.onOutputEnd')]())
                  }
                }
              \`,
            }
          }
          if (url === 'mock:worker-https') {
            return {
              format: 'module',
              shortCircuit: true,
              source: \`
                import { EventEmitter } from 'node:events'
                export function request(options, callback) {
                  const mode = globalThis[Symbol.for('vowen.worker.httpsMode')]
                  if (mode === 'throw-error') throw new Error('direct failure')
                  if (mode === 'throw-empty-error') throw new Error('')
                  if (mode === 'throw-null') throw null
                  if (mode === 'throw-undefined') throw undefined
                  if (mode === 'throw-empty-string') throw ''
                  if (mode === 'throw-object') throw {}
                  if (mode === 'throw-string') throw 'plain string failure'

                  const req = new EventEmitter()
                  req.write = () => {}
                  req.setTimeout = () => {}
                  req.destroy = () => {}
                  req.end = () => {
                    const res = new EventEmitter()
                    res.statusCode = options.method === 'GET' ? 200 : 201
                    const payload = options.method === 'GET'
                      ? JSON.stringify({ app_id: 1, app_slug: 'worker-app', id: 2, permissions: { contents: 'write' } })
                      : JSON.stringify({ token: 'ghs_worker_token' })
                    queueMicrotask(() => {
                      callback(res)
                      res.emit('data', Buffer.from(payload))
                      res.emit('end')
                    })
                  }
                  return req
                }
              \`,
            }
          }
          return nextLoad(url, context)
        },
      })

      await import(workerData.targetUrl)
      `,
      {
        eval: true,
        workerData: {
          env: { ...options.env, GITHUB_OUTPUT: options.outputFile },
          httpsMode: options.httpsMode,
          targetPath: TARGET_PATH,
          targetUrl: TARGET_URL,
        },
      },
    )
    worker.on('message', resolve)
    worker.on('error', reject)
  })
}

test('CLI entrypoint runs main on direct invocation and formats all errorMessage variants', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-app-token-worker-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const baseEnv = {
    APP_PRIVATE_KEY: TEST_PRIVATE_PEM,
    CLIENT_ID: 'Iv1.worker',
    OWNER: 'acme',
    REPOSITORIES: 'repo-a',
  }

  const outputFile = path.join(dir, 'success.txt')
  const success = await runEntrypointWorker({
    env: baseEnv,
    httpsMode: 'success',
    outputFile,
  })
  assert.equal(success.exitCode, undefined)
  assert.equal(success.stdout, '::add-mask::ghs_worker_token\n')
  assert.equal(
    readFileSync(outputFile, 'utf8'),
    'token=ghs_worker_token\napp-id=1\ninstallation-id=2\nslug=worker-app\n',
  )

  const cases: Array<{
    expected: string
    mode:
      | 'throw-empty-error'
      | 'throw-empty-string'
      | 'throw-error'
      | 'throw-null'
      | 'throw-object'
      | 'throw-string'
      | 'throw-undefined'
  }> = [
    { expected: 'direct failure', mode: 'throw-error' },
    { expected: 'Unknown error', mode: 'throw-empty-error' },
    { expected: 'Unknown error', mode: 'throw-null' },
    { expected: 'Unknown error', mode: 'throw-undefined' },
    { expected: 'Unknown error', mode: 'throw-empty-string' },
    { expected: 'Unknown error', mode: 'throw-object' },
    { expected: 'plain string failure', mode: 'throw-string' },
  ]

  for (const item of cases) {
    const result = await runEntrypointWorker({
      env: baseEnv,
      httpsMode: item.mode,
      outputFile: path.join(dir, `${item.mode}.txt`),
    })
    assert.equal(result.exitCode, 1)
    assert.equal(result.stderr, `[mint-app-token] ${item.expected}\n`)
  }
})
