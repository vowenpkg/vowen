import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const TARGET_PATH = fileURLToPath(
  new URL(
    '../../../../../../../../template/base/universal/.github/actions/vowen/github-release-ledger-app-token/mint-app-installation-token.mts',
    import.meta.url,
  ),
)
const TARGET_URL = pathToFileURL(TARGET_PATH).href

const MOCK_HTTPS_KEY = Symbol.for('vowen.test.mintAppTokenHttps')

interface MockIncomingMessage extends EventEmitter {
  statusCode?: number | undefined
}

interface MockClientRequest extends EventEmitter {
  destroyedWith: unknown
  destroy: (err?: unknown) => this
  ended: boolean
  end: () => void
  setTimeout: (ms: number, cb: () => void) => this
  timeoutCallback?: (() => void) | undefined
  timeoutMs?: number | undefined
  write: (chunk: string) => void
  writtenBodies: string[]
}

type MockHttpsHandler = (
  options: {
    headers: Record<string, string>
    host: string
    method: string
    path: string
    port: number
  },
  callback: (res: MockIncomingMessage) => void,
) => MockClientRequest

const globalMockState = globalThis as Record<
  symbol,
  MockHttpsHandler | undefined
>

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL && specifier === 'node:https') {
      return { shortCircuit: true, url: 'mock:mint-app-token-https' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:mint-app-token-https') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function request(options, callback) {
            const fn = globalThis[Symbol.for('vowen.test.mintAppTokenHttps')]
            if (!fn) {
              throw new Error('Unexpected real https.request call in test')
            }
            return fn(options, callback)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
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
} = await import(TARGET_URL)

const { privateKey: TEST_PRIVATE_KEY } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { format: 'pem', type: 'pkcs8' },
  publicKeyEncoding: { format: 'pem', type: 'spki' },
})

class ExitError extends Error {
  code: number | string | null | undefined

  constructor(code?: number | string | null) {
    super(`process.exit(${String(code)})`)
    this.code = code
  }
}

function createMockRequest(): MockClientRequest {
  const req = new EventEmitter() as MockClientRequest
  req.destroyedWith = undefined
  req.ended = false
  req.writtenBodies = []
  req.write = (chunk: string) => {
    req.writtenBodies.push(chunk)
  }
  req.setTimeout = (ms: number, cb: () => void) => {
    req.timeoutMs = ms
    req.timeoutCallback = cb
    return req
  }
  req.destroy = (err?: unknown) => {
    req.destroyedWith = err
    if (err !== undefined) {
      queueMicrotask(() => req.emit('error', err))
    }
    return req
  }
  req.end = () => {
    req.ended = true
  }
  return req
}

function createMockResponse(
  statusCode: number | undefined,
  chunks: string[],
): MockIncomingMessage {
  const res = new EventEmitter() as MockIncomingMessage
  res.statusCode = statusCode
  queueMicrotask(() => {
    for (const chunk of chunks) {
      res.emit('data', Buffer.from(chunk, 'utf8'))
    }
    res.emit('end')
  })
  return res
}

const REAL_STDOUT_WRITE = process.stdout.write.bind(process.stdout)
const REAL_STDERR_WRITE = process.stderr.write.bind(process.stderr)
const REAL_EXIT = process.exit.bind(process)
const REAL_SET_TIMEOUT = globalThis.setTimeout

function setupMinterEnv(
  t: test.TestContext,
  overrides: Record<string, string | undefined>,
): {
  githubOutputPath: string
  stderr: string[]
  stdout: string[]
  exitCodes: Array<number | string | null | undefined>
} {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-minter-test-'))
  const githubOutputPath = path.join(tmpDir, 'github-output.txt')
  const envSnapshot: Record<string, string | undefined> = {}
  const keysToManage = new Set([
    'APP_PRIVATE_KEY',
    'CLIENT_ID',
    'CREDENTIAL_ROLE',
    'GITHUB_OUTPUT',
    'INSPECT_PERMISSIONS',
    'OWNER',
    'PERMISSIONS',
    'REPOSITORIES',
    'VOWEN_PR_APP_PRIVATE_KEY',
    'VOWEN_PR_CLIENT_ID',
    'VOWEN_RELEASE_APP_PRIVATE_KEY',
    'VOWEN_RELEASE_CLIENT_ID',
    ...Object.keys(overrides),
  ])

  for (const key of keysToManage) {
    envSnapshot[key] = process.env[key]
    delete process.env[key]
  }

  const defaults: Record<string, string | undefined> = {
    APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
    CLIENT_ID: 'Iv1.testclient',
    GITHUB_OUTPUT: githubOutputPath,
    OWNER: 'test-org',
    REPOSITORIES: 'repo-one,repo-two',
    ...overrides,
  }
  for (const [key, value] of Object.entries(defaults)) {
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }

  const stdout: string[] = []
  const stderr: string[] = []
  const exitCodes: Array<number | string | null | undefined> = []

  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout.push(
      typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'),
    )
    return true
  }) as typeof process.stdout.write

  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr.push(
      typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'),
    )
    return true
  }) as typeof process.stderr.write

  process.exit = ((code?: number | string | null) => {
    exitCodes.push(code)
    throw new ExitError(code)
  }) as typeof process.exit

  t.after(() => {
    process.stdout.write = REAL_STDOUT_WRITE
    process.stderr.write = REAL_STDERR_WRITE
    process.exit = REAL_EXIT
    globalThis.setTimeout = REAL_SET_TIMEOUT
    delete globalMockState[MOCK_HTTPS_KEY]
    for (const key of keysToManage) {
      if (envSnapshot[key] === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = envSnapshot[key]
      }
    }
    rmSync(tmpDir, { recursive: true, force: true })
  })

  return { exitCodes, githubOutputPath, stderr, stdout }
}

test('parsePermissions handles blank, invalid, non-object, and valid inputs', () => {
  assert.equal(parsePermissions(undefined), undefined)
  assert.equal(parsePermissions('   \n\t '), undefined)
  assert.throws(() => parsePermissions('{bad json'), /not valid JSON/)
  for (const bad of ['null', '[]', '42', '"read"', '{}']) {
    assert.throws(
      () => parsePermissions(bad),
      /must be a non-empty JSON object/,
    )
  }
  assert.deepEqual(parsePermissions('{"contents":"write","issues":"read"}'), {
    contents: 'write',
    issues: 'read',
  })
})

test('parseRepositories validates and splits comma and newline delimited names', () => {
  assert.throws(() => parseRepositories(undefined), /blank value/)
  assert.throws(() => parseRepositories('   '), /blank value/)
  assert.throws(() => parseRepositories(' , \n , '), /no repository names/)
  assert.deepEqual(parseRepositories(' repo-a, repo-b\nrepo-c , '), [
    'repo-a',
    'repo-b',
    'repo-c',
  ])
})

test('formatAppPermissionLabel and findMissingAppPermissions check grants', () => {
  assert.equal(formatAppPermissionLabel('pull_requests'), 'Pull requests')
  assert.equal(formatAppPermissionLabel('contents'), 'Contents')

  assert.deepEqual(findMissingAppPermissions(undefined), [])
  assert.deepEqual(
    findMissingAppPermissions({
      granted: { contents: 'admin', issues: 'write', metadata: 'read' },
      requested: { contents: 'write', issues: 'read', metadata: 'read' },
    }),
    [],
  )
  assert.deepEqual(
    findMissingAppPermissions({
      granted: { contents: 'read', metadata: 'read' },
      requested: {
        actions: 'write',
        contents: 'write',
        issues: 'unknown',
      },
    }),
    [
      { granted: undefined, scope: 'actions', wanted: 'write' },
      { granted: 'read', scope: 'contents', wanted: 'write' },
    ],
  )
})

test('formatAppPermissionShortfall and formatAppTokenMintFailure format messages', () => {
  const emptyShortfall = formatAppPermissionShortfall(undefined)
  assert.match(emptyShortfall, /GitHub App installation/)

  const shortfall = formatAppPermissionShortfall({
    missing: [
      { granted: undefined, scope: 'pull_requests', wanted: 'read' },
      { granted: 'read', scope: 'contents', wanted: 'write' },
    ],
    owner: 'acme',
    slug: 'vowen-bot',
  })
  assert.match(shortfall, /pull_requests = <not granted>; wanted read/)
  assert.match(shortfall, /Pull requests -> Read-only/)
  assert.match(shortfall, /contents = read; wanted write/)
  assert.match(shortfall, /Contents -> Read and write/)

  const serverErr = formatAppTokenMintFailure({
    installationId: 7,
    owner: 'acme',
    slug: 'vowen-bot',
    status: 503,
  })
  assert.match(serverErr, /HTTP 503/)
  assert.match(serverErr, /server error/)

  const err422 = formatAppTokenMintFailure({
    installationId: 7,
    owner: 'acme',
    slug: 'vowen-bot',
    status: 422,
  })
  assert.match(err422, /HTTP 422/)
  assert.match(err422, /subset of what the app's installation/)

  const err403 = formatAppTokenMintFailure({
    installationId: 7,
    owner: 'acme',
    slug: 'vowen-bot',
    status: 403,
  })
  assert.match(err403, /HTTP 403/)
  assert.match(err403, /verify the vowen-bot App credentials/)
})

test('appCredentialEnvironment, identity outputs, and permission metadata', () => {
  assert.deepEqual(appCredentialEnvironment(undefined), {
    __proto__: null,
    clientId: 'CLIENT_ID',
    privateKey: 'APP_PRIVATE_KEY',
  })
  assert.deepEqual(appCredentialEnvironment('pr'), {
    __proto__: null,
    clientId: 'VOWEN_PR_CLIENT_ID',
    privateKey: 'VOWEN_PR_APP_PRIVATE_KEY',
  })
  assert.deepEqual(appCredentialEnvironment('release'), {
    __proto__: null,
    clientId: 'VOWEN_RELEASE_CLIENT_ID',
    privateKey: 'VOWEN_RELEASE_APP_PRIVATE_KEY',
  })
  assert.throws(
    () => appCredentialEnvironment('admin'),
    /App credential role is invalid/,
  )

  assert.equal(appInstallationIdentityOutputs(undefined), '')
  assert.equal(appInstallationIdentityOutputs({ app_id: 0, id: 10 }), '')
  assert.equal(appInstallationIdentityOutputs({ app_id: 1, id: -1 }), '')
  assert.equal(
    appInstallationIdentityOutputs({ app_id: 123, id: 456 }),
    'app-id=123\ninstallation-id=456\n',
  )

  assert.deepEqual(
    appInstallationPermissionMetadata({
      app_slug: 'Invalid_Slug',
      permissions: { contents: 'none', extra: 'write', metadata: 'read' },
      repository_selection: 'other',
    }),
    {
      permissions: { metadata: 'read' },
      repositoryAccessVerified: false,
      repositorySelection: undefined,
      slug: undefined,
    },
  )

  assert.deepEqual(
    appInstallationPermissionMetadata({
      app_id: 99,
      app_slug: 'vowen-app',
      id: 888,
      permissions: {
        administration: 'admin',
        contents: 'write',
        issues: 'read',
      },
      repository_selection: 'selected',
    }),
    {
      appId: 99,
      installationId: 888,
      permissions: {
        administration: 'admin',
        contents: 'write',
        issues: 'read',
      },
      repositoryAccessVerified: false,
      repositorySelection: 'selected',
      slug: 'vowen-app',
    },
  )
})

test('requestAppInstallationToken retries transient 5xx and uses default sleep', async t => {
  const sleepCalls: number[] = []
  let attempts = 0
  const res = await requestAppInstallationToken({
    body: '{"repositories":["r"]}',
    jwt: 'jwt-1',
    method: 'POST',
    path: '/app/installations/1/access_tokens',
    requestImpl: async () => {
      attempts += 1
      if (attempts < 3) {
        return { body: 'err', status: attempts === 1 ? 500 : 502 }
      }
      return { body: '{"token":"ok"}', status: 201 }
    },
    sleepImpl: async (ms: number) => {
      sleepCalls.push(ms)
    },
  })
  assert.equal(res.status, 201)
  assert.deepEqual(sleepCalls, [1000, 2000])

  const exhausted = await requestAppInstallationToken({
    jwt: 'jwt-2',
    method: 'POST',
    path: '/x',
    requestImpl: async () => ({ body: 'bad', status: 504 }),
    sleepImpl: async () => {},
  })
  assert.equal(exhausted.status, 504)

  const origSetTimeout = globalThis.setTimeout
  t.after(() => {
    globalThis.setTimeout = origSetTimeout
  })
  const delays: number[] = []
  globalThis.setTimeout = ((fn: () => void, ms?: number) => {
    delays.push(ms ?? 0)
    queueMicrotask(fn)
    return 0 as unknown as ReturnType<typeof setTimeout>
  }) as typeof setTimeout

  let count = 0
  const withDefaultSleep = await requestAppInstallationToken({
    jwt: 'jwt-3',
    method: 'POST',
    path: '/y',
    requestImpl: async () => {
      count += 1
      return count === 1
        ? { body: 'gw', status: 503 }
        : { body: 'ok', status: 201 }
    },
  })
  assert.equal(withDefaultSleep.status, 201)
  assert.deepEqual(delays, [1000])
})

test('runAppInstallationMinter mints token via mocked https with and without permissions', async t => {
  const { githubOutputPath, stdout } = setupMinterEnv(t, {
    PERMISSIONS: '{"contents":"write"}',
  })
  const requests: Array<{
    body: string | undefined
    headers: Record<string, string>
    method: string
    path: string
  }> = []

  globalMockState[MOCK_HTTPS_KEY] = (options, callback) => {
    const req = createMockRequest()
    const origEnd = req.end
    req.end = () => {
      origEnd()
      requests.push({
        body: req.writtenBodies[0],
        headers: options.headers,
        method: options.method,
        path: options.path,
      })
      if (options.method === 'GET') {
        callback(
          createMockResponse(200, [
            JSON.stringify({
              app_id: 11,
              app_slug: 'vowen-release',
              id: 22,
              permissions: { contents: 'write' },
            }),
          ]),
        )
      } else {
        callback(
          createMockResponse(201, [
            JSON.stringify({ token: 'ghs_secret_123' }),
          ]),
        )
      }
    }
    return req
  }

  await runAppInstallationMinter()
  assert.equal(requests.length, 2)
  assert.equal(requests[0]?.method, 'GET')
  assert.equal(requests[0]?.path, '/orgs/test-org/installation')
  assert.equal(requests[0]?.headers['content-type'], undefined)
  assert.equal(requests[1]?.method, 'POST')
  assert.equal(requests[1]?.headers['content-type'], 'application/json')
  assert.deepEqual(JSON.parse(requests[1]?.body ?? '{}'), {
    permissions: { contents: 'write' },
    repositories: ['repo-one', 'repo-two'],
  })
  assert.deepEqual(stdout, ['::add-mask::ghs_secret_123\n'])
  assert.equal(
    readFileSync(githubOutputPath, 'utf8'),
    'token=ghs_secret_123\napp-id=11\ninstallation-id=22\nslug=vowen-release\n',
  )
})

test('runAppInstallationMinter supports CREDENTIAL_ROLE without masking or slug', async t => {
  const { githubOutputPath, stdout } = setupMinterEnv(t, {
    CREDENTIAL_ROLE: 'release',
    VOWEN_RELEASE_APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
    VOWEN_RELEASE_CLIENT_ID: 'Iv1.release',
  })

  globalMockState[MOCK_HTTPS_KEY] = (options, callback) => {
    const req = createMockRequest()
    const origEnd = req.end
    req.end = () => {
      origEnd()
      if (options.method === 'GET') {
        callback(createMockResponse(200, ['{"id":33}']))
      } else {
        callback(createMockResponse(201, ['{"token":"ghs_rel"}']))
      }
    }
    return req
  }

  await runAppInstallationMinter()
  assert.deepEqual(stdout, [])
  assert.equal(readFileSync(githubOutputPath, 'utf8'), 'token=ghs_rel\n')
})

test('runAppInstallationMinter handles INSPECT_PERMISSIONS=1 mode', async t => {
  const { githubOutputPath } = setupMinterEnv(t, {
    INSPECT_PERMISSIONS: '1',
  })

  await runAppInstallationMinter(async () => ({
    body: JSON.stringify({
      app_id: 5,
      app_slug: 'vowen-inspect',
      id: 6,
      permissions: { contents: 'read' },
      repository_selection: 'all',
    }),
    status: 200,
  }))

  assert.deepEqual(JSON.parse(readFileSync(githubOutputPath, 'utf8')), {
    appId: 5,
    installationId: 6,
    permissions: { contents: 'read' },
    repositoryAccessVerified: false,
    repositorySelection: 'all',
    slug: 'vowen-inspect',
  })
})

test('runAppInstallationMinter handles missing env and failure paths', async t => {
  await t.test('missing CLIENT_ID exits 1', async st => {
    const { stderr } = setupMinterEnv(st, { CLIENT_ID: undefined })
    await assert.rejects(() => runAppInstallationMinter(), ExitError)
    assert.match(stderr.join(''), /required env CLIENT_ID is not set/)
  })

  await t.test(
    'missing role CLIENT_ID uses protected credential message',
    async st => {
      const { stderr } = setupMinterEnv(st, {
        CREDENTIAL_ROLE: 'pr',
        VOWEN_PR_APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
        VOWEN_PR_CLIENT_ID: undefined,
      })
      await assert.rejects(() => runAppInstallationMinter(), ExitError)
      assert.match(stderr.join(''), /protected credential child/)
    },
  )

  await t.test(
    'INSPECT_PERMISSIONS=1 failure uses protected credential message',
    async st => {
      const { stderr } = setupMinterEnv(st, { INSPECT_PERMISSIONS: '1' })
      await assert.rejects(
        () =>
          runAppInstallationMinter(async () => ({ body: 'nope', status: 404 })),
        ExitError,
      )
      assert.match(stderr.join(''), /protected credential child/)
    },
  )

  await t.test('installation lookup non-200 dies with status', async st => {
    const { stderr } = setupMinterEnv(st, {})
    await assert.rejects(
      () =>
        runAppInstallationMinter(async () => ({
          body: 'not found',
          status: 404,
        })),
      ExitError,
    )
    assert.match(stderr.join(''), /installation lookup failed: HTTP 404/)
  })

  await t.test('installation lookup missing numeric id dies', async st => {
    const { stderr } = setupMinterEnv(st, {})
    await assert.rejects(
      () => runAppInstallationMinter(async () => ({ body: '{}', status: 200 })),
      ExitError,
    )
    assert.match(stderr.join(''), /installation lookup returned no id/)
  })

  await t.test(
    'preflight missing permissions dies with shortfall',
    async st => {
      const { stderr } = setupMinterEnv(st, {
        PERMISSIONS: '{"contents":"write"}',
      })
      await assert.rejects(
        () =>
          runAppInstallationMinter(async () => ({
            body: JSON.stringify({ id: 10, permissions: { contents: 'read' } }),
            status: 200,
          })),
        ExitError,
      )
      assert.match(stderr.join(''), /<app> GitHub App installation/)
    },
  )

  await t.test('access_tokens non-201 dies with failure message', async st => {
    const { stderr } = setupMinterEnv(st, {})
    globalMockState[MOCK_HTTPS_KEY] = (options, callback) => {
      const req = createMockRequest()
      const origEnd = req.end
      req.end = () => {
        origEnd()
        if (options.method === 'GET') {
          callback(createMockResponse(200, ['{"id":44}']))
        } else {
          callback(createMockResponse(422, ['{}']))
        }
      }
      return req
    }
    await assert.rejects(() => runAppInstallationMinter(), ExitError)
    assert.match(stderr.join(''), /token mint failed: HTTP 422/)
  })

  await t.test('access_tokens 201 without token dies', async st => {
    const { stderr } = setupMinterEnv(st, {})
    globalMockState[MOCK_HTTPS_KEY] = (options, callback) => {
      const req = createMockRequest()
      const origEnd = req.end
      req.end = () => {
        origEnd()
        if (options.method === 'GET') {
          callback(createMockResponse(200, ['{"id":44}']))
        } else {
          callback(createMockResponse(201, ['{}']))
        }
      }
      return req
    }
    await assert.rejects(() => runAppInstallationMinter(), ExitError)
    assert.match(stderr.join(''), /token mint returned no token/)
  })
})

test('gh handles undefined statusCode, request timeout, and request error', async t => {
  await t.test('undefined statusCode maps to status 0', async st => {
    setupMinterEnv(st, {})
    globalMockState[MOCK_HTTPS_KEY] = (options, callback) => {
      const req = createMockRequest()
      const origEnd = req.end
      req.end = () => {
        origEnd()
        if (options.method === 'GET') {
          callback(createMockResponse(undefined, ['{}']))
        }
      }
      return req
    }
    await assert.rejects(() => runAppInstallationMinter(), ExitError)
  })

  await t.test('request timeout destroys request with error', async st => {
    setupMinterEnv(st, {})
    globalMockState[MOCK_HTTPS_KEY] = () => {
      const req = createMockRequest()
      const origEnd = req.end
      req.end = () => {
        origEnd()
        req.timeoutCallback?.()
      }
      return req
    }
    await assert.rejects(() => runAppInstallationMinter(), /timed out/)
  })

  await t.test('request error rejects promise', async st => {
    setupMinterEnv(st, {})
    globalMockState[MOCK_HTTPS_KEY] = () => {
      const req = createMockRequest()
      const origEnd = req.end
      req.end = () => {
        origEnd()
        req.emit('error', new Error('socket hang up'))
      }
      return req
    }
    await assert.rejects(() => runAppInstallationMinter(), /socket hang up/)
  })
})

test('CLI entrypoint and errorMessage handle thrown errors and edge values', t => {
  const cliCases: Array<{
    expectedStderr: RegExp
    kind: string
  }> = [
    { expectedStderr: /boom/, kind: 'error-msg' },
    { expectedStderr: /Unknown error/, kind: 'error-empty' },
    { expectedStderr: /Unknown error/, kind: 'null' },
    { expectedStderr: /Unknown error/, kind: 'undefined' },
    { expectedStderr: /Unknown error/, kind: 'empty-string' },
    { expectedStderr: /Unknown error/, kind: 'plain-object' },
    { expectedStderr: /string-failure/, kind: 'string' },
  ]

  const hookSource = `
    import { registerHooks } from 'node:module'
    registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier === 'node:https' && context.parentURL?.endsWith('/mint-app-installation-token.mjs')) {
          return { shortCircuit: true, url: 'mock:cli-https' }
        }
        return nextResolve(specifier, context)
      },
      load(url, context, nextLoad) {
        if (url === 'mock:cli-https') {
          return {
            format: 'module',
            shortCircuit: true,
            source: \`export function request() {
              const kind = process.env.VOWEN_TEST_THROW_KIND
              if (kind === 'error-msg') throw new Error('boom')
              if (kind === 'error-empty') throw new Error('')
              if (kind === 'null') throw null
              if (kind === 'undefined') throw undefined
              if (kind === 'empty-string') throw ''
              if (kind === 'plain-object') throw {}
              throw 'string-failure'
            }\`,
          }
        }
        return nextLoad(url, context)
      },
    })
  `
  const hookDataUrl = `data:text/javascript;base64,${Buffer.from(hookSource, 'utf8').toString('base64')}`

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-minter-cli-'))
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }))
  const githubOutputPath = path.join(tmpDir, 'github-output.txt')

  for (const testCase of cliCases) {
    const res = spawnSync(
      process.execPath,
      ['--import', hookDataUrl, TARGET_PATH],
      {
        encoding: 'utf8',
        env: {
          APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
          CLIENT_ID: 'Iv1.testclient',
          GITHUB_OUTPUT: githubOutputPath,
          OWNER: 'test-org',
          PATH: process.env['PATH'] ?? '',
          REPOSITORIES: 'repo-one',
          VOWEN_TEST_THROW_KIND: testCase.kind,
        },
      },
    )
    assert.equal(res.status, 1)
    assert.match(res.stderr, testCase.expectedStderr)
  }

  const childRes = spawnSync(process.execPath, [TARGET_PATH], {
    encoding: 'utf8',
    env: { PATH: process.env['PATH'] ?? '' },
  })
  assert.equal(childRes.status, 1)
  assert.match(childRes.stderr, /\[mint-app-token\] required env CLIENT_ID/)
})
