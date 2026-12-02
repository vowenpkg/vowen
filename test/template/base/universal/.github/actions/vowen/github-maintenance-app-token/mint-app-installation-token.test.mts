import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test, { type TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'

const TARGET_PATH = path.resolve(
  import.meta.dirname,
  '../../../../../../../../template/base/universal/.github/actions/vowen/github-maintenance-app-token/mint-app-installation-token.mts',
)
const TARGET_URL = pathToFileURL(TARGET_PATH).href

const MOCK_STATE_SYMBOL = Symbol.for(
  'vowen.test.mintAppInstallationToken.mockState',
)

interface MockRequestRecord {
  options: {
    headers: Record<string, string>
    host: string
    method: string
    path: string
    port: number
  }
  written: unknown[]
  req: EventEmitter & {
    destroy: (err?: unknown) => void
    end: () => void
    setTimeout: (ms: number, cb: () => void) => void
    timeoutMs?: number
    triggerTimeout: () => void
    write: (chunk: unknown) => void
  }
  onResponse: (res: EventEmitter & { statusCode?: number }) => void
}

type HttpsMockHandler = (record: MockRequestRecord) => void

interface MockState {
  env: Record<string, string | undefined>
  httpsHandler: HttpsMockHandler | undefined
  stderr: string[]
  stdout: string[]
}

class ExitSignal extends Error {
  readonly code: number | undefined

  constructor(code?: number) {
    super(`process.exit(${String(code)})`)
    this.code = code
  }
}

const mockState: MockState = {
  env: {},
  httpsHandler: undefined,
  stderr: [],
  stdout: [],
}
;(globalThis as Record<symbol, unknown>)[MOCK_STATE_SYMBOL] = mockState

const mockHttpsUrl = `data:text/javascript,${encodeURIComponent(`
import { EventEmitter } from 'node:events'

const sym = Symbol.for('vowen.test.mintAppInstallationToken.mockState')

export function request(options, onResponse) {
  const written = []
  let timeoutCb
  const req = new EventEmitter()
  req.setTimeout = (ms, cb) => {
    req.timeoutMs = ms
    timeoutCb = cb
    return req
  }
  req.triggerTimeout = () => {
    if (timeoutCb) timeoutCb()
  }
  req.destroy = err => {
    queueMicrotask(() => req.emit('error', err))
    return req
  }
  req.write = chunk => {
    written.push(chunk)
  }
  req.end = () => {
    const handler = globalThis[sym]?.httpsHandler
    if (!handler) {
      queueMicrotask(() => req.emit('error', new Error('No mock HTTPS handler registered')))
      return
    }
    handler({ options, written, req, onResponse })
  }
  return req
}
`)}`

const mockProcessUrl = `data:text/javascript,${encodeURIComponent(`
import realProcess from 'node:process'

const sym = Symbol.for('vowen.test.mintAppInstallationToken.mockState')

class MockExitError extends Error {
  constructor(code) {
    super('process.exit(' + String(code) + ')')
    this.code = code
    this.isMockExit = true
  }
}

export default {
  get argv() {
    return realProcess.argv
  },
  get env() {
    return globalThis[sym].env
  },
  exit(code) {
    throw new MockExitError(code)
  },
  stderr: {
    write(chunk) {
      globalThis[sym].stderr.push(String(chunk))
      return true
    },
  },
  stdout: {
    write(chunk) {
      globalThis[sym].stdout.push(String(chunk))
      return true
    },
  },
}
`)}`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === 'node:https') {
        return { shortCircuit: true, url: mockHttpsUrl }
      }
      if (specifier === 'node:process') {
        return { shortCircuit: true, url: mockProcessUrl }
      }
    }
    return nextResolve(specifier, context)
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
} =
  await import('../../../../../../../../template/base/universal/.github/actions/vowen/github-maintenance-app-token/mint-app-installation-token.mts')

const { privateKey: TEST_PRIVATE_KEY, publicKey: TEST_PUBLIC_KEY } =
  crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
const TEST_PRIVATE_PEM = TEST_PRIVATE_KEY.export({
  format: 'pem',
  type: 'pkcs8',
}) as string

function isMockExit(err: unknown): boolean {
  return (
    err instanceof ExitSignal ||
    (err instanceof Error &&
      (err as Error & { isMockExit?: boolean }).isMockExit === true)
  )
}

function resetMockState(
  t: TestContext,
  env: Record<string, string | undefined>,
  httpsHandler?: HttpsMockHandler,
): { stderr: string[]; stdout: string[] } {
  mockState.env = { ...env }
  mockState.httpsHandler = httpsHandler
  mockState.stderr = []
  mockState.stdout = []
  t.after(() => {
    mockState.env = {}
    mockState.httpsHandler = undefined
    mockState.stderr = []
    mockState.stdout = []
  })
  return { stderr: mockState.stderr, stdout: mockState.stdout }
}

function sendJsonResponse(
  record: MockRequestRecord,
  statusCode: number | undefined,
  body: string | string[],
): void {
  const res = new EventEmitter() as EventEmitter & { statusCode?: number }
  res.statusCode = statusCode
  record.onResponse(res)
  queueMicrotask(() => {
    const parts = Array.isArray(body) ? body : [body]
    for (const part of parts) {
      res.emit('data', Buffer.from(part, 'utf8'))
    }
    res.emit('end')
  })
}

function makeTempOutputFile(t: TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-mint-app-token-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return path.join(dir, 'github-output.txt')
}

async function runCliWorker(options: {
  env: Record<string, string | undefined>
  scenario:
    | 'error-blank-string'
    | 'error-empty'
    | 'error-message'
    | 'error-null'
    | 'error-object'
    | 'error-string'
    | 'success'
}): Promise<{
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

      const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-mint-cli-worker-'))
      const outputPath = path.join(dir, 'github-output.txt')

      for (const [key, value] of Object.entries(workerData.env)) {
        if (value === undefined) {
          delete process.env[key]
        } else {
          process.env[key] = value
        }
      }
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
      let settleTimer
      const finish = exitCode => {
        if (settled) return
        settled = true
        clearTimeout(settleTimer)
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

      const sym = Symbol.for('vowen.test.mintAppInstallationToken.mockState')
      globalThis[sym] = {
        httpsHandler: ({ options, req, onResponse }) => {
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
          if (scenario === 'error-blank-string') {
            queueMicrotask(() => req.emit('error', ''))
            return
          }
          if (scenario === 'error-string') {
            queueMicrotask(() => req.emit('error', 'raw failure'))
            return
          }

          const res = new EventEmitter()
          if (options.method === 'GET') {
            res.statusCode = 200
            onResponse(res)
            queueMicrotask(() => {
              res.emit('data', Buffer.from(JSON.stringify({
                app_id: 77,
                app_slug: 'vowen-app',
                id: 88,
                permissions: { contents: 'write' },
              })))
              res.emit('end')
            })
            return
          }
          res.statusCode = 201
          onResponse(res)
          queueMicrotask(() => {
            res.emit('data', Buffer.from(JSON.stringify({ token: 'ghs_worker_tok' })))
            res.emit('end')
          })
        },
      }

      registerHooks({
        resolve(specifier, context, nextResolve) {
          if (context.parentURL === workerData.targetUrl && specifier === 'node:https') {
            return { shortCircuit: true, url: workerData.mockHttpsUrl }
          }
          return nextResolve(specifier, context)
        },
      })

      await import(workerData.targetUrl)
      // Allow the entrypoint async IIFE microtasks/IO to settle in the success case
      settleTimer = setTimeout(() => finish(0), 50)
      `,
      {
        eval: true,
        workerData: {
          env: options.env,
          mockHttpsUrl,
          scenario: options.scenario,
          targetPath: TARGET_PATH,
          targetUrl: TARGET_URL,
        },
      },
    )
    worker.on('message', resolve)
    worker.on('error', reject)
  })
}

test('parsePermissions handles blank, valid, malformed, and non-object inputs', () => {
  assert.equal(parsePermissions(undefined), undefined)
  assert.equal(parsePermissions(''), undefined)
  assert.equal(parsePermissions('   \n\t '), undefined)

  assert.deepEqual(parsePermissions(' {"contents":"write","issues":"read"} '), {
    contents: 'write',
    issues: 'read',
  })

  assert.throws(
    () => parsePermissions('{bad json'),
    /PERMISSIONS is not valid JSON/,
  )

  for (const invalid of ['null', '[]', '123', '"read"', '{}']) {
    assert.throws(
      () => parsePermissions(invalid),
      /PERMISSIONS must be a non-empty JSON object/,
    )
  }
})

test('formatAppPermissionLabel formats snake_case permission keys', () => {
  assert.equal(formatAppPermissionLabel('pull_requests'), 'Pull requests')
  assert.equal(formatAppPermissionLabel('contents'), 'Contents')
  assert.equal(formatAppPermissionLabel('security_events'), 'Security events')
})

test('findMissingAppPermissions detects unsatisfied and missing scopes sorted by name', () => {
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
      granted: {
        actions: 'read',
        pull_requests: 'read',
        unknown_granted: 'weird',
      },
      requested: {
        actions: 'admin',
        deployments: 'read',
        pull_requests: 'write',
        unknown_wanted: 'custom',
      },
    }),
    [
      { granted: 'read', scope: 'actions', wanted: 'admin' },
      { granted: undefined, scope: 'deployments', wanted: 'read' },
      { granted: 'read', scope: 'pull_requests', wanted: 'write' },
    ],
  )
})

test('formatAppPermissionShortfall formats default and populated shortfalls', () => {
  const emptyText = formatAppPermissionShortfall(undefined)
  assert.match(emptyText, /the  GitHub App installation on  does not grant/)

  const text = formatAppPermissionShortfall({
    missing: [
      { granted: undefined, scope: 'contents', wanted: 'read' },
      { granted: 'read', scope: 'pull_requests', wanted: 'write' },
    ],
    owner: 'acme',
    slug: 'vowen-bot',
  })
  assert.match(text, /vowen-bot GitHub App installation on acme/)
  assert.match(text, /contents = <not granted>; wanted read\./)
  assert.match(text, /pull_requests = read; wanted write\./)
  assert.match(text, /Contents -> Read-only/)
  assert.match(text, /Pull requests -> Read and write/)
})

test('formatAppTokenMintFailure handles 5xx, 422, and other 4xx statuses', () => {
  const serverErr = formatAppTokenMintFailure({
    installationId: 42,
    owner: 'acme',
    slug: 'vowen-app',
    status: 503,
  })
  assert.match(serverErr, /HTTP 503/)
  assert.match(serverErr, /Do not expand App permissions/)

  const unprocessable = formatAppTokenMintFailure({
    installationId: 42,
    owner: 'acme',
    slug: 'vowen-app',
    status: 422,
  })
  assert.match(unprocessable, /HTTP 422/)
  assert.match(
    unprocessable,
    /rejected the requested repositories or permissions/,
  )
  assert.match(unprocessable, /Permissions & events -> Repository permissions/)

  const forbidden = formatAppTokenMintFailure({
    installationId: 42,
    owner: 'acme',
    slug: 'vowen-app',
    status: 403,
  })
  assert.match(forbidden, /HTTP 403/)
  assert.match(forbidden, /rejected the installation-token request/)
  assert.match(forbidden, /verify the vowen-app App credentials/)
})

test('parseRepositories validates and splits comma/newline repository names', () => {
  assert.throws(() => parseRepositories(undefined), /Saw: a blank value/)
  assert.throws(() => parseRepositories('   \n '), /Saw: a blank value/)
  assert.throws(() => parseRepositories(' , \n , '), /Saw: no repository names/)
  assert.deepEqual(parseRepositories(' repo-a, repo-b\nrepo-c , \n repo-d '), [
    'repo-a',
    'repo-b',
    'repo-c',
    'repo-d',
  ])
})

test('appCredentialEnvironment resolves default, pr, release, and rejects invalid roles', () => {
  const baseEnv = appCredentialEnvironment(undefined)
  assert.equal(Object.getPrototypeOf(baseEnv), null)
  assert.deepEqual(
    { ...baseEnv },
    { clientId: 'CLIENT_ID', privateKey: 'APP_PRIVATE_KEY' },
  )

  const prEnv = appCredentialEnvironment('pr')
  assert.equal(Object.getPrototypeOf(prEnv), null)
  assert.deepEqual(
    { ...prEnv },
    { clientId: 'VOWEN_PR_CLIENT_ID', privateKey: 'VOWEN_PR_APP_PRIVATE_KEY' },
  )

  const relEnv = appCredentialEnvironment('release')
  assert.deepEqual(
    { ...relEnv },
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

test('appInstallationIdentityOutputs and appInstallationPermissionMetadata extract valid fields only', () => {
  assert.equal(appInstallationIdentityOutputs(undefined), '')
  assert.equal(appInstallationIdentityOutputs({ app_id: 0, id: 5 }), '')
  assert.equal(appInstallationIdentityOutputs({ app_id: 5, id: -1 }), '')
  assert.equal(appInstallationIdentityOutputs({ app_id: 1.5, id: 5 }), '')
  assert.equal(
    appInstallationIdentityOutputs({ app_id: 10, id: 20 }),
    'app-id=10\ninstallation-id=20\n',
  )

  assert.deepEqual(
    appInstallationPermissionMetadata({
      app_id: 10,
      app_slug: 'vowen-bot-1',
      id: 20,
      permissions: {
        contents: 'write',
        extra_ignored: 'admin',
        issues: 'invalid',
        metadata: 'read',
        pull_requests: 'admin',
      },
      repository_selection: 'selected',
    }),
    {
      appId: 10,
      installationId: 20,
      permissions: {
        contents: 'write',
        metadata: 'read',
        pull_requests: 'admin',
      },
      repositoryAccessVerified: false,
      repositorySelection: 'selected',
      slug: 'vowen-bot-1',
    },
  )

  assert.deepEqual(
    appInstallationPermissionMetadata({
      app_id: 0,
      app_slug: 'BAD_SLUG',
      id: 20,
      permissions: undefined,
      repository_selection: 'none',
    }),
    {
      permissions: {},
      repositoryAccessVerified: false,
      repositorySelection: undefined,
      slug: undefined,
    },
  )
})

test('requestAppInstallationToken retries transient 5xx responses and uses defaults when omitted', async t => {
  const sleeps: number[] = []
  let calls = 0
  const okAfterRetry = await requestAppInstallationToken({
    body: '{"repositories":["r"]}',
    jwt: 'jwt-1',
    method: 'POST',
    path: '/app/installations/1/access_tokens',
    requestImpl: async () => {
      calls += 1
      return calls < 3
        ? { body: 'bad gateway', status: 502 }
        : { body: '{"token":"tok"}', status: 201 }
    },
    sleepImpl: async ms => {
      sleeps.push(ms)
    },
  })
  assert.equal(okAfterRetry.status, 201)
  assert.deepEqual(sleeps, [1000, 2000])

  const exhaustedSleeps: number[] = []
  let exhaustedCalls = 0
  const exhausted = await requestAppInstallationToken({
    jwt: 'jwt-2',
    method: 'POST',
    path: '/app/installations/1/access_tokens',
    requestImpl: async () => {
      exhaustedCalls += 1
      return { body: 'unavailable', status: 503 }
    },
    sleepImpl: async ms => {
      exhaustedSleeps.push(ms)
    },
  })
  assert.equal(exhausted.status, 503)
  assert.equal(exhaustedCalls, 3)
  assert.deepEqual(exhaustedSleeps, [1000, 2000])

  // Exercise default requestImpl (gh) and default sleepImpl (sleep)
  const origSetTimeout = globalThis.setTimeout
  const timeoutDelays: number[] = []
  globalThis.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number) => {
    timeoutDelays.push(ms ?? 0)
    queueMicrotask(() => fn())
    return 0 as unknown as ReturnType<typeof setTimeout>
  }) as typeof setTimeout
  t.after(() => {
    globalThis.setTimeout = origSetTimeout
  })

  let httpsCalls = 0
  resetMockState(t, {}, record => {
    httpsCalls += 1
    assert.equal(record.options.headers['content-type'], 'application/json')
    assert.equal(record.written.length, 1)
    if (httpsCalls === 1) {
      sendJsonResponse(record, 500, 'err')
      return
    }
    sendJsonResponse(record, 201, ['{"tok', 'en":"ok"}'])
  })

  const defaultResult = await requestAppInstallationToken({
    body: '{"repositories":["a"]}',
    jwt: 'jwt-3',
    method: 'POST',
    path: '/app/installations/9/access_tokens',
  })
  assert.equal(defaultResult.status, 201)
  assert.equal(defaultResult.body, '{"token":"ok"}')
  assert.deepEqual(timeoutDelays, [1000])
})

test('runAppInstallationMinter mints tokens using default gh transport and verifies JWT', async t => {
  const outputPath = makeTempOutputFile(t)
  const seenRequests: Array<{
    body: string
    headers: Record<string, string>
    method: string
    path: string
  }> = []

  const io = resetMockState(
    t,
    {
      APP_PRIVATE_KEY: TEST_PRIVATE_PEM,
      CLIENT_ID: 'Iv1.client123',
      CREDENTIAL_ROLE: undefined,
      GITHUB_OUTPUT: outputPath,
      INSPECT_PERMISSIONS: undefined,
      OWNER: 'acme org',
      PERMISSIONS: '{"contents":"write"}',
      REPOSITORIES: 'repo-one, repo-two',
    },
    record => {
      seenRequests.push({
        body: record.written.map(c => String(c)).join(''),
        headers: record.options.headers,
        method: record.options.method,
        path: record.options.path,
      })
      if (record.options.method === 'GET') {
        sendJsonResponse(
          record,
          200,
          JSON.stringify({
            app_id: 123,
            app_slug: 'vowen-maint',
            id: 456,
            permissions: { contents: 'write', metadata: 'read' },
          }),
        )
        return
      }
      sendJsonResponse(record, 201, JSON.stringify({ token: 'ghs_secret_123' }))
    },
  )

  await runAppInstallationMinter()

  assert.equal(io.stderr.length, 0)
  assert.deepEqual(io.stdout, ['::add-mask::ghs_secret_123\n'])
  assert.equal(seenRequests.length, 2)
  assert.equal(seenRequests[0]?.method, 'GET')
  assert.equal(seenRequests[0]?.path, '/orgs/acme%20org/installation')
  assert.equal(seenRequests[0]?.body, '')
  assert.equal(seenRequests[1]?.method, 'POST')
  assert.equal(seenRequests[1]?.path, '/app/installations/456/access_tokens')
  assert.deepEqual(JSON.parse(seenRequests[1]?.body ?? '{}'), {
    permissions: { contents: 'write' },
    repositories: ['repo-one', 'repo-two'],
  })

  // Verify the minted RS256 JWT
  const authHeader = seenRequests[0]?.headers.authorization ?? ''
  const jwt = authHeader.replace(/^Bearer /u, '')
  const [headB64, claimsB64, sigB64] = jwt.split('.')
  assert.ok(headB64 && claimsB64 && sigB64)
  assert.deepEqual(
    JSON.parse(Buffer.from(headB64, 'base64url').toString('utf8')),
    { alg: 'RS256', typ: 'JWT' },
  )
  assert.equal(
    JSON.parse(Buffer.from(claimsB64, 'base64url').toString('utf8')).iss,
    'Iv1.client123',
  )
  const verified = crypto
    .createVerify('RSA-SHA256')
    .update(`${headB64}.${claimsB64}`)
    .verify(TEST_PUBLIC_KEY, sigB64, 'base64url')
  assert.equal(verified, true)

  const output = readFileSync(outputPath, 'utf8')
  assert.equal(
    output,
    'token=ghs_secret_123\napp-id=123\ninstallation-id=456\nslug=vowen-maint\n',
  )
})

test('runAppInstallationMinter supports INSPECT_PERMISSIONS, CREDENTIAL_ROLE, blank PERMISSIONS, and missing slug', async t => {
  const inspectOutput = makeTempOutputFile(t)
  const io1 = resetMockState(t, {
    APP_PRIVATE_KEY: TEST_PRIVATE_PEM,
    CLIENT_ID: 'Iv1.client123',
    CREDENTIAL_ROLE: undefined,
    GITHUB_OUTPUT: inspectOutput,
    INSPECT_PERMISSIONS: '1',
    OWNER: 'acme',
    PERMISSIONS: undefined,
    REPOSITORIES: 'repo-one',
  })
  await runAppInstallationMinter(async () => ({
    body: JSON.stringify({
      app_id: 11,
      app_slug: 'vowen-inspect',
      id: 22,
      permissions: { contents: 'read' },
      repository_selection: 'all',
    }),
    status: 200,
  }))
  assert.equal(io1.stdout.length, 0)
  assert.deepEqual(JSON.parse(readFileSync(inspectOutput, 'utf8')), {
    appId: 11,
    installationId: 22,
    permissions: { contents: 'read' },
    repositoryAccessVerified: false,
    repositorySelection: 'all',
    slug: 'vowen-inspect',
  })

  // Now with CREDENTIAL_ROLE='pr', blank PERMISSIONS, and empty app_slug
  const roleOutput = makeTempOutputFile(t)
  const io2 = resetMockState(
    t,
    {
      CREDENTIAL_ROLE: 'pr',
      GITHUB_OUTPUT: roleOutput,
      INSPECT_PERMISSIONS: undefined,
      OWNER: 'acme',
      PERMISSIONS: '   ',
      REPOSITORIES: 'repo-one',
      VOWEN_PR_APP_PRIVATE_KEY: TEST_PRIVATE_PEM,
      VOWEN_PR_CLIENT_ID: 'Iv1.prClient',
    },
    record => {
      if (record.options.method === 'GET') {
        sendJsonResponse(
          record,
          200,
          JSON.stringify({ app_id: 11, app_slug: '', id: 22 }),
        )
        return
      }
      assert.deepEqual(JSON.parse(record.written.map(String).join('')), {
        repositories: ['repo-one'],
      })
      sendJsonResponse(record, 201, JSON.stringify({ token: 'ghs_pr_tok' }))
    },
  )
  await runAppInstallationMinter()
  assert.equal(io2.stdout.length, 0)
  assert.equal(
    readFileSync(roleOutput, 'utf8'),
    'token=ghs_pr_tok\napp-id=11\ninstallation-id=22\n',
  )
})

test('runAppInstallationMinter calls die on missing env, lookup failures, permission shortfalls, and mint errors', async t => {
  const outputPath = makeTempOutputFile(t)
  const baseEnv = {
    APP_PRIVATE_KEY: TEST_PRIVATE_PEM,
    CLIENT_ID: 'Iv1.client123',
    CREDENTIAL_ROLE: undefined,
    GITHUB_OUTPUT: outputPath,
    INSPECT_PERMISSIONS: undefined,
    OWNER: 'acme',
    PERMISSIONS: '{"contents":"write"}',
    REPOSITORIES: 'repo-one',
  }

  // 1. Missing required env
  const ioMissingEnv = resetMockState(t, { ...baseEnv, CLIENT_ID: undefined })
  await assert.rejects(() => runAppInstallationMinter(), isMockExit)
  assert.match(
    ioMissingEnv.stderr.join(''),
    /required env CLIENT_ID is not set/,
  )

  // 2. Installation lookup non-200
  const ioLookupFail = resetMockState(t, baseEnv)
  await assert.rejects(
    () =>
      runAppInstallationMinter(async () => ({
        body: 'not found',
        status: 404,
      })),
    isMockExit,
  )
  assert.match(
    ioLookupFail.stderr.join(''),
    /installation lookup failed: HTTP 404/,
  )

  // 3. Installation lookup missing numeric id
  const ioNoId = resetMockState(t, baseEnv)
  await assert.rejects(
    () =>
      runAppInstallationMinter(async () => ({
        body: JSON.stringify({ app_slug: 'vowen' }),
        status: 200,
      })),
    isMockExit,
  )
  assert.match(ioNoId.stderr.join(''), /installation lookup returned no id/)

  // 4. Preflight permission shortfall (with undefined app_slug fallback '<app>')
  const ioShortfall = resetMockState(t, baseEnv)
  await assert.rejects(
    () =>
      runAppInstallationMinter(async () => ({
        body: JSON.stringify({
          id: 99,
          permissions: { contents: 'read' },
        }),
        status: 200,
      })),
    isMockExit,
  )
  assert.match(ioShortfall.stderr.join(''), /the <app> GitHub App installation/)

  // 5. Mint HTTP failure (non-201, with undefined app_slug fallback '<app>')
  const ioMintFail = resetMockState(t, baseEnv, record => {
    if (record.options.method === 'GET') {
      sendJsonResponse(
        record,
        200,
        JSON.stringify({ id: 99, permissions: { contents: 'write' } }),
      )
      return
    }
    sendJsonResponse(record, 422, JSON.stringify({ message: 'bad' }))
  })
  await assert.rejects(() => runAppInstallationMinter(), isMockExit)
  assert.match(ioMintFail.stderr.join(''), /token mint failed: HTTP 422/)

  // 6. Mint 201 without token field
  const ioNoToken = resetMockState(t, baseEnv, record => {
    if (record.options.method === 'GET') {
      sendJsonResponse(
        record,
        200,
        JSON.stringify({
          app_slug: 'vowen',
          id: 99,
          permissions: { contents: 'write' },
        }),
      )
      return
    }
    sendJsonResponse(record, 201, JSON.stringify({}))
  })
  await assert.rejects(() => runAppInstallationMinter(), isMockExit)
  assert.match(ioNoToken.stderr.join(''), /token mint returned no token/)

  // 7. Protected die message when CREDENTIAL_ROLE or INSPECT_PERMISSIONS is set
  const ioProtected = resetMockState(t, {
    ...baseEnv,
    INSPECT_PERMISSIONS: '1',
  })
  await assert.rejects(
    () =>
      runAppInstallationMinter(async () => ({
        body: 'forbidden',
        status: 403,
      })),
    isMockExit,
  )
  assert.match(
    ioProtected.stderr.join(''),
    /Local App token mint failed\. Where: protected credential child\./,
  )
})

test('gh transport handles timeouts and undefined HTTP status codes', async t => {
  const baseEnv = {
    APP_PRIVATE_KEY: TEST_PRIVATE_PEM,
    CLIENT_ID: 'Iv1.client123',
    CREDENTIAL_ROLE: undefined,
    INSPECT_PERMISSIONS: undefined,
    OWNER: 'acme',
    PERMISSIONS: '{"contents":"write"}',
    REPOSITORIES: 'repo-one',
  }

  // Undefined statusCode falls back to 0 -> triggers non-200 die
  const ioZero = resetMockState(t, baseEnv, record => {
    sendJsonResponse(record, undefined, 'no status')
  })
  await assert.rejects(() => runAppInstallationMinter(), isMockExit)
  assert.match(ioZero.stderr.join(''), /installation lookup failed: HTTP 0/)

  // Request timeout destroys request with timeout Error
  resetMockState(t, baseEnv, record => {
    assert.equal(record.req.timeoutMs, 15_000)
    record.req.triggerTimeout()
  })
  await assert.rejects(
    () => runAppInstallationMinter(),
    /GET \/orgs\/acme\/installation timed out/,
  )
})

test('CLI entrypoint executes main on direct invocation and formats caught errors', async () => {
  const baseEnv = {
    APP_PRIVATE_KEY: TEST_PRIVATE_PEM,
    CLIENT_ID: 'Iv1.client123',
    CREDENTIAL_ROLE: undefined,
    INSPECT_PERMISSIONS: undefined,
    OWNER: 'acme',
    PERMISSIONS: '{"contents":"write"}',
    REPOSITORIES: 'repo-one',
  }

  const ok = await runCliWorker({ env: baseEnv, scenario: 'success' })
  assert.equal(ok.exitCode, 0)
  assert.equal(ok.stdout, '::add-mask::ghs_worker_tok\n')
  assert.match(
    ok.output,
    /token=ghs_worker_tok\napp-id=77\ninstallation-id=88\nslug=vowen-app\n/,
  )

  const errMsg = await runCliWorker({ env: baseEnv, scenario: 'error-message' })
  assert.equal(errMsg.exitCode, 1)
  assert.equal(errMsg.stderr, '[mint-app-token] network down\n')

  const errEmpty = await runCliWorker({ env: baseEnv, scenario: 'error-empty' })
  assert.equal(errEmpty.exitCode, 1)
  assert.equal(errEmpty.stderr, '[mint-app-token] Unknown error\n')

  const errNull = await runCliWorker({ env: baseEnv, scenario: 'error-null' })
  assert.equal(errNull.exitCode, 1)
  assert.equal(errNull.stderr, '[mint-app-token] Unknown error\n')

  const errObj = await runCliWorker({ env: baseEnv, scenario: 'error-object' })
  assert.equal(errObj.exitCode, 1)
  assert.equal(errObj.stderr, '[mint-app-token] Unknown error\n')

  const errBlank = await runCliWorker({
    env: baseEnv,
    scenario: 'error-blank-string',
  })
  assert.equal(errBlank.exitCode, 1)
  assert.equal(errBlank.stderr, '[mint-app-token] Unknown error\n')

  const errStr = await runCliWorker({ env: baseEnv, scenario: 'error-string' })
  assert.equal(errStr.exitCode, 1)
  assert.equal(errStr.stderr, '[mint-app-token] raw failure\n')
})
