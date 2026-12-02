import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(TEST_DIR, '../../../../../../../..')
const MINTER_PATH = path.join(
  REPO_ROOT,
  'template/base/universal/.github/actions/vowen/github-issue-app-token/mint-app-installation-token.mts',
)
const MINTER_URL = pathToFileURL(MINTER_PATH).href

interface MockHttpsRequestCall {
  headers: Record<string, string>
  host: string
  method: string
  path: string
  port: number
  body: string
}

type MockHttpsBehavior = (
  call: MockHttpsRequestCall,
  controls: {
    req: EventEmitter & {
      destroy: (err?: Error) => void
      end: () => void
      setTimeout: (ms: number, cb: () => void) => void
      write: (chunk: string | Buffer) => void
    }
    onResponse: (res: EventEmitter & { statusCode?: number }) => void
    triggerTimeout: () => void
  },
) => void

interface HttpsMockState {
  behavior: MockHttpsBehavior
  calls: MockHttpsRequestCall[]
}

const HTTPS_STATE_SYMBOL = Symbol.for(
  'vowen.test.mintAppInstallationToken.https',
)
const globals = globalThis as Record<symbol, unknown>

const httpsState: HttpsMockState = {
  behavior: () => {
    throw new Error('Unexpected https.request call without configured behavior')
  },
  calls: [],
}
globals[HTTPS_STATE_SYMBOL] = httpsState

const httpsMockUrl = `data:text/javascript,${encodeURIComponent(`
import { EventEmitter } from 'node:events'
const sym = Symbol.for('vowen.test.mintAppInstallationToken.https')
export function request(options, onResponse) {
  const state = globalThis[sym]
  const chunks = []
  let timeoutCb = undefined
  const req = new EventEmitter()
  req.write = chunk => {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
  }
  req.setTimeout = (_ms, cb) => {
    timeoutCb = cb
  }
  req.destroy = err => {
    if (err) {
      queueMicrotask(() => req.emit('error', err))
    }
  }
  req.end = () => {
    const call = {
      headers: options.headers,
      host: options.host,
      method: options.method,
      path: options.path,
      port: options.port,
      body: Buffer.concat(chunks).toString('utf8'),
    }
    state.calls.push(call)
    state.behavior(call, {
      req,
      onResponse,
      triggerTimeout: () => {
        if (timeoutCb) {
          timeoutCb()
        }
      },
    })
  }
  return req
}
`)}`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === MINTER_URL && specifier === 'node:https') {
      return { shortCircuit: true, url: httpsMockUrl }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  delete globals[HTTPS_STATE_SYMBOL]
})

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
} = (await import(MINTER_URL)) as {
  appCredentialEnvironment: (role?: string) => {
    clientId: string
    privateKey: string
  }
  appInstallationIdentityOutputs: (installation: unknown) => string
  appInstallationPermissionMetadata: (installation: unknown) => {
    appId?: number
    installationId?: number
    slug?: string
    repositorySelection?: string
    permissions: Record<string, string>
    repositoryAccessVerified: boolean
  }
  findMissingAppPermissions: (config?: {
    requested?: Record<string, string>
    granted?: Record<string, string>
  }) => Array<{ granted: string | undefined; scope: string; wanted: string }>
  formatAppPermissionLabel: (scope: string) => string
  formatAppPermissionShortfall: (config?: {
    missing?: Array<{
      granted: string | undefined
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
      reqPath: string,
      jwt: string,
      body?: string,
    ) => Promise<{ body: string; status: number }>
    sleepImpl?: (ms: number) => Promise<void>
  }) => Promise<{ body: string; status: number }>
  runAppInstallationMinter: (
    api?: (
      method: string,
      reqPath: string,
      jwt: string,
      body?: string,
    ) => Promise<{ body: string; status: number }>,
  ) => Promise<void>
}

const { privateKey: TEST_PRIVATE_KEY, publicKey: TEST_PUBLIC_KEY } =
  crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { format: 'pem', type: 'pkcs8' },
    publicKeyEncoding: { format: 'pem', type: 'spki' },
  })

class ExitError extends Error {
  code: number
  constructor(code: number) {
    super(`process.exit(${code})`)
    this.code = code
  }
}

const ENV_KEYS = [
  'CREDENTIAL_ROLE',
  'CLIENT_ID',
  'APP_PRIVATE_KEY',
  'VOWEN_PR_CLIENT_ID',
  'VOWEN_PR_APP_PRIVATE_KEY',
  'VOWEN_RELEASE_CLIENT_ID',
  'VOWEN_RELEASE_APP_PRIVATE_KEY',
  'OWNER',
  'PERMISSIONS',
  'REPOSITORIES',
  'GITHUB_OUTPUT',
  'INSPECT_PERMISSIONS',
] as const

function setupEnv(
  t: test.TestContext,
  overrides: Record<string, string | undefined>,
): void {
  const saved = new Map<string, string | undefined>()
  for (const key of ENV_KEYS) {
    saved.set(key, process.env[key])
    delete process.env[key]
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (!(key in saved)) {
      saved.set(key, process.env[key])
    }
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  t.after(() => {
    for (const [key, value] of saved.entries()) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  })
}

async function withCapturedIo(
  fn: () => Promise<void>,
): Promise<{ stdout: string[]; stderr: string[]; error: unknown }> {
  const stdout: string[] = []
  const stderr: string[] = []
  const origExit = process.exit
  const origStdoutWrite = process.stdout.write
  const origStderrWrite = process.stderr.write

  process.exit = ((code?: number) => {
    throw new ExitError(code ?? 0)
  }) as typeof process.exit
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout.push(
      typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString(),
    )
    return true
  }) as typeof process.stdout.write
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr.push(
      typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString(),
    )
    return true
  }) as typeof process.stderr.write

  let error: unknown
  try {
    await fn()
  } catch (err) {
    error = err
  } finally {
    process.exit = origExit
    process.stdout.write = origStdoutWrite
    process.stderr.write = origStderrWrite
  }
  return { error, stderr, stdout }
}

function makeTempOutputFile(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-app-token-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const outputPath = path.join(dir, 'github_output.txt')
  writeFileSync(outputPath, '', 'utf8')
  return outputPath
}

beforeEach(() => {
  httpsState.calls = []
  httpsState.behavior = () => {
    throw new Error('Unexpected https.request call without configured behavior')
  }
})

test('parsePermissions handles blank, invalid, non-object, and valid inputs', () => {
  assert.equal(parsePermissions(undefined), undefined)
  assert.equal(parsePermissions(''), undefined)
  assert.equal(parsePermissions('   \n\t '), undefined)

  assert.throws(
    () => parsePermissions('{bad json'),
    /PERMISSIONS is not valid JSON/,
  )

  for (const invalid of ['null', '[]', '123', '"str"', '{}']) {
    assert.throws(
      () => parsePermissions(invalid),
      /PERMISSIONS must be a non-empty JSON object/,
    )
  }

  assert.deepEqual(parsePermissions(' {"contents": "write"} '), {
    contents: 'write',
  })
})

test('parseRepositories splits, trims, and rejects empty inputs', () => {
  assert.throws(() => parseRepositories(undefined), /Saw: a blank value/)
  assert.throws(() => parseRepositories('   \n '), /Saw: a blank value/)
  assert.throws(() => parseRepositories(',,\n , '), /Saw: no repository names/)

  assert.deepEqual(parseRepositories(' repo-a, repo-b\n repo-c , \n'), [
    'repo-a',
    'repo-b',
    'repo-c',
  ])
})

test('formatAppPermissionLabel formats snake_case scopes', () => {
  assert.equal(formatAppPermissionLabel('pull_requests'), 'Pull requests')
  assert.equal(formatAppPermissionLabel('contents'), 'Contents')
  assert.equal(formatAppPermissionLabel(''), '')
})

test('findMissingAppPermissions compares requested and granted ranks', () => {
  assert.deepEqual(findMissingAppPermissions(), [])
  assert.deepEqual(
    findMissingAppPermissions({
      granted: {
        contents: 'write',
        issues: 'read',
        metadata: 'admin',
        statuses: 'read',
      },
      requested: {
        actions: 'read',
        contents: 'read',
        issues: 'write',
        metadata: 'write',
        statuses: 'unknown_level',
        unknown_scope: 'unknown_level',
      },
    }),
    [
      { granted: undefined, scope: 'actions', wanted: 'read' },
      { granted: 'read', scope: 'issues', wanted: 'write' },
    ],
  )
})

test('formatAppPermissionShortfall formats defaults and missing entries', () => {
  const emptyText = formatAppPermissionShortfall()
  assert.match(emptyText, /GitHub App installation on  does not grant/)
  assert.match(emptyText, /If approval is pending/)

  const detailed = formatAppPermissionShortfall({
    missing: [
      { granted: undefined, scope: 'issues', wanted: 'read' },
      { granted: 'read', scope: 'pull_requests', wanted: 'write' },
    ],
    owner: 'acme',
    slug: 'acme-bot',
  })
  assert.match(detailed, /the acme-bot GitHub App installation on acme/)
  assert.match(detailed, /Saw: issues = <not granted>; wanted read\./)
  assert.match(detailed, /Saw: pull_requests = read; wanted write\./)
  assert.match(detailed, /Issues -> Read-only/)
  assert.match(detailed, /Pull requests -> Read and write/)
})

test('formatAppTokenMintFailure handles 5xx, 422, and other statuses', () => {
  assert.match(
    formatAppTokenMintFailure({
      installationId: 42,
      owner: 'acme',
      slug: 'acme-bot',
      status: 503,
    }),
    /HTTP 503\..*server error/,
  )
  assert.match(
    formatAppTokenMintFailure({
      installationId: 42,
      owner: 'acme',
      slug: 'acme-bot',
      status: 422,
    }),
    /HTTP 422\..*rejected the requested repositories or permissions/,
  )
  assert.match(
    formatAppTokenMintFailure({
      installationId: 42,
      owner: 'acme',
      slug: 'acme-bot',
      status: 403,
    }),
    /HTTP 403\..*verify the acme-bot App credentials/,
  )
})

test('appCredentialEnvironment resolves default, pr, release, and rejects invalid roles', () => {
  const defaultEnv = appCredentialEnvironment()
  assert.equal(Object.getPrototypeOf(defaultEnv), null)
  assert.deepEqual(
    { ...defaultEnv },
    { clientId: 'CLIENT_ID', privateKey: 'APP_PRIVATE_KEY' },
  )

  assert.deepEqual(
    { ...appCredentialEnvironment('pr') },
    { clientId: 'VOWEN_PR_CLIENT_ID', privateKey: 'VOWEN_PR_APP_PRIVATE_KEY' },
  )
  assert.deepEqual(
    { ...appCredentialEnvironment('release') },
    {
      clientId: 'VOWEN_RELEASE_CLIENT_ID',
      privateKey: 'VOWEN_RELEASE_APP_PRIVATE_KEY',
    },
  )

  assert.throws(
    () => appCredentialEnvironment('admin'),
    /App credential role is invalid/,
  )
})

test('appInstallationIdentityOutputs and appInstallationPermissionMetadata extract fields safely', () => {
  assert.equal(appInstallationIdentityOutputs(null), '')
  assert.equal(appInstallationIdentityOutputs({ app_id: 0, id: 1 }), '')
  assert.equal(appInstallationIdentityOutputs({ app_id: 1, id: -5 }), '')
  assert.equal(appInstallationIdentityOutputs({ app_id: 1.5, id: 2 }), '')
  assert.equal(appInstallationIdentityOutputs({ app_id: 1, id: 2.5 }), '')
  assert.equal(
    appInstallationIdentityOutputs({ app_id: 101, id: 202 }),
    'app-id=101\ninstallation-id=202\n',
  )

  assert.deepEqual(
    appInstallationPermissionMetadata({
      app_id: 101,
      app_slug: 'vowen-bot-1',
      id: 202,
      permissions: {
        contents: 'write',
        extra_ignored: 'write',
        issues: 'read',
        metadata: 'admin',
        pull_requests: 'invalid',
      },
      repository_selection: 'selected',
    }),
    {
      appId: 101,
      installationId: 202,
      permissions: {
        contents: 'write',
        issues: 'read',
        metadata: 'admin',
      },
      repositoryAccessVerified: false,
      repositorySelection: 'selected',
      slug: 'vowen-bot-1',
    },
  )

  assert.deepEqual(
    appInstallationPermissionMetadata({
      app_id: 0,
      app_slug: 'Invalid_Slug',
      id: 202,
      permissions: null,
      repository_selection: 'none',
    }),
    {
      permissions: {},
      repositoryAccessVerified: false,
      repositorySelection: undefined,
      slug: undefined,
    },
  )
  assert.deepEqual(
    appInstallationPermissionMetadata({
      app_id: 1,
      app_slug: 123,
      id: 2,
    }),
    {
      appId: 1,
      installationId: 2,
      permissions: {},
      repositoryAccessVerified: false,
      repositorySelection: undefined,
      slug: undefined,
    },
  )
})

test('requestAppInstallationToken retries transient 5xx responses and uses backoff', async () => {
  const sleeps: number[] = []
  let calls = 0
  const res1 = await requestAppInstallationToken({
    body: '{"repositories":["r"]}',
    jwt: 'jwt-1',
    method: 'POST',
    path: '/app/installations/1/access_tokens',
    requestImpl: async () => {
      calls += 1
      if (calls === 1) {
        return { body: 'err1', status: 500 }
      }
      if (calls === 2) {
        return { body: 'err2', status: 502 }
      }
      return { body: '{"token":"tok"}', status: 201 }
    },
    sleepImpl: async ms => {
      sleeps.push(ms)
    },
  })
  assert.deepEqual(res1, { body: '{"token":"tok"}', status: 201 })
  assert.deepEqual(sleeps, [1000, 2000])

  const sleepsMax: number[] = []
  const res2 = await requestAppInstallationToken({
    jwt: 'jwt-2',
    method: 'POST',
    path: '/app/installations/2/access_tokens',
    requestImpl: async () => ({ body: 'still failing', status: 504 }),
    sleepImpl: async ms => {
      sleepsMax.push(ms)
    },
  })
  assert.deepEqual(res2, { body: 'still failing', status: 504 })
  assert.deepEqual(sleepsMax, [1000, 2000])
})

test('requestAppInstallationToken exercises default gh and sleep implementations', async t => {
  const timeouts: number[] = []
  t.mock.method(
    globalThis,
    'setTimeout',
    (cb: (...args: unknown[]) => void, ms?: number) => {
      timeouts.push(ms ?? 0)
      cb()
      return 0 as unknown as ReturnType<typeof setTimeout>
    },
  )

  let attempt = 0
  httpsState.behavior = (_call, { onResponse }) => {
    attempt += 1
    const res = new EventEmitter() as EventEmitter & { statusCode?: number }
    res.statusCode = attempt === 1 ? 503 : 201
    onResponse(res)
    res.emit('data', Buffer.from(attempt === 1 ? 'retry' : '{"token":"ok"}'))
    res.emit('end')
  }

  const res = await requestAppInstallationToken({
    body: '{"repositories":["repo-a"]}',
    jwt: 'jwt-token',
    method: 'POST',
    path: '/app/installations/99/access_tokens',
  })
  assert.deepEqual(res, { body: '{"token":"ok"}', status: 201 })
  assert.deepEqual(timeouts, [1000])
  assert.equal(httpsState.calls.length, 2)
  assert.equal(httpsState.calls[0].headers['content-type'], 'application/json')
  assert.equal(
    httpsState.calls[0].headers['content-length'],
    String(Buffer.byteLength('{"repositories":["repo-a"]}')),
  )
})

test('gh handles missing statusCode, request errors, and request timeouts via runAppInstallationMinter default api', async t => {
  const outputPath = makeTempOutputFile(t)
  setupEnv(t, {
    APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
    CLIENT_ID: 'client-123',
    GITHUB_OUTPUT: outputPath,
    OWNER: 'acme',
    REPOSITORIES: 'repo-a',
  })

  httpsState.behavior = (_call, { onResponse }) => {
    const res = new EventEmitter() as EventEmitter & { statusCode?: number }
    res.statusCode = undefined
    onResponse(res)
    res.emit('end')
  }
  const resMissingStatus = await withCapturedIo(() =>
    runAppInstallationMinter(),
  )
  assert.ok(resMissingStatus.error instanceof ExitError)
  assert.match(
    resMissingStatus.stderr.join(''),
    /installation lookup failed: HTTP 0\./,
  )

  httpsState.behavior = (_call, { triggerTimeout }) => {
    triggerTimeout()
  }
  await assert.rejects(
    () => runAppInstallationMinter(),
    /GET \/orgs\/acme\/installation timed out/,
  )

  httpsState.behavior = (_call, { req }) => {
    queueMicrotask(() => req.emit('error', new Error('socket hang up')))
  }
  await assert.rejects(() => runAppInstallationMinter(), /socket hang up/)
})

test('runAppInstallationMinter mints token via default gh, signs valid JWT, and writes outputs', async t => {
  const outputPath = makeTempOutputFile(t)
  setupEnv(t, {
    APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
    CLIENT_ID: 'Iv1.testclient',
    GITHUB_OUTPUT: outputPath,
    OWNER: 'acme/sub',
    PERMISSIONS: '{"contents":"write"}',
    REPOSITORIES: 'repo-a,repo-b',
  })

  httpsState.behavior = (call, { onResponse }) => {
    const res = new EventEmitter() as EventEmitter & { statusCode?: number }
    if (call.method === 'GET') {
      res.statusCode = 200
      onResponse(res)
      res.emit(
        'data',
        Buffer.from(
          JSON.stringify({
            app_id: 77,
            app_slug: 'acme-app',
            id: 888,
            permissions: { contents: 'write', metadata: 'read' },
          }),
        ),
      )
      res.emit('end')
      return
    }
    res.statusCode = 201
    onResponse(res)
    res.emit('data', Buffer.from(JSON.stringify({ token: 'ghs_secret_123' })))
    res.emit('end')
  }

  const { error, stdout } = await withCapturedIo(() =>
    runAppInstallationMinter(),
  )
  assert.equal(error, undefined)

  assert.equal(httpsState.calls.length, 2)
  assert.equal(httpsState.calls[0].path, '/orgs/acme%2Fsub/installation')
  assert.equal(httpsState.calls[0].headers['content-type'], undefined)
  assert.equal(httpsState.calls[1].path, '/app/installations/888/access_tokens')
  assert.deepEqual(JSON.parse(httpsState.calls[1].body), {
    permissions: { contents: 'write' },
    repositories: ['repo-a', 'repo-b'],
  })

  const jwt = httpsState.calls[0].headers.authorization.replace('Bearer ', '')
  const [headB64, claimsB64, sigB64] = jwt.split('.')
  const verifier = crypto.createVerify('RSA-SHA256')
  verifier.update(`${headB64}.${claimsB64}`)
  assert.equal(verifier.verify(TEST_PUBLIC_KEY, sigB64, 'base64url'), true)
  const claims = JSON.parse(
    Buffer.from(claimsB64, 'base64url').toString('utf8'),
  ) as { iss: string }
  assert.equal(claims.iss, 'Iv1.testclient')

  assert.deepEqual(stdout, ['::add-mask::ghs_secret_123\n'])
  assert.equal(
    readFileSync(outputPath, 'utf8'),
    'token=ghs_secret_123\napp-id=77\ninstallation-id=888\nslug=acme-app\n',
  )
})

test('runAppInstallationMinter handles INSPECT_PERMISSIONS, CREDENTIAL_ROLE, and missing optional fields', async t => {
  const inspectOut = makeTempOutputFile(t)
  setupEnv(t, {
    APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
    CLIENT_ID: 'client-1',
    GITHUB_OUTPUT: inspectOut,
    INSPECT_PERMISSIONS: '1',
    OWNER: 'acme',
    REPOSITORIES: 'repo-a',
  })

  const inspectResult = await withCapturedIo(() =>
    runAppInstallationMinter(async () => ({
      body: JSON.stringify({
        app_id: 5,
        app_slug: 'my-app',
        id: 9,
        permissions: { contents: 'read' },
        repository_selection: 'all',
      }),
      status: 200,
    })),
  )
  assert.equal(inspectResult.error, undefined)
  assert.deepEqual(JSON.parse(readFileSync(inspectOut, 'utf8')), {
    appId: 5,
    installationId: 9,
    permissions: { contents: 'read' },
    repositoryAccessVerified: false,
    repositorySelection: 'all',
    slug: 'my-app',
  })

  const roleOut = makeTempOutputFile(t)
  setupEnv(t, {
    CREDENTIAL_ROLE: 'pr',
    GITHUB_OUTPUT: roleOut,
    OWNER: 'acme',
    REPOSITORIES: 'repo-a',
    VOWEN_PR_APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
    VOWEN_PR_CLIENT_ID: 'pr-client',
  })

  httpsState.behavior = (_call, { onResponse }) => {
    const res = new EventEmitter() as EventEmitter & { statusCode?: number }
    res.statusCode = 201
    onResponse(res)
    res.emit('data', Buffer.from(JSON.stringify({ token: 'ghs_role_tok' })))
    res.emit('end')
  }

  const roleResult = await withCapturedIo(() =>
    runAppInstallationMinter(async () => ({
      body: JSON.stringify({
        app_slug: '',
        id: 12,
      }),
      status: 200,
    })),
  )
  assert.equal(roleResult.error, undefined)
  assert.deepEqual(roleResult.stdout, [])
  assert.equal(readFileSync(roleOut, 'utf8'), 'token=ghs_role_tok\n')
  assert.deepEqual(JSON.parse(httpsState.calls[0].body), {
    repositories: ['repo-a'],
  })
})

test('runAppInstallationMinter reports die messages for missing env and API/grant failures', async t => {
  setupEnv(t, {})
  const missingEnvRes = await withCapturedIo(() => runAppInstallationMinter())
  assert.ok(missingEnvRes.error instanceof ExitError)
  assert.match(
    missingEnvRes.stderr.join(''),
    /required env CLIENT_ID is not set/,
  )

  setupEnv(t, {
    APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
    CLIENT_ID: 'client-1',
    CREDENTIAL_ROLE: 'release',
    OWNER: 'acme',
    REPOSITORIES: 'repo-a',
    VOWEN_RELEASE_APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
    VOWEN_RELEASE_CLIENT_ID: 'rel-client',
  })
  const redactedRes = await withCapturedIo(() =>
    runAppInstallationMinter(async () => ({
      body: 'bad',
      status: 404,
    })),
  )
  assert.ok(redactedRes.error instanceof ExitError)
  assert.match(
    redactedRes.stderr.join(''),
    /Local App token mint failed\. Where: protected credential child/,
  )

  setupEnv(t, {
    APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
    CLIENT_ID: 'client-1',
    INSPECT_PERMISSIONS: '1',
    OWNER: 'acme',
    REPOSITORIES: 'repo-a',
  })
  const inspectErrRes = await withCapturedIo(() =>
    runAppInstallationMinter(async () => ({
      body: 'bad',
      status: 500,
    })),
  )
  assert.ok(inspectErrRes.error instanceof ExitError)
  assert.match(
    inspectErrRes.stderr.join(''),
    /Local App token mint failed\. Where: protected credential child/,
  )

  setupEnv(t, {
    APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
    CLIENT_ID: 'client-1',
    OWNER: 'acme',
    REPOSITORIES: 'repo-a',
  })
  const noIdRes = await withCapturedIo(() =>
    runAppInstallationMinter(async () => ({
      body: JSON.stringify({ permissions: {} }),
      status: 200,
    })),
  )
  assert.ok(noIdRes.error instanceof ExitError)
  assert.match(noIdRes.stderr.join(''), /installation lookup returned no id/)

  setupEnv(t, {
    APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
    CLIENT_ID: 'client-1',
    OWNER: 'acme',
    PERMISSIONS: '{"contents":"write"}',
    REPOSITORIES: 'repo-a',
  })
  const shortfallRes = await withCapturedIo(() =>
    runAppInstallationMinter(async () => ({
      body: JSON.stringify({ id: 5, permissions: {} }),
      status: 200,
    })),
  )
  assert.ok(shortfallRes.error instanceof ExitError)
  assert.match(
    shortfallRes.stderr.join(''),
    /the <app> GitHub App installation on acme does not grant/,
  )

  httpsState.behavior = (_call, { onResponse }) => {
    const res = new EventEmitter() as EventEmitter & { statusCode?: number }
    res.statusCode = 422
    onResponse(res)
    res.emit('data', Buffer.from('unprocessable'))
    res.emit('end')
  }
  const mintFailRes = await withCapturedIo(() =>
    runAppInstallationMinter(async () => ({
      body: JSON.stringify({ id: 5, permissions: { contents: 'write' } }),
      status: 200,
    })),
  )
  assert.ok(mintFailRes.error instanceof ExitError)
  assert.match(mintFailRes.stderr.join(''), /token mint failed: HTTP 422\./)

  httpsState.behavior = (_call, { onResponse }) => {
    const res = new EventEmitter() as EventEmitter & { statusCode?: number }
    res.statusCode = 201
    onResponse(res)
    res.emit('data', Buffer.from(JSON.stringify({})))
    res.emit('end')
  }
  const noTokenRes = await withCapturedIo(() =>
    runAppInstallationMinter(async () => ({
      body: JSON.stringify({
        app_slug: 'my-app',
        id: 5,
        permissions: { contents: 'write' },
      }),
      status: 200,
    })),
  )
  assert.ok(noTokenRes.error instanceof ExitError)
  assert.match(noTokenRes.stderr.join(''), /token mint returned no token/)
})

test('CLI entrypoint executes main and formats thrown errors via errorMessage', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-app-token-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const outputPath = path.join(dir, 'github_output.txt')
  writeFileSync(outputPath, '', 'utf8')

  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `
import { registerHooks } from 'node:module'

const targetUrl = ${JSON.stringify(MINTER_URL)}

const mockHttps = \`data:text/javascript,\${encodeURIComponent(\`
import { EventEmitter } from 'node:events'
export function request(options, onResponse) {
  const req = new EventEmitter()
  req.write = () => {}
  req.setTimeout = () => {}
  req.destroy = () => {}
  req.end = () => {
    const mode = process.env.TEST_CLI_MODE
    if (mode === 'throw-string') {
      queueMicrotask(() => req.emit('error', 'raw-string-error'))
      return
    }
    if (mode === 'throw-empty-string') {
      queueMicrotask(() => req.emit('error', ''))
      return
    }
    if (mode === 'throw-empty-error') {
      queueMicrotask(() => req.emit('error', new Error('')))
      return
    }
    if (mode === 'throw-null') {
      queueMicrotask(() => req.emit('error', null))
      return
    }
    if (mode === 'throw-object') {
      queueMicrotask(() => req.emit('error', {}))
      return
    }
    if (mode === 'throw-error') {
      queueMicrotask(() => req.emit('error', new Error('boom-message')))
      return
    }
    const res = new EventEmitter()
    if (options.method === 'GET') {
      res.statusCode = 200
      onResponse(res)
      res.emit('data', Buffer.from(JSON.stringify({ app_id: 1, app_slug: 'cli-app', id: 2 })))
      res.emit('end')
      return
    }
    res.statusCode = 201
    onResponse(res)
    res.emit('data', Buffer.from(JSON.stringify({ token: 'ghs_cli_tok' })))
    res.emit('end')
  }
  return req
}
\`)}\`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetUrl && specifier === 'node:https') {
      return { shortCircuit: true, url: mockHttps }
    }
    return nextResolve(specifier, context)
  },
})
`,
    'utf8',
  )

  const baseEnv: Record<string, string> = {
    APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
    CLIENT_ID: 'cli-client',
    GITHUB_OUTPUT: outputPath,
    OWNER: 'acme',
    PATH: process.env['PATH'] ?? '',
    REPOSITORIES: 'repo-a',
  }

  const ok = await execFileAsync(
    process.execPath,
    ['--import', preloadPath, MINTER_PATH],
    { env: { ...baseEnv, TEST_CLI_MODE: 'ok' } },
  )
  assert.equal(ok.stdout, '::add-mask::ghs_cli_tok\n')

  for (const [mode, expected] of [
    ['throw-error', /\[mint-app-token\] boom-message/],
    ['throw-empty-error', /\[mint-app-token\] Unknown error/],
    ['throw-empty-string', /\[mint-app-token\] Unknown error/],
    ['throw-null', /\[mint-app-token\] Unknown error/],
    ['throw-object', /\[mint-app-token\] Unknown error/],
    ['throw-string', /\[mint-app-token\] raw-string-error/],
  ] as const) {
    await assert.rejects(
      () =>
        execFileAsync(
          process.execPath,
          ['--import', preloadPath, MINTER_PATH],
          {
            env: { ...baseEnv, TEST_CLI_MODE: mode },
          },
        ),
      (err: unknown) => {
        const execErr = err as { code?: number; stderr?: string }
        assert.equal(execErr.code, 1)
        assert.match(execErr.stderr ?? '', expected)
        return true
      },
    )
  }
})
