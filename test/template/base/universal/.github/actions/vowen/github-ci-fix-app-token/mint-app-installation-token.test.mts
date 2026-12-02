import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'

const TARGET_PATH = fileURLToPath(
  new URL(
    '../../../../../../../../template/base/universal/.github/actions/vowen/github-ci-fix-app-token/mint-app-installation-token.mts',
    import.meta.url,
  ),
)
const TARGET_URL = pathToFileURL(TARGET_PATH).href
const MOCK_SYMBOL = Symbol.for(
  'vowen.test.githubCiFixAppToken.mintAppInstallationToken',
)

interface RecordedRequest {
  body: string
  options: Record<string, unknown>
}

interface MockHttpsResponse {
  chunks?: Array<Buffer | string>
  statusCode?: number
}

interface MockState {
  httpsHandler:
    | ((req: RecordedRequest) => {
        emitError?: Error
        response?: MockHttpsResponse
        triggerTimeout?: boolean
      })
    | undefined
}

const mockState: MockState = {
  httpsHandler: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = mockState

const HTTPS_MOCK_URL = `data:text/javascript,${encodeURIComponent(`
import { EventEmitter } from 'node:events'
const state = globalThis[Symbol.for('vowen.test.githubCiFixAppToken.mintAppInstallationToken')]
export function request(options, onResponse) {
  const req = new EventEmitter()
  const chunks = []
  let timeoutCb
  let destroyedError
  req.write = chunk => {
    chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'))
  }
  req.setTimeout = (_ms, cb) => {
    timeoutCb = cb
  }
  req.destroy = err => {
    destroyedError = err
    queueMicrotask(() => req.emit('error', destroyedError))
  }
  req.end = () => {
    const handler = state.httpsHandler
    if (!handler) {
      queueMicrotask(() => req.emit('error', new Error('unexpected real https call')))
      return
    }
    const outcome = handler({ body: chunks.join(''), options })
    if (outcome.triggerTimeout && timeoutCb) {
      queueMicrotask(() => timeoutCb())
      return
    }
    if (outcome.emitError) {
      queueMicrotask(() => req.emit('error', outcome.emitError))
      return
    }
    const res = new EventEmitter()
    res.statusCode = outcome.response?.statusCode
    queueMicrotask(() => {
      onResponse(res)
      for (const chunk of outcome.response?.chunks ?? []) {
        res.emit('data', typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
      }
      res.emit('end')
    })
  }
  return req
}
`)}`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL && specifier === 'node:https') {
      return { shortCircuit: true, url: HTTPS_MOCK_URL }
    }
    return nextResolve(specifier, context)
  },
})

const origArgv1ForInit = process.argv[1]
const origExitForInit = process.exit
const origStderrForInit = process.stderr.write.bind(process.stderr)
const initStderr: string[] = []
let resolveInitExit!: () => void
const initExitPromise = new Promise<void>(resolve => {
  resolveInitExit = resolve
})
process.argv[1] = TARGET_PATH
process.stderr.write = ((chunk, ...rest) => {
  const text =
    typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
  if (text.startsWith('[mint-app-token]')) {
    initStderr.push(text)
    return true
  }
  return (origStderrForInit as (...args: unknown[]) => boolean)(chunk, ...rest)
}) as typeof process.stderr.write
process.exit = ((_code?: number) => {
  resolveInitExit()
}) as typeof process.exit

const mod = await import(TARGET_URL)
await initExitPromise
process.argv[1] = origArgv1ForInit
process.exit = origExitForInit
process.stderr.write = origStderrForInit

const { privateKey: TEST_PRIVATE_KEY } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { format: 'pem', type: 'pkcs8' },
  publicKeyEncoding: { format: 'pem', type: 'spki' },
})

class ExitError extends Error {
  code: number | undefined
  constructor(code: number | undefined) {
    super(`process.exit(${String(code)})`)
    this.code = code
  }
}

async function withCapturedIO(
  options: { throwOnExit?: boolean },
  fn: (io: {
    exitCodes: Array<number | undefined>
    stderr: string[]
    stdout: string[]
  }) => Promise<void> | void,
): Promise<void> {
  const stdout: string[] = []
  const stderr: string[] = []
  const exitCodes: Array<number | undefined> = []
  const origStdoutWrite = process.stdout.write.bind(process.stdout)
  const origStderrWrite = process.stderr.write.bind(process.stderr)
  const origExit = process.exit

  process.stdout.write = ((chunk, ...rest) => {
    const text =
      typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
    if (text.startsWith('::add-mask::')) {
      stdout.push(text)
      return true
    }
    return (origStdoutWrite as (...args: unknown[]) => boolean)(chunk, ...rest)
  }) as typeof process.stdout.write

  process.stderr.write = ((chunk, ...rest) => {
    const text =
      typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
    if (text.startsWith('[mint-app-token]')) {
      stderr.push(text)
      return true
    }
    return (origStderrWrite as (...args: unknown[]) => boolean)(chunk, ...rest)
  }) as typeof process.stderr.write

  process.exit = ((code?: number) => {
    exitCodes.push(code)
    if (options.throwOnExit !== false) {
      throw new ExitError(code)
    }
  }) as typeof process.exit

  try {
    await fn({ exitCodes, stderr, stdout })
  } finally {
    process.stdout.write = origStdoutWrite
    process.stderr.write = origStderrWrite
    process.exit = origExit
    mockState.httpsHandler = undefined
  }
}

const ENV_KEYS = [
  'CREDENTIAL_ROLE',
  'INSPECT_PERMISSIONS',
  'CLIENT_ID',
  'APP_PRIVATE_KEY',
  'VOWEN_PR_CLIENT_ID',
  'VOWEN_PR_APP_PRIVATE_KEY',
  'VOWEN_RELEASE_CLIENT_ID',
  'VOWEN_RELEASE_APP_PRIVATE_KEY',
  'OWNER',
  'REPOSITORIES',
  'PERMISSIONS',
  'GITHUB_OUTPUT',
] as const

async function withEnv(
  overrides: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>,
  fn: () => Promise<void> | void,
): Promise<void> {
  const saved = new Map<string, string | undefined>()
  for (const key of ENV_KEYS) {
    saved.set(key, process.env[key])
    delete process.env[key]
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  try {
    await fn()
  } finally {
    for (const [key, value] of saved.entries()) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  }
}

test('parsePermissions parses non-empty JSON objects and rejects invalid inputs', () => {
  assert.equal(mod.parsePermissions(undefined), undefined)
  assert.equal(mod.parsePermissions('   '), undefined)
  assert.deepEqual(mod.parsePermissions(' {"contents": "write"} '), {
    contents: 'write',
  })

  assert.throws(
    () => mod.parsePermissions('{bad'),
    /PERMISSIONS is not valid JSON/,
  )
  for (const raw of ['null', '[]', '123', '{}']) {
    assert.throws(
      () => mod.parsePermissions(raw),
      /PERMISSIONS must be a non-empty JSON object/,
    )
  }
})

test('parseRepositories splits comma/newline lists and rejects blanks', () => {
  assert.deepEqual(mod.parseRepositories(' repo-a , repo-b\nrepo-c '), [
    'repo-a',
    'repo-b',
    'repo-c',
  ])
  assert.throws(() => mod.parseRepositories(undefined), /Saw: a blank value/)
  assert.throws(() => mod.parseRepositories('   '), /Saw: a blank value/)
  assert.throws(
    () => mod.parseRepositories(' , \n , '),
    /Saw: no repository names/,
  )
})

test('permission label, shortfall detection, and failure formatting helpers', () => {
  assert.equal(mod.formatAppPermissionLabel('pull_requests'), 'Pull requests')
  assert.equal(mod.formatAppPermissionLabel('contents'), 'Contents')

  assert.deepEqual(mod.findMissingAppPermissions(undefined), [])
  assert.deepEqual(
    mod.findMissingAppPermissions({
      granted: { contents: 'admin', issues: 'write', metadata: 'read' },
      requested: { contents: 'write', issues: 'read', metadata: 'read' },
    }),
    [],
  )
  assert.deepEqual(
    mod.findMissingAppPermissions({
      granted: { contents: 'read', unknown_have: 'weird' },
      requested: {
        actions: 'read',
        contents: 'write',
        pull_requests: 'admin',
        unknown_want: 'custom',
      },
    }),
    [
      { granted: undefined, scope: 'actions', wanted: 'read' },
      { granted: 'read', scope: 'contents', wanted: 'write' },
      { granted: undefined, scope: 'pull_requests', wanted: 'admin' },
    ],
  )

  const emptyShortfall = mod.formatAppPermissionShortfall(undefined)
  assert.match(emptyShortfall, /GitHub App installation on {2}does not grant/)

  const shortfall = mod.formatAppPermissionShortfall({
    missing: [
      { granted: undefined, scope: 'actions', wanted: 'read' },
      { granted: 'read', scope: 'contents', wanted: 'write' },
    ],
    owner: 'acme',
    slug: 'vowen-bot',
  })
  assert.match(shortfall, /Saw: actions = <not granted>; wanted read\./)
  assert.match(shortfall, /Saw: contents = read; wanted write\./)
  assert.match(shortfall, /Actions -> Read-only/)
  assert.match(shortfall, /Contents -> Read and write/)

  assert.match(
    mod.formatAppTokenMintFailure({
      installationId: 42,
      owner: 'acme',
      slug: 'vowen-bot',
      status: 502,
    }),
    /HTTP 502.*GitHub returned a server error/,
  )
  assert.match(
    mod.formatAppTokenMintFailure({
      installationId: 42,
      owner: 'acme',
      slug: 'vowen-bot',
      status: 422,
    }),
    /HTTP 422.*must be a subset/,
  )
  assert.match(
    mod.formatAppTokenMintFailure({
      installationId: 42,
      owner: 'acme',
      slug: 'vowen-bot',
      status: 403,
    }),
    /HTTP 403.*verify the vowen-bot App credentials/,
  )
})

test('appCredentialEnvironment, appInstallationIdentityOutputs, and appInstallationPermissionMetadata', () => {
  assert.deepEqual(mod.appCredentialEnvironment(undefined), {
    __proto__: null,
    clientId: 'CLIENT_ID',
    privateKey: 'APP_PRIVATE_KEY',
  })
  assert.deepEqual(mod.appCredentialEnvironment('pr'), {
    __proto__: null,
    clientId: 'VOWEN_PR_CLIENT_ID',
    privateKey: 'VOWEN_PR_APP_PRIVATE_KEY',
  })
  assert.deepEqual(mod.appCredentialEnvironment('release'), {
    __proto__: null,
    clientId: 'VOWEN_RELEASE_CLIENT_ID',
    privateKey: 'VOWEN_RELEASE_APP_PRIVATE_KEY',
  })
  assert.throws(
    () => mod.appCredentialEnvironment('admin'),
    /App credential role is invalid/,
  )

  assert.equal(mod.appInstallationIdentityOutputs(undefined), '')
  assert.equal(mod.appInstallationIdentityOutputs({ app_id: 0, id: 10 }), '')
  assert.equal(mod.appInstallationIdentityOutputs({ app_id: 5, id: -1 }), '')
  assert.equal(mod.appInstallationIdentityOutputs({ app_id: 1.5, id: 10 }), '')
  assert.equal(mod.appInstallationIdentityOutputs({ app_id: 5, id: 1.5 }), '')
  assert.equal(
    mod.appInstallationIdentityOutputs({ app_id: 12, id: 34 }),
    'app-id=12\ninstallation-id=34\n',
  )

  assert.deepEqual(
    mod.appInstallationPermissionMetadata({
      app_id: 10,
      app_slug: 'vowen-app',
      id: 20,
      permissions: {
        actions: 'read',
        contents: 'write',
        issues: 'admin',
        metadata: 'invalid',
        unknown_key: 'read',
      },
      repository_selection: 'selected',
    }),
    {
      appId: 10,
      installationId: 20,
      permissions: {
        actions: 'read',
        contents: 'write',
        issues: 'admin',
      },
      repositoryAccessVerified: false,
      repositorySelection: 'selected',
      slug: 'vowen-app',
    },
  )

  assert.deepEqual(
    mod.appInstallationPermissionMetadata({
      app_id: 0,
      app_slug: 'Invalid Slug!',
      id: 20,
      repository_selection: 'other',
    }),
    {
      permissions: {},
      repositoryAccessVerified: false,
      repositorySelection: undefined,
      slug: undefined,
    },
  )
})

test('requestAppInstallationToken retries transient 5xx responses and returns otherwise', async t => {
  const sleeps: number[] = []
  let calls = 0
  const result = await mod.requestAppInstallationToken({
    body: '{"repositories":["r"]}',
    jwt: 'jwt-token',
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
      return { body: '{"token":"ok"}', status: 201 }
    },
    sleepImpl: async ms => {
      sleeps.push(ms)
    },
  })
  assert.equal(calls, 3)
  assert.deepEqual(sleeps, [1000, 2000])
  assert.deepEqual(result, { body: '{"token":"ok"}', status: 201 })

  let exhaustCalls = 0
  const exhausted = await mod.requestAppInstallationToken({
    body: '{}',
    jwt: 'jwt-token',
    method: 'POST',
    path: '/app/installations/1/access_tokens',
    requestImpl: async () => {
      exhaustCalls += 1
      return { body: 'still down', status: 504 }
    },
    sleepImpl: async () => {},
  })
  assert.equal(exhaustCalls, 3)
  assert.deepEqual(exhausted, { body: 'still down', status: 504 })

  const origSetTimeout = globalThis.setTimeout
  t.after(() => {
    globalThis.setTimeout = origSetTimeout
    mockState.httpsHandler = undefined
  })
  globalThis.setTimeout = ((cb: () => void) => {
    cb()
    return 0 as unknown as ReturnType<typeof setTimeout>
  }) as typeof setTimeout

  const recorded: RecordedRequest[] = []
  let httpsAttempt = 0
  mockState.httpsHandler = req => {
    recorded.push(req)
    httpsAttempt += 1
    if (httpsAttempt === 1) {
      return { response: { chunks: ['retry'], statusCode: 503 } }
    }
    return {
      response: { chunks: ['{"token":', '"ghs_x"}'], statusCode: 201 },
    }
  }

  const viaDefaultGh = await mod.requestAppInstallationToken({
    body: '{"repositories":["repo"]}',
    jwt: 'my-jwt',
    method: 'POST',
    path: '/app/installations/99/access_tokens',
  })
  assert.equal(httpsAttempt, 2)
  assert.deepEqual(viaDefaultGh, { body: '{"token":"ghs_x"}', status: 201 })
  assert.equal(recorded[0]?.body, '{"repositories":["repo"]}')
  const headers = recorded[0]?.options['headers'] as
    | Record<string, string>
    | undefined
  assert.equal(headers?.['content-type'], 'application/json')
})

test('default gh transport handles undefined statusCode, timeout, and socket error', async t => {
  t.after(() => {
    mockState.httpsHandler = undefined
  })

  mockState.httpsHandler = () => ({
    response: { chunks: ['{}'], statusCode: undefined },
  })
  const noStatus = await mod.requestAppInstallationToken({
    jwt: 'jwt',
    method: 'GET',
    path: '/orgs/acme/installation',
  })
  assert.deepEqual(noStatus, { body: '{}', status: 0 })

  mockState.httpsHandler = () => ({ triggerTimeout: true })
  await assert.rejects(
    () =>
      mod.requestAppInstallationToken({
        jwt: 'jwt',
        method: 'GET',
        path: '/orgs/acme/installation',
      }),
    /GET \/orgs\/acme\/installation timed out/,
  )

  mockState.httpsHandler = () => ({ emitError: new Error('socket reset') })
  await assert.rejects(
    () =>
      mod.requestAppInstallationToken({
        jwt: 'jwt',
        method: 'GET',
        path: '/orgs/acme/installation',
      }),
    /socket reset/,
  )
})

test('runAppInstallationMinter mints masked token and writes GITHUB_OUTPUT', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-mint-ok-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const outputFile = path.join(dir, 'github_output')

  await withCapturedIO({}, async ({ stdout }) => {
    await withEnv(
      {
        APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
        CLIENT_ID: 'Iv1.testclient',
        GITHUB_OUTPUT: outputFile,
        OWNER: 'acme',
        PERMISSIONS: '{"contents":"write"}',
        REPOSITORIES: 'repo-one,repo-two',
      },
      async () => {
        mockState.httpsHandler = req => {
          if (req.options['method'] === 'GET') {
            assert.equal(req.options['path'], '/orgs/acme/installation')
            return {
              response: {
                chunks: [
                  JSON.stringify({
                    app_id: 77,
                    app_slug: 'vowen-bot',
                    id: 88,
                    permissions: { contents: 'write', metadata: 'read' },
                  }),
                ],
                statusCode: 200,
              },
            }
          }
          assert.equal(req.options['method'], 'POST')
          assert.equal(
            req.options['path'],
            '/app/installations/88/access_tokens',
          )
          assert.deepEqual(JSON.parse(req.body), {
            permissions: { contents: 'write' },
            repositories: ['repo-one', 'repo-two'],
          })
          return {
            response: {
              chunks: [JSON.stringify({ token: 'ghs_secret_token' })],
              statusCode: 201,
            },
          }
        }

        await mod.runAppInstallationMinter()

        assert.deepEqual(stdout, ['::add-mask::ghs_secret_token\n'])
        assert.equal(
          readFileSync(outputFile, 'utf8'),
          'token=ghs_secret_token\napp-id=77\ninstallation-id=88\nslug=vowen-bot\n',
        )
      },
    )
  })
})

test('runAppInstallationMinter supports INSPECT_PERMISSIONS=1 and CREDENTIAL_ROLE=release', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-mint-modes-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const inspectFile = path.join(dir, 'inspect_output')
  await withEnv(
    {
      APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
      CLIENT_ID: 'Iv1.testclient',
      GITHUB_OUTPUT: inspectFile,
      INSPECT_PERMISSIONS: '1',
      OWNER: 'acme',
      REPOSITORIES: 'repo-one',
    },
    async () => {
      await mod.runAppInstallationMinter(async () => ({
        body: JSON.stringify({
          app_id: 1,
          app_slug: 'vowen-bot',
          id: 2,
          permissions: { contents: 'read' },
          repository_selection: 'all',
        }),
        status: 200,
      }))
      assert.deepEqual(JSON.parse(readFileSync(inspectFile, 'utf8')), {
        appId: 1,
        installationId: 2,
        permissions: { contents: 'read' },
        repositoryAccessVerified: false,
        repositorySelection: 'all',
        slug: 'vowen-bot',
      })
    },
  )

  const releaseFile = path.join(dir, 'release_output')
  await withCapturedIO({}, async ({ stdout }) => {
    await withEnv(
      {
        CREDENTIAL_ROLE: 'release',
        GITHUB_OUTPUT: releaseFile,
        OWNER: 'acme',
        REPOSITORIES: 'repo-one',
        VOWEN_RELEASE_APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
        VOWEN_RELEASE_CLIENT_ID: 'Iv1.release',
      },
      async () => {
        mockState.httpsHandler = req => {
          if (req.options['method'] === 'GET') {
            return {
              response: {
                chunks: [JSON.stringify({ app_id: 3, id: 4 })],
                statusCode: 200,
              },
            }
          }
          assert.deepEqual(JSON.parse(req.body), { repositories: ['repo-one'] })
          return {
            response: {
              chunks: [JSON.stringify({ token: 'ghs_release_tok' })],
              statusCode: 201,
            },
          }
        }

        await mod.runAppInstallationMinter()
        assert.deepEqual(stdout, [])
        assert.equal(
          readFileSync(releaseFile, 'utf8'),
          'token=ghs_release_tok\napp-id=3\ninstallation-id=4\n',
        )
      },
    )
  })
})

test('runAppInstallationMinter fails via die across error paths', async () => {
  // 1. Missing required env with default error output
  await withCapturedIO({}, async ({ stderr }) => {
    await withEnv({}, async () => {
      await assert.rejects(() => mod.runAppInstallationMinter(), ExitError)
      assert.match(stderr.join(''), /required env CLIENT_ID is not set/)
    })
  })

  // 2. Installation lookup non-200 in protected CREDENTIAL_ROLE mode
  await withCapturedIO({}, async ({ stderr }) => {
    await withEnv(
      {
        CREDENTIAL_ROLE: 'pr',
        OWNER: 'acme',
        REPOSITORIES: 'repo-one',
        VOWEN_PR_APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
        VOWEN_PR_CLIENT_ID: 'Iv1.pr',
      },
      async () => {
        await assert.rejects(
          () =>
            mod.runAppInstallationMinter(async () => ({
              body: 'not found',
              status: 404,
            })),
          ExitError,
        )
        assert.match(stderr.join(''), /Local App token mint failed/)
      },
    )
  })

  // 3. Installation lookup non-200 in INSPECT_PERMISSIONS=1 mode
  await withCapturedIO({}, async ({ stderr }) => {
    await withEnv(
      {
        APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
        CLIENT_ID: 'Iv1.test',
        INSPECT_PERMISSIONS: '1',
        OWNER: 'acme',
        REPOSITORIES: 'repo-one',
      },
      async () => {
        await assert.rejects(
          () =>
            mod.runAppInstallationMinter(async () => ({
              body: 'forbidden',
              status: 403,
            })),
          ExitError,
        )
        assert.match(stderr.join(''), /Local App token mint failed/)
      },
    )
  })

  // 4. Installation lookup non-200 in standard mode
  await withCapturedIO({}, async ({ stderr }) => {
    await withEnv(
      {
        APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
        CLIENT_ID: 'Iv1.test',
        OWNER: 'acme',
        REPOSITORIES: 'repo-one',
      },
      async () => {
        await assert.rejects(
          () =>
            mod.runAppInstallationMinter(async () => ({
              body: 'forbidden',
              status: 403,
            })),
          ExitError,
        )
        assert.match(stderr.join(''), /installation lookup failed: HTTP 403/)
      },
    )
  })

  // 5. Installation lookup missing numeric id
  await withCapturedIO({}, async ({ stderr }) => {
    await withEnv(
      {
        APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
        CLIENT_ID: 'Iv1.test',
        OWNER: 'acme',
        REPOSITORIES: 'repo-one',
      },
      async () => {
        await assert.rejects(
          () =>
            mod.runAppInstallationMinter(async () => ({
              body: '{}',
              status: 200,
            })),
          ExitError,
        )
        assert.match(stderr.join(''), /installation lookup returned no id/)
      },
    )
  })

  // 6. Missing permissions preflight shortfall (with app_slug missing -> '<app>')
  await withCapturedIO({}, async ({ stderr }) => {
    await withEnv(
      {
        APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
        CLIENT_ID: 'Iv1.test',
        OWNER: 'acme',
        PERMISSIONS: '{"contents":"write"}',
        REPOSITORIES: 'repo-one',
      },
      async () => {
        await assert.rejects(
          () =>
            mod.runAppInstallationMinter(async () => ({
              body: JSON.stringify({ id: 9, permissions: {} }),
              status: 200,
            })),
          ExitError,
        )
        assert.match(stderr.join(''), /the <app> GitHub App installation/)
      },
    )
  })

  // 7. Token mint non-201 (with app_slug missing -> '<app>')
  await withCapturedIO({}, async ({ stderr }) => {
    await withEnv(
      {
        APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
        CLIENT_ID: 'Iv1.test',
        OWNER: 'acme',
        REPOSITORIES: 'repo-one',
      },
      async () => {
        mockState.httpsHandler = () => ({
          response: { chunks: ['{}'], statusCode: 422 },
        })
        await assert.rejects(
          () =>
            mod.runAppInstallationMinter(async () => ({
              body: JSON.stringify({ id: 9 }),
              status: 200,
            })),
          ExitError,
        )
        assert.match(stderr.join(''), /token mint failed: HTTP 422/)
      },
    )
  })

  // 8. Token mint 201 with empty token
  await withCapturedIO({}, async ({ stderr }) => {
    await withEnv(
      {
        APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
        CLIENT_ID: 'Iv1.test',
        OWNER: 'acme',
        REPOSITORIES: 'repo-one',
      },
      async () => {
        mockState.httpsHandler = () => ({
          response: { chunks: ['{}'], statusCode: 201 },
        })
        await assert.rejects(
          () =>
            mod.runAppInstallationMinter(async () => ({
              body: JSON.stringify({ id: 9 }),
              status: 200,
            })),
          ExitError,
        )
        assert.match(stderr.join(''), /token mint returned no token/)
      },
    )
  })
})

test('CLI entry IIFE runs main when invoked as entry script and formats thrown values', async () => {
  assert.match(initStderr.join(''), /\[mint-app-token\]/)

  const workerCases: Array<{ expected: RegExp; thrownExpr: string }> = [
    { expected: /Unknown error/, thrownExpr: 'new Error("")' },
    { expected: /Unknown error/, thrownExpr: 'null' },
    { expected: /Unknown error/, thrownExpr: 'undefined' },
    { expected: /Unknown error/, thrownExpr: '""' },
    { expected: /Unknown error/, thrownExpr: '{}' },
    { expected: /string failure/, thrownExpr: '"string failure"' },
  ]

  await Promise.all(
    workerCases.map(
      ({ expected, thrownExpr }) =>
        new Promise<void>((resolve, reject) => {
          const workerCode = `
            import crypto from 'node:crypto'
            import { parentPort, workerData } from 'node:worker_threads'
            process.argv[1] = workerData.targetPath
            process.env.CLIENT_ID = 'Iv1.test'
            process.env.APP_PRIVATE_KEY = 'unused'
            process.env.OWNER = 'acme'
            process.env.REPOSITORIES = 'repo-one'
            crypto.createSign = () => { throw (${thrownExpr}) }
            const stderr = []
            process.stderr.write = chunk => {
              stderr.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'))
              return true
            }
            process.exit = code => {
              parentPort.postMessage({ code, stderr: stderr.join('') })
            }
            await import(workerData.targetUrl)
          `
          const worker = new Worker(workerCode, {
            eval: true,
            workerData: { targetPath: TARGET_PATH, targetUrl: TARGET_URL },
          })
          worker.on('message', (msg: { code: number; stderr: string }) => {
            try {
              assert.equal(msg.code, 1)
              assert.match(msg.stderr, expected)
              resolve()
            } catch (err) {
              reject(err)
            }
          })
          worker.on('error', reject)
        }),
    ),
  )
})
