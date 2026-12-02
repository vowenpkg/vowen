import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../../../../../template/base/universal/.github/actions/vowen/github-release-app-token/mint-app-installation-token.mts',
    import.meta.url,
  ),
)
const TARGET_URL = pathToFileURL(SCRIPT_PATH).href

const MOCK_HTTPS_KEY = Symbol.for('vowen.test.mintAppToken.httpsRequest')

interface MockResponseInit {
  body?: string
  statusCode?: number | undefined
}

interface CapturedRequest {
  body: string
  options: {
    headers: Record<string, string>
    host: string
    method: string
    path: string
    port: number
  }
}

type MockHttpsHandler = (
  options: CapturedRequest['options'],
  callback: (res: EventEmitter & { statusCode?: number | undefined }) => void,
) => EventEmitter & {
  destroy: (err?: Error) => void
  end: () => void
  setTimeout: (ms: number, cb: () => void) => void
  write: (chunk: string) => void
}

const globals = globalThis as Record<PropertyKey, unknown>

registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:mint-app-token-https') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function request(options, callback) {
  const fn = globalThis[Symbol.for('vowen.test.mintAppToken.httpsRequest')]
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
  resolve(specifier, context, nextResolve) {
    if (specifier === 'node:https' && context.parentURL === TARGET_URL) {
      return { shortCircuit: true, url: 'mock:mint-app-token-https' }
    }
    return nextResolve(specifier, context)
  },
})

const mod = (await import(TARGET_URL)) as {
  appCredentialEnvironment: (role: string | undefined) => {
    clientId: string
    privateKey: string
  }
  appInstallationIdentityOutputs: (installation: unknown) => string
  appInstallationPermissionMetadata: (installation: unknown) => {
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
  parsePermissions: (
    rawInput: string | undefined,
  ) => Record<string, string> | undefined
  parseRepositories: (rawInput: string | undefined) => string[]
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

const { privateKey: TEST_PRIVATE_KEY } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { format: 'pem', type: 'pkcs8' },
  publicKeyEncoding: { format: 'pem', type: 'spki' },
})

const ENV_KEYS = [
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
] as const

function snapshotEnv(): Record<string, string | undefined> {
  const saved: Record<string, string | undefined> = {}
  for (const key of ENV_KEYS) {
    saved[key] = process.env[key]
  }
  return saved
}

function restoreEnv(saved: Record<string, string | undefined>): void {
  for (const key of ENV_KEYS) {
    const value = saved[key]
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
}

function clearTargetEnv(): void {
  for (const key of ENV_KEYS) {
    delete process.env[key]
  }
}

function createHttpsMock(
  responder: (req: CapturedRequest) => {
    delayTimeout?: boolean
    error?: unknown
    response?: MockResponseInit
  },
): { calls: CapturedRequest[]; handler: MockHttpsHandler } {
  const calls: CapturedRequest[] = []
  const handler: MockHttpsHandler = (options, callback) => {
    const req = new EventEmitter() as EventEmitter & {
      destroy: (err?: Error) => void
      end: () => void
      setTimeout: (ms: number, cb: () => void) => void
      write: (chunk: string) => void
    }
    let body = ''
    let timeoutCb: (() => void) | undefined
    req.write = (chunk: string) => {
      body += chunk
    }
    req.setTimeout = (_ms: number, cb: () => void) => {
      timeoutCb = cb
    }
    req.destroy = (err?: Error) => {
      queueMicrotask(() => {
        req.emit('error', err ?? new Error('destroyed'))
      })
    }
    req.end = () => {
      const captured: CapturedRequest = { body, options }
      calls.push(captured)
      const outcome = responder(captured)
      if (outcome.delayTimeout) {
        queueMicrotask(() => {
          timeoutCb?.()
        })
        return
      }
      if ('error' in outcome) {
        queueMicrotask(() => {
          req.emit('error', outcome.error)
        })
        return
      }
      const res = new EventEmitter() as EventEmitter & {
        statusCode?: number | undefined
      }
      res.statusCode = outcome.response?.statusCode
      queueMicrotask(() => {
        callback(res)
        if (outcome.response?.body !== undefined) {
          res.emit('data', Buffer.from(outcome.response.body, 'utf8'))
        }
        res.emit('end')
      })
    }
    return req
  }
  return { calls, handler }
}

class ExitError extends Error {
  readonly code: number

  constructor(code: number) {
    super(`process.exit(${code})`)
    this.code = code
  }
}

function withProcessMocks<T>(
  t: test.TestContext,
  fn: (io: { stderr: string[]; stdout: string[] }) => Promise<T> | T,
): Promise<T> {
  const saved = snapshotEnv()
  const stderr: string[] = []
  const stdout: string[] = []
  const prevExit = process.exit
  const prevStderr = process.stderr.write
  const prevStdout = process.stdout.write

  process.stderr.write = ((chunk: string | Uint8Array): boolean => {
    stderr.push(String(chunk))
    return true
  }) as typeof process.stderr.write
  process.stdout.write = ((chunk: string | Uint8Array): boolean => {
    stdout.push(String(chunk))
    return true
  }) as typeof process.stdout.write
  process.exit = ((code?: number): never => {
    throw new ExitError(code ?? 0)
  }) as typeof process.exit

  t.after(() => {
    process.exit = prevExit
    process.stderr.write = prevStderr
    process.stdout.write = prevStdout
    delete globals[MOCK_HTTPS_KEY]
    restoreEnv(saved)
  })

  return Promise.resolve(fn({ stderr, stdout }))
}

type CliScenario =
  | 'error-empty'
  | 'error-message'
  | 'error-null'
  | 'error-object'
  | 'error-string'
  | 'success'

async function runCliWorker(scenario: CliScenario): Promise<{
  exitCode: number
  output: string
  stderr: string
  stdout: string
}> {
  return await new Promise((resolve, reject) => {
    const worker = new Worker(
      `
      import { EventEmitter } from 'node:events'
      import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
      import { registerHooks } from 'node:module'
      import os from 'node:os'
      import path from 'node:path'
      import process from 'node:process'
      import { parentPort, workerData } from 'node:worker_threads'

      const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-mint-cli-'))
      const outputPath = path.join(dir, 'github-output.txt')

      for (const key of workerData.envKeys) {
        delete process.env[key]
      }
      process.env['CLIENT_ID'] = 'Iv1.cli'
      process.env['APP_PRIVATE_KEY'] = workerData.privateKey
      process.env['OWNER'] = 'acme'
      process.env['REPOSITORIES'] = 'widget'
      process.env['GITHUB_OUTPUT'] = outputPath
      process.argv[1] = workerData.targetPath

      const stdout = []
      const stderr = []
      process.stdout.write = chunk => {
        stdout.push(String(chunk))
        return true
      }
      process.stderr.write = chunk => {
        stderr.push(String(chunk))
        return true
      }

      let settled = false
      const finish = exitCode => {
        if (settled) return
        settled = true
        let output = ''
        try {
          output = readFileSync(outputPath, 'utf8')
        } catch {}
        rmSync(dir, { recursive: true, force: true })
        parentPort.postMessage({
          exitCode,
          output,
          stderr: stderr.join(''),
          stdout: stdout.join(''),
        })
      }

      process.exit = code => {
        finish(code ?? 0)
      }

      const sym = Symbol.for('vowen.test.mintAppToken.workerHttps')
      globalThis[sym] = (options, callback) => {
        const req = new EventEmitter()
        req.write = () => {}
        req.setTimeout = () => {}
        req.destroy = () => {}
        req.end = () => {
          const scenario = workerData.scenario
          if (scenario === 'error-message') {
            queueMicrotask(() => req.emit('error', new Error('network down')))
            return
          }
          if (scenario === 'error-empty') {
            queueMicrotask(() => req.emit('error', new Error('')))
            return
          }
          if (scenario === 'error-null') {
            queueMicrotask(() => req.emit('error', null))
            return
          }
          if (scenario === 'error-object') {
            queueMicrotask(() => req.emit('error', {}))
            return
          }
          if (scenario === 'error-string') {
            queueMicrotask(() => req.emit('error', 'raw string error'))
            return
          }
          const res = new EventEmitter()
          const isInstall = options.method === 'GET'
          res.statusCode = isInstall ? 200 : 201
          const body = isInstall
            ? JSON.stringify({ app_id: 1, app_slug: 'vowen', id: 2 })
            : JSON.stringify({ token: 'ghs_worker_token' })
          queueMicrotask(() => {
            callback(res)
            res.emit('data', Buffer.from(body, 'utf8'))
            res.emit('end')
          })
        }
        return req
      }

      registerHooks({
        load(url, context, nextLoad) {
          if (url === 'mock:worker-https') {
            return {
              format: 'module',
              shortCircuit: true,
              source: \`export function request(options, callback) {
                return globalThis[Symbol.for('vowen.test.mintAppToken.workerHttps')](options, callback)
              }\`,
            }
          }
          return nextLoad(url, context)
        },
        resolve(specifier, context, nextResolve) {
          if (specifier === 'node:https' && context.parentURL === workerData.targetUrl) {
            return { shortCircuit: true, url: 'mock:worker-https' }
          }
          return nextResolve(specifier, context)
        },
      })

      await import(workerData.targetUrl)
      if (workerData.scenario === 'success') {
        await new Promise(resolve => setTimeout(resolve, 25))
        finish(0)
      }
      `,
      {
        eval: true,
        type: 'module',
        workerData: {
          envKeys: ENV_KEYS,
          privateKey: TEST_PRIVATE_KEY,
          scenario,
          targetPath: SCRIPT_PATH,
          targetUrl: TARGET_URL,
        },
      },
    )
    worker.once('message', msg => {
      resolve(
        msg as {
          exitCode: number
          output: string
          stderr: string
          stdout: string
        },
      )
    })
    worker.once('error', reject)
    worker.once('exit', code => {
      if (code !== 0) {
        reject(new Error(`Worker exited with code ${code}`))
      }
    })
  })
}

test('CLI entrypoint formats Error, empty Error, null, object, string, and succeeds', async () => {
  const errMsg = await runCliWorker('error-message')
  assert.equal(errMsg.exitCode, 1)
  assert.match(errMsg.stderr, /\[mint-app-token\] network down/u)

  const errEmpty = await runCliWorker('error-empty')
  assert.equal(errEmpty.exitCode, 1)
  assert.match(errEmpty.stderr, /\[mint-app-token\] Unknown error/u)

  const errNull = await runCliWorker('error-null')
  assert.equal(errNull.exitCode, 1)
  assert.match(errNull.stderr, /\[mint-app-token\] Unknown error/u)

  const errObj = await runCliWorker('error-object')
  assert.equal(errObj.exitCode, 1)
  assert.match(errObj.stderr, /\[mint-app-token\] Unknown error/u)

  const errStr = await runCliWorker('error-string')
  assert.equal(errStr.exitCode, 1)
  assert.match(errStr.stderr, /\[mint-app-token\] raw string error/u)

  const ok = await runCliWorker('success')
  assert.equal(ok.exitCode, 0)
  assert.equal(ok.stdout, '::add-mask::ghs_worker_token\n')
  assert.equal(
    ok.output,
    'token=ghs_worker_token\napp-id=1\ninstallation-id=2\nslug=vowen\n',
  )
})

test('parsePermissions handles blank, invalid, non-object, empty, and valid inputs', () => {
  assert.equal(mod.parsePermissions(undefined), undefined)
  assert.equal(mod.parsePermissions(''), undefined)
  assert.equal(mod.parsePermissions('   \n\t '), undefined)

  assert.throws(
    () => mod.parsePermissions('{bad'),
    /PERMISSIONS is not valid JSON/u,
  )
  for (const invalid of ['null', '[]', '"read"', '42', '{}']) {
    assert.throws(
      () => mod.parsePermissions(invalid),
      /PERMISSIONS must be a non-empty JSON object/u,
    )
  }

  assert.deepEqual(mod.parsePermissions(' {"contents":"write"} '), {
    contents: 'write',
  })
})

test('formatAppPermissionLabel formats snake_case scopes', () => {
  assert.equal(mod.formatAppPermissionLabel('pull_requests'), 'Pull requests')
  assert.equal(mod.formatAppPermissionLabel('contents'), 'Contents')
})

test('findMissingAppPermissions compares requested vs granted ranks in sorted order', () => {
  assert.deepEqual(mod.findMissingAppPermissions(), [])
  assert.deepEqual(
    mod.findMissingAppPermissions({
      granted: { contents: 'admin', issues: 'write', metadata: 'read' },
      requested: {
        contents: 'write',
        issues: 'write',
        metadata: 'read',
        unknown_scope: 'unknown_level',
      },
    }),
    [],
  )
  assert.deepEqual(
    mod.findMissingAppPermissions({
      granted: { pull_requests: 'read' },
      requested: {
        actions: 'read',
        pull_requests: 'write',
      },
    }),
    [
      { granted: undefined, scope: 'actions', wanted: 'read' },
      { granted: 'read', scope: 'pull_requests', wanted: 'write' },
    ],
  )
})

test('formatAppPermissionShortfall formats defaults and missing read/write entries', () => {
  const emptyText = mod.formatAppPermissionShortfall()
  assert.match(
    emptyText,
    /the {2}GitHub App installation on {2}does not grant/u,
  )

  const text = mod.formatAppPermissionShortfall({
    missing: [
      { granted: undefined, scope: 'contents', wanted: 'read' },
      { granted: 'read', scope: 'pull_requests', wanted: 'write' },
    ],
    owner: 'acme',
    slug: 'vowen-bot',
  })
  assert.match(text, /contents = <not granted>; wanted read\./u)
  assert.match(text, /Contents -> Read-only/u)
  assert.match(text, /pull_requests = read; wanted write\./u)
  assert.match(text, /Pull requests -> Read and write/u)
  assert.match(text, /Ask the vowen-bot App owner/u)
})

test('formatAppTokenMintFailure covers 5xx, 422, and other 4xx statuses', () => {
  const serverErr = mod.formatAppTokenMintFailure({
    installationId: 7,
    owner: 'acme',
    slug: 'vowen-bot',
    status: 503,
  })
  assert.match(serverErr, /HTTP 503/u)
  assert.match(serverErr, /GitHub returned a server error/u)

  const unprocessable = mod.formatAppTokenMintFailure({
    installationId: 7,
    owner: 'acme',
    slug: 'vowen-bot',
    status: 422,
  })
  assert.match(unprocessable, /HTTP 422/u)
  assert.match(
    unprocessable,
    /GitHub rejected the requested repositories or permissions/u,
  )

  const forbidden = mod.formatAppTokenMintFailure({
    installationId: 7,
    owner: 'acme',
    slug: 'vowen-bot',
    status: 403,
  })
  assert.match(forbidden, /HTTP 403/u)
  assert.match(forbidden, /GitHub rejected the installation-token request/u)
})

test('parseRepositories splits comma/newline names and rejects blank inputs', () => {
  assert.throws(() => mod.parseRepositories(undefined), /Saw: a blank value/u)
  assert.throws(() => mod.parseRepositories('   '), /Saw: a blank value/u)
  assert.throws(() => mod.parseRepositories(' , \n , '), /Saw: no repository/u)
  assert.deepEqual(mod.parseRepositories('alpha, beta\n gamma , '), [
    'alpha',
    'beta',
    'gamma',
  ])
})

test('appCredentialEnvironment maps default, pr, release, and rejects invalid role', () => {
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
    /App credential role is invalid/u,
  )
})

test('appInstallationIdentityOutputs and appInstallationPermissionMetadata extract fields safely', () => {
  assert.equal(mod.appInstallationIdentityOutputs(undefined), '')
  assert.equal(mod.appInstallationIdentityOutputs({ app_id: 0, id: 10 }), '')
  assert.equal(mod.appInstallationIdentityOutputs({ app_id: 10, id: -1 }), '')
  assert.equal(mod.appInstallationIdentityOutputs({ app_id: 10, id: 1.5 }), '')
  assert.equal(
    mod.appInstallationIdentityOutputs({ app_id: 12, id: 34 }),
    'app-id=12\ninstallation-id=34\n',
  )

  assert.deepEqual(mod.appInstallationPermissionMetadata(undefined), {
    permissions: {},
    repositoryAccessVerified: false,
    repositorySelection: undefined,
    slug: undefined,
  })

  assert.deepEqual(
    mod.appInstallationPermissionMetadata({
      app_id: 100,
      app_slug: 'vowen-release-app',
      id: 200,
      permissions: {
        contents: 'write',
        ignored_extra: 'write',
        issues: 'invalid',
        metadata: 'read',
        pull_requests: 'admin',
      },
      repository_selection: 'selected',
    }),
    {
      appId: 100,
      installationId: 200,
      permissions: {
        contents: 'write',
        metadata: 'read',
        pull_requests: 'admin',
      },
      repositoryAccessVerified: false,
      repositorySelection: 'selected',
      slug: 'vowen-release-app',
    },
  )

  assert.deepEqual(
    mod.appInstallationPermissionMetadata({
      app_slug: 'Invalid_Slug!',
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

test('requestAppInstallationToken retries transient 5xx responses and uses default gh/sleep', async t => {
  const sleepCalls: number[] = []
  let attempts = 0
  const retried = await mod.requestAppInstallationToken({
    body: '{"repositories":["r"]}',
    jwt: 'jwt-token',
    method: 'POST',
    path: '/app/installations/1/access_tokens',
    requestImpl: async () => {
      attempts += 1
      if (attempts < 3) {
        return { body: 'transient', status: 502 }
      }
      return { body: '{"token":"tok"}', status: 201 }
    },
    sleepImpl: async ms => {
      sleepCalls.push(ms)
    },
  })
  assert.equal(retried.status, 201)
  assert.deepEqual(sleepCalls, [1000, 2000])

  const origSetTimeout = globalThis.setTimeout
  const timeoutDelays: number[] = []
  let httpsAttempt = 0
  const mock = createHttpsMock(() => {
    httpsAttempt += 1
    return {
      response: {
        body: 'unavailable',
        statusCode: httpsAttempt === 1 ? 500 : 504,
      },
    }
  })
  globals[MOCK_HTTPS_KEY] = mock.handler
  globalThis.setTimeout = ((cb: () => void, ms?: number) => {
    timeoutDelays.push(ms ?? 0)
    queueMicrotask(cb)
    return 0 as unknown as ReturnType<typeof setTimeout>
  }) as typeof setTimeout

  t.after(() => {
    globalThis.setTimeout = origSetTimeout
    delete globals[MOCK_HTTPS_KEY]
  })

  const exhausted = await mod.requestAppInstallationToken({
    body: '{"repositories":["r"]}',
    jwt: 'jwt-token',
    method: 'POST',
    path: '/app/installations/1/access_tokens',
  })
  assert.equal(exhausted.status, 504)
  assert.equal(mock.calls.length, 3)
  assert.deepEqual(timeoutDelays, [1000, 2000])
})

test('gh request handles missing statusCode and request timeout', async t => {
  const timeoutMock = createHttpsMock(req => {
    if (req.options.path === '/empty-status') {
      return { response: { statusCode: undefined } }
    }
    return { delayTimeout: true }
  })
  globals[MOCK_HTTPS_KEY] = timeoutMock.handler
  t.after(() => {
    delete globals[MOCK_HTTPS_KEY]
  })

  const zeroStatus = await mod.requestAppInstallationToken({
    jwt: 'jwt-token',
    method: 'GET',
    path: '/empty-status',
  })
  assert.equal(zeroStatus.status, 0)
  assert.equal(zeroStatus.body, '')

  await assert.rejects(
    () =>
      mod.requestAppInstallationToken({
        jwt: 'jwt-token',
        method: 'GET',
        path: '/slow',
      }),
    /GET \/slow timed out/u,
  )
})

test('runAppInstallationMinter mints token, masks stdout, and writes GITHUB_OUTPUT', async t => {
  await withProcessMocks(t, async ({ stdout }) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-mint-token-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const outputFile = path.join(dir, 'github-output.txt')

    clearTargetEnv()
    process.env['CLIENT_ID'] = 'Iv1.12345'
    process.env['APP_PRIVATE_KEY'] = TEST_PRIVATE_KEY
    process.env['OWNER'] = 'acme/org'
    process.env['PERMISSIONS'] = '{"contents":"write"}'
    process.env['REPOSITORIES'] = 'repo-a,repo-b'
    process.env['GITHUB_OUTPUT'] = outputFile

    const httpsMock = createHttpsMock(req => {
      if (req.options.method === 'GET') {
        assert.equal(req.options.path, '/orgs/acme%2Forg/installation')
        assert.equal(req.options.headers['content-type'], undefined)
        return {
          response: {
            body: JSON.stringify({
              app_id: 99,
              app_slug: 'vowen-release',
              id: 555,
              permissions: { contents: 'write', metadata: 'read' },
            }),
            statusCode: 200,
          },
        }
      }
      assert.equal(req.options.method, 'POST')
      assert.equal(req.options.path, '/app/installations/555/access_tokens')
      assert.equal(req.options.headers['content-type'], 'application/json')
      assert.deepEqual(JSON.parse(req.body), {
        permissions: { contents: 'write' },
        repositories: ['repo-a', 'repo-b'],
      })
      return {
        response: {
          body: JSON.stringify({ token: 'ghs_secret_token' }),
          statusCode: 201,
        },
      }
    })
    globals[MOCK_HTTPS_KEY] = httpsMock.handler

    await mod.runAppInstallationMinter()

    assert.deepEqual(stdout, ['::add-mask::ghs_secret_token\n'])
    const written = readFileSync(outputFile, 'utf8')
    assert.equal(
      written,
      'token=ghs_secret_token\napp-id=99\ninstallation-id=555\nslug=vowen-release\n',
    )
  })
})

test('runAppInstallationMinter supports CREDENTIAL_ROLE and INSPECT_PERMISSIONS=1', async t => {
  await withProcessMocks(t, async ({ stdout }) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-mint-inspect-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const inspectOutput = path.join(dir, 'inspect-output.txt')

    clearTargetEnv()
    process.env['CREDENTIAL_ROLE'] = 'release'
    process.env['VOWEN_RELEASE_CLIENT_ID'] = 'Iv1.release'
    process.env['VOWEN_RELEASE_APP_PRIVATE_KEY'] = TEST_PRIVATE_KEY
    process.env['OWNER'] = 'acme'
    process.env['REPOSITORIES'] = 'repo-a'
    process.env['INSPECT_PERMISSIONS'] = '1'
    process.env['GITHUB_OUTPUT'] = inspectOutput

    await mod.runAppInstallationMinter(async () => ({
      body: JSON.stringify({
        app_id: 11,
        app_slug: 'vowen-release',
        id: 22,
        permissions: { contents: 'write' },
        repository_selection: 'all',
      }),
      status: 200,
    }))

    assert.deepEqual(stdout, [])
    assert.deepEqual(JSON.parse(readFileSync(inspectOutput, 'utf8')), {
      appId: 11,
      installationId: 22,
      permissions: { contents: 'write' },
      repositoryAccessVerified: false,
      repositorySelection: 'all',
      slug: 'vowen-release',
    })

    const roleOutput = path.join(dir, 'role-output.txt')
    delete process.env['INSPECT_PERMISSIONS']
    process.env['GITHUB_OUTPUT'] = roleOutput

    const httpsMock = createHttpsMock(() => ({
      response: {
        body: JSON.stringify({ token: 'ghs_role_token' }),
        statusCode: 201,
      },
    }))
    globals[MOCK_HTTPS_KEY] = httpsMock.handler

    await mod.runAppInstallationMinter(async () => ({
      body: JSON.stringify({ id: 33 }),
      status: 200,
    }))

    assert.deepEqual(stdout, [])
    assert.equal(readFileSync(roleOutput, 'utf8'), 'token=ghs_role_token\n')
    assert.deepEqual(JSON.parse(httpsMock.calls[0]?.body ?? '{}'), {
      repositories: ['repo-a'],
    })
  })
})

test('runAppInstallationMinter exits via die on missing env, lookup failures, shortfall, and mint failures', async t => {
  await withProcessMocks(t, async ({ stderr }) => {
    clearTargetEnv()
    await assert.rejects(
      () => mod.runAppInstallationMinter(),
      (err: unknown) => err instanceof ExitError && err.code === 1,
    )
    assert.match(stderr.join(''), /required env CLIENT_ID is not set/u)

    stderr.length = 0
    process.env['CREDENTIAL_ROLE'] = 'pr'
    await assert.rejects(
      () => mod.runAppInstallationMinter(),
      (err: unknown) => err instanceof ExitError && err.code === 1,
    )
    assert.match(stderr.join(''), /Local App token mint failed/u)

    delete process.env['CREDENTIAL_ROLE']
    process.env['CLIENT_ID'] = 'Iv1.test'
    process.env['APP_PRIVATE_KEY'] = TEST_PRIVATE_KEY
    process.env['OWNER'] = 'acme'
    process.env['REPOSITORIES'] = 'repo-a'
    stderr.length = 0

    await assert.rejects(
      () =>
        mod.runAppInstallationMinter(async () => ({
          body: '{"message":"Not Found"}',
          status: 404,
        })),
      (err: unknown) => err instanceof ExitError && err.code === 1,
    )
    assert.match(stderr.join(''), /installation lookup failed: HTTP 404/u)

    stderr.length = 0
    await assert.rejects(
      () =>
        mod.runAppInstallationMinter(async () => ({
          body: JSON.stringify({ app_slug: 'vowen' }),
          status: 200,
        })),
      (err: unknown) => err instanceof ExitError && err.code === 1,
    )
    assert.match(stderr.join(''), /installation lookup returned no id/u)

    stderr.length = 0
    process.env['PERMISSIONS'] = '{"contents":"write"}'
    await assert.rejects(
      () =>
        mod.runAppInstallationMinter(async () => ({
          body: JSON.stringify({ id: 44, permissions: { contents: 'read' } }),
          status: 200,
        })),
      (err: unknown) => err instanceof ExitError && err.code === 1,
    )
    assert.match(stderr.join(''), /the <app> GitHub App installation/u)

    stderr.length = 0
    delete process.env['PERMISSIONS']
    globals[MOCK_HTTPS_KEY] = createHttpsMock(() => ({
      response: { body: '{"message":"bad"}', statusCode: 422 },
    })).handler

    await assert.rejects(
      () =>
        mod.runAppInstallationMinter(async () => ({
          body: JSON.stringify({ id: 44 }),
          status: 200,
        })),
      (err: unknown) => err instanceof ExitError && err.code === 1,
    )
    assert.match(stderr.join(''), /token mint failed: HTTP 422/u)
    assert.match(stderr.join(''), /Ask the <app> App owner/u)

    stderr.length = 0
    globals[MOCK_HTTPS_KEY] = createHttpsMock(() => ({
      response: { body: '{}', statusCode: 201 },
    })).handler

    await assert.rejects(
      () =>
        mod.runAppInstallationMinter(async () => ({
          body: JSON.stringify({ app_slug: 'vowen', id: 44 }),
          status: 200,
        })),
      (err: unknown) => err instanceof ExitError && err.code === 1,
    )
    assert.match(stderr.join(''), /token mint returned no token/u)
  })
})
