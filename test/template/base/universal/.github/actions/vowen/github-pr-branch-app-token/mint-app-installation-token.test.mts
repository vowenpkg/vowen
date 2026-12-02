import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'

const HTTPS_MOCK_SYMBOL = Symbol.for(
  'vowen.test.prBranchAppToken.httpsRequestMock',
)
const globals = globalThis as Record<symbol, unknown>

const targetUrl = new URL(
  '../../../../../../../../template/base/universal/.github/actions/vowen/github-pr-branch-app-token/mint-app-installation-token.mts',
  import.meta.url,
).href
const targetPath = fileURLToPath(targetUrl)

const httpsMockModuleUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.prBranchAppToken.httpsRequestMock')
export function request(options, callback) {
  const impl = globalThis[sym]
  if (!impl) {
    throw new Error('Unexpected real https.request call in unit test')
  }
  return impl(options, callback)
}
`)}`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetUrl && specifier === 'node:https') {
      return { shortCircuit: true, url: httpsMockModuleUrl }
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
} = await import(targetUrl)

const { privateKey: TEST_PRIVATE_KEY } = crypto.generateKeyPairSync('rsa', {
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

interface IoCapture {
  outputFile: string
  stderr: string[]
  stdout: string[]
}

async function withEnvAndIo(
  t: test.TestContext,
  envOverrides: Record<string, string | undefined>,
  fn: (io: IoCapture) => Promise<void> | void,
): Promise<void> {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pr-app-token-'))
  t.after(() => rmSync(tempDir, { force: true, recursive: true }))

  const outputFile = path.join(tempDir, 'github-output.txt')
  const prevEnv = new Map<string, string | undefined>()
  for (const key of ENV_KEYS) {
    prevEnv.set(key, process.env[key])
    delete process.env[key]
  }
  process.env['GITHUB_OUTPUT'] = outputFile
  for (const [key, value] of Object.entries(envOverrides)) {
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }

  const stderr: string[] = []
  const stdout: string[] = []
  const origStderrWrite = process.stderr.write.bind(process.stderr)
  const origStdoutWrite = process.stdout.write.bind(process.stdout)
  const origExit = process.exit.bind(process)

  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr.push(
      typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'),
    )
    return true
  }) as typeof process.stderr.write
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout.push(
      typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'),
    )
    return true
  }) as typeof process.stdout.write
  process.exit = ((code?: number) => {
    throw new ExitError(code)
  }) as typeof process.exit

  try {
    await fn({ outputFile, stderr, stdout })
  } finally {
    delete globals[HTTPS_MOCK_SYMBOL]
    process.stderr.write = origStderrWrite
    process.stdout.write = origStdoutWrite
    process.exit = origExit
    for (const [key, value] of prevEnv.entries()) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  }
}

interface MockHttpsPlan {
  chunks?: string[]
  emitError?: unknown
  statusCode?: number | undefined
  triggerTimeout?: boolean
}

function createMockHttpsHandler(
  plans: MockHttpsPlan[],
  calls: Array<{ body: string; method: string; path: string }>,
) {
  let index = 0
  return (
    options: { method: string; path: string },
    callback: (res: EventEmitter & { statusCode: number | undefined }) => void,
  ) => {
    const plan = plans[index] ?? { chunks: ['{}'], statusCode: 200 }
    index += 1
    const req = new EventEmitter() as EventEmitter & {
      destroy: (err?: Error) => void
      end: () => void
      setTimeout: (ms: number, cb: () => void) => void
      write: (chunk: string) => void
    }
    let body = ''
    let timeoutCb: (() => void) | undefined
    req.setTimeout = (_ms, cb) => {
      timeoutCb = cb
    }
    req.destroy = err => {
      if (err) {
        queueMicrotask(() => req.emit('error', err))
      }
    }
    req.write = chunk => {
      body += chunk
    }
    req.end = () => {
      calls.push({ body, method: options.method, path: options.path })
      if (plan.triggerTimeout && timeoutCb) {
        queueMicrotask(timeoutCb)
        return
      }
      if ('emitError' in plan) {
        queueMicrotask(() => req.emit('error', plan.emitError))
        return
      }
      const res = new EventEmitter() as EventEmitter & {
        statusCode: number | undefined
      }
      res.statusCode = plan.statusCode
      queueMicrotask(() => {
        callback(res)
        for (const chunk of plan.chunks ?? []) {
          res.emit('data', Buffer.from(chunk, 'utf8'))
        }
        res.emit('end')
      })
    }
    return req
  }
}

test('parsePermissions handles blank, invalid, non-object, empty, and valid JSON', () => {
  assert.equal(parsePermissions(undefined), undefined)
  assert.equal(parsePermissions(''), undefined)
  assert.equal(parsePermissions('   \n '), undefined)

  assert.throws(
    () => parsePermissions('{bad json'),
    /PERMISSIONS is not valid JSON/,
  )
  assert.throws(
    () => parsePermissions('null'),
    /PERMISSIONS must be a non-empty JSON object/,
  )
  assert.throws(
    () => parsePermissions('[]'),
    /PERMISSIONS must be a non-empty JSON object/,
  )
  assert.throws(
    () => parsePermissions('"string"'),
    /PERMISSIONS must be a non-empty JSON object/,
  )
  assert.throws(
    () => parsePermissions('{}'),
    /PERMISSIONS must be a non-empty JSON object/,
  )

  assert.deepEqual(parsePermissions(' {"contents": "write"} '), {
    contents: 'write',
  })
})

test('parseRepositories validates and splits comma/newline repository lists', () => {
  assert.throws(() => parseRepositories(undefined), /Saw: a blank value/)
  assert.throws(() => parseRepositories('   '), /Saw: a blank value/)
  assert.throws(() => parseRepositories(' , \n , '), /Saw: no repository names/)
  assert.deepEqual(parseRepositories('repo-a, repo-b\n repo-c ,'), [
    'repo-a',
    'repo-b',
    'repo-c',
  ])
})

test('formatAppPermissionLabel and findMissingAppPermissions evaluate permission gaps', () => {
  assert.equal(formatAppPermissionLabel('pull_requests'), 'Pull requests')
  assert.equal(formatAppPermissionLabel('contents'), 'Contents')

  assert.deepEqual(findMissingAppPermissions(undefined), [])
  assert.deepEqual(findMissingAppPermissions({}), [])
  assert.deepEqual(
    findMissingAppPermissions({
      granted: { contents: 'admin', metadata: 'read', pull_requests: 'read' },
      requested: {
        checks: 'unknown',
        contents: 'write',
        issues: 'read',
        metadata: 'read',
        pull_requests: 'write',
      },
    }),
    [
      { granted: undefined, scope: 'issues', wanted: 'read' },
      { granted: 'read', scope: 'pull_requests', wanted: 'write' },
    ],
  )
})

test('formatAppPermissionShortfall and formatAppTokenMintFailure format actionable guidance', () => {
  const emptyShortfall = formatAppPermissionShortfall(undefined)
  assert.match(emptyShortfall, /GitHub App installation on  does not grant/)

  const shortfall = formatAppPermissionShortfall({
    missing: [
      { granted: undefined, scope: 'contents', wanted: 'read' },
      { granted: 'read', scope: 'pull_requests', wanted: 'write' },
    ],
    owner: 'acme',
    slug: 'vowen-bot',
  })
  assert.match(shortfall, /contents = <not granted>; wanted read\./)
  assert.match(shortfall, /pull_requests = read; wanted write\./)
  assert.match(shortfall, /Contents -> Read-only/)
  assert.match(shortfall, /Pull requests -> Read and write/)
  assert.match(shortfall, /Ask the vowen-bot App owner/)

  const err503 = formatAppTokenMintFailure({
    installationId: 42,
    owner: 'acme',
    slug: 'vowen-bot',
    status: 503,
  })
  assert.match(err503, /HTTP 503/)
  assert.match(err503, /GitHub returned a server error/)

  const err422 = formatAppTokenMintFailure({
    installationId: 42,
    owner: 'acme',
    slug: 'vowen-bot',
    status: 422,
  })
  assert.match(err422, /HTTP 422/)
  assert.match(err422, /rejected the requested repositories or permissions/)

  const err403 = formatAppTokenMintFailure({
    installationId: 42,
    owner: 'acme',
    slug: 'vowen-bot',
    status: 403,
  })
  assert.match(err403, /HTTP 403/)
  assert.match(err403, /verify the vowen-bot App credentials/)
})

test('appCredentialEnvironment, appInstallationIdentityOutputs, and appInstallationPermissionMetadata', () => {
  assert.deepEqual(
    appCredentialEnvironment(undefined),
    Object.assign(Object.create(null), {
      clientId: 'CLIENT_ID',
      privateKey: 'APP_PRIVATE_KEY',
    }),
  )
  assert.deepEqual(
    appCredentialEnvironment('pr'),
    Object.assign(Object.create(null), {
      clientId: 'VOWEN_PR_CLIENT_ID',
      privateKey: 'VOWEN_PR_APP_PRIVATE_KEY',
    }),
  )
  assert.deepEqual(
    appCredentialEnvironment('release'),
    Object.assign(Object.create(null), {
      clientId: 'VOWEN_RELEASE_CLIENT_ID',
      privateKey: 'VOWEN_RELEASE_APP_PRIVATE_KEY',
    }),
  )
  assert.throws(
    () => appCredentialEnvironment('invalid'),
    /App credential role is invalid/,
  )

  assert.equal(appInstallationIdentityOutputs(null), '')
  assert.equal(appInstallationIdentityOutputs({ app_id: 0, id: 10 }), '')
  assert.equal(appInstallationIdentityOutputs({ app_id: 10, id: -1 }), '')
  assert.equal(appInstallationIdentityOutputs({ app_id: 1.5, id: 10 }), '')
  assert.equal(
    appInstallationIdentityOutputs({ app_id: 123, id: 456 }),
    'app-id=123\ninstallation-id=456\n',
  )

  assert.deepEqual(
    appInstallationPermissionMetadata({
      app_id: 123,
      app_slug: 'my-app-1',
      id: 456,
      permissions: {
        contents: 'write',
        extra_ignored: 'write',
        metadata: 'read',
        pull_requests: 'bogus',
        workflows: 'admin',
      },
      repository_selection: 'selected',
    }),
    {
      appId: 123,
      installationId: 456,
      permissions: {
        contents: 'write',
        metadata: 'read',
        workflows: 'admin',
      },
      repositoryAccessVerified: false,
      repositorySelection: 'selected',
      slug: 'my-app-1',
    },
  )

  assert.deepEqual(
    appInstallationPermissionMetadata({
      app_id: 0,
      app_slug: 'INVALID_SLUG',
      id: 0,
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

test('requestAppInstallationToken retries transient 5xx responses and uses sleep', async () => {
  const sleeps: number[] = []
  let calls = 0
  const okAfterRetry = await requestAppInstallationToken({
    body: '{}',
    jwt: 'jwt',
    method: 'POST',
    path: '/app/installations/1/access_tokens',
    requestImpl: async () => {
      calls += 1
      if (calls < 3) {
        return { body: 'transient', status: calls === 1 ? 502 : 504 }
      }
      return { body: '{"token":"tok"}', status: 201 }
    },
    sleepImpl: async ms => {
      sleeps.push(ms)
    },
  })
  assert.equal(okAfterRetry.status, 201)
  assert.deepEqual(sleeps, [1000, 2000])

  const exhausted = await requestAppInstallationToken({
    body: '{}',
    jwt: 'jwt',
    method: 'POST',
    path: '/app/installations/1/access_tokens',
    requestImpl: async () => ({ body: 'still bad', status: 500 }),
    sleepImpl: async () => {},
  })
  assert.equal(exhausted.status, 500)

  const noRetry422 = await requestAppInstallationToken({
    body: '{}',
    jwt: 'jwt',
    method: 'POST',
    path: '/app/installations/1/access_tokens',
    requestImpl: async () => ({ body: 'bad', status: 422 }),
    sleepImpl: async () => {
      throw new Error('should not sleep on 422')
    },
  })
  assert.equal(noRetry422.status, 422)

  // Cover default sleepImpl using a stubbed setTimeout so it finishes immediately
  const origSetTimeout = globalThis.setTimeout
  const delays: number[] = []
  globalThis.setTimeout = ((fn: () => void, ms?: number) => {
    delays.push(ms ?? 0)
    queueMicrotask(fn)
    return 0 as unknown as ReturnType<typeof setTimeout>
  }) as typeof setTimeout
  try {
    let n = 0
    const res = await requestAppInstallationToken({
      body: '{}',
      jwt: 'jwt',
      method: 'POST',
      path: '/app/installations/1/access_tokens',
      requestImpl: async () => {
        n += 1
        return n === 1
          ? { body: 'err', status: 503 }
          : { body: '{"token":"ok"}', status: 201 }
      },
    })
    assert.equal(res.status, 201)
    assert.deepEqual(delays, [1000])
  } finally {
    globalThis.setTimeout = origSetTimeout
  }
})

test('runAppInstallationMinter exercises gh, masking, outputs, inspect mode, and failure exits', async t => {
  // 1. Missing required env exits via die()
  await withEnvAndIo(t, {}, async io => {
    await assert.rejects(
      () => runAppInstallationMinter(),
      err => err instanceof ExitError && err.code === 1,
    )
    assert.match(io.stderr.join(''), /required env CLIENT_ID is not set/)
  })

  // 2. Redacted die() when CREDENTIAL_ROLE is set
  await withEnvAndIo(t, { CREDENTIAL_ROLE: 'pr' }, async io => {
    await assert.rejects(
      () => runAppInstallationMinter(),
      err => err instanceof ExitError && err.code === 1,
    )
    assert.match(
      io.stderr.join(''),
      /Local App token mint failed\. Where: protected credential child\./,
    )
  })

  // 3. Redacted die() when INSPECT_PERMISSIONS === '1'
  await withEnvAndIo(t, { INSPECT_PERMISSIONS: '1' }, async io => {
    await assert.rejects(
      () => runAppInstallationMinter(),
      err => err instanceof ExitError && err.code === 1,
    )
    assert.match(
      io.stderr.join(''),
      /Local App token mint failed\. Where: protected credential child\./,
    )
  })

  // 4. Full success using default gh (mocked node:https) without CREDENTIAL_ROLE
  await withEnvAndIo(
    t,
    {
      APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
      CLIENT_ID: 'Iv1.testclient',
      OWNER: 'acme-org',
      PERMISSIONS: JSON.stringify({ contents: 'write' }),
      REPOSITORIES: 'repo-one,repo-two',
    },
    async io => {
      const calls: Array<{ body: string; method: string; path: string }> = []
      globals[HTTPS_MOCK_SYMBOL] = createMockHttpsHandler(
        [
          {
            chunks: [
              '{"app_id":7,"id":99,',
              '"app_slug":"vowen-pr-bot","permissions":{"contents":"write"}}',
            ],
            statusCode: 200,
          },
          {
            chunks: ['{"token":"ghs_secret_token"}'],
            statusCode: 201,
          },
        ],
        calls,
      )

      await runAppInstallationMinter()
      assert.equal(calls.length, 2)
      assert.equal(calls[0]?.method, 'GET')
      assert.equal(calls[0]?.path, '/orgs/acme-org/installation')
      assert.equal(calls[1]?.method, 'POST')
      assert.equal(calls[1]?.path, '/app/installations/99/access_tokens')
      assert.deepEqual(JSON.parse(calls[1]?.body ?? '{}'), {
        permissions: { contents: 'write' },
        repositories: ['repo-one', 'repo-two'],
      })
      assert.equal(io.stdout.join(''), '::add-mask::ghs_secret_token\n')
      assert.equal(
        readFileSync(io.outputFile, 'utf8'),
        'token=ghs_secret_token\napp-id=7\ninstallation-id=99\nslug=vowen-pr-bot\n',
      )
    },
  )

  // 5. Success with CREDENTIAL_ROLE=pr, no PERMISSIONS, no app_slug (skips masking & slug output)
  await withEnvAndIo(
    t,
    {
      CREDENTIAL_ROLE: 'pr',
      OWNER: 'acme-org',
      REPOSITORIES: 'repo-one',
      VOWEN_PR_APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
      VOWEN_PR_CLIENT_ID: 'Iv1.prclient',
    },
    async io => {
      const calls: Array<{ body: string; method: string; path: string }> = []
      globals[HTTPS_MOCK_SYMBOL] = createMockHttpsHandler(
        [
          {
            chunks: [JSON.stringify({ app_id: 7, id: 88, permissions: {} })],
            statusCode: 200,
          },
          {
            chunks: [JSON.stringify({ token: 'ghs_pr_token' })],
            statusCode: 201,
          },
        ],
        calls,
      )

      await runAppInstallationMinter()
      assert.deepEqual(JSON.parse(calls[1]?.body ?? '{}'), {
        repositories: ['repo-one'],
      })
      assert.equal(io.stdout.join(''), '')
      assert.equal(
        readFileSync(io.outputFile, 'utf8'),
        'token=ghs_pr_token\napp-id=7\ninstallation-id=88\n',
      )
    },
  )

  // 6. INSPECT_PERMISSIONS=1 writes metadata JSON and returns early
  await withEnvAndIo(
    t,
    {
      APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
      CLIENT_ID: 'Iv1.testclient',
      INSPECT_PERMISSIONS: '1',
      OWNER: 'acme-org',
      REPOSITORIES: 'repo-one',
    },
    async io => {
      await runAppInstallationMinter(async () => ({
        body: JSON.stringify({
          app_id: 11,
          app_slug: 'inspect-app',
          id: 22,
          permissions: { contents: 'read' },
          repository_selection: 'all',
        }),
        status: 200,
      }))
      assert.deepEqual(JSON.parse(readFileSync(io.outputFile, 'utf8')), {
        appId: 11,
        installationId: 22,
        permissions: { contents: 'read' },
        repositoryAccessVerified: false,
        repositorySelection: 'all',
        slug: 'inspect-app',
      })
    },
  )

  // 7. Installation lookup non-200 (also tests gh with undefined statusCode -> 0)
  await withEnvAndIo(
    t,
    {
      APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
      CLIENT_ID: 'Iv1.testclient',
      OWNER: 'acme-org',
      REPOSITORIES: 'repo-one',
    },
    async io => {
      globals[HTTPS_MOCK_SYMBOL] = createMockHttpsHandler(
        [{ chunks: ['not found'], statusCode: undefined }],
        [],
      )
      await assert.rejects(
        () => runAppInstallationMinter(),
        err => err instanceof ExitError && err.code === 1,
      )
      assert.match(io.stderr.join(''), /installation lookup failed: HTTP 0/)
    },
  )

  // 8. Installation lookup missing numeric id
  await withEnvAndIo(
    t,
    {
      APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
      CLIENT_ID: 'Iv1.testclient',
      OWNER: 'acme-org',
      REPOSITORIES: 'repo-one',
    },
    async io => {
      await assert.rejects(
        () =>
          runAppInstallationMinter(async () => ({
            body: JSON.stringify({ app_slug: 'no-id' }),
            status: 200,
          })),
        err => err instanceof ExitError && err.code === 1,
      )
      assert.match(io.stderr.join(''), /installation lookup returned no id/)
    },
  )

  // 9. Preflight missing permissions (with undefined app_slug fallback '<app>')
  await withEnvAndIo(
    t,
    {
      APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
      CLIENT_ID: 'Iv1.testclient',
      OWNER: 'acme-org',
      PERMISSIONS: JSON.stringify({ contents: 'write' }),
      REPOSITORIES: 'repo-one',
    },
    async io => {
      await assert.rejects(
        () =>
          runAppInstallationMinter(async () => ({
            body: JSON.stringify({ id: 99, permissions: { contents: 'read' } }),
            status: 200,
          })),
        err => err instanceof ExitError && err.code === 1,
      )
      assert.match(io.stderr.join(''), /the <app> GitHub App installation/)
    },
  )

  // 10. Mint POST returns non-201 (with undefined app_slug fallback '<app>')
  await withEnvAndIo(
    t,
    {
      APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
      CLIENT_ID: 'Iv1.testclient',
      OWNER: 'acme-org',
      REPOSITORIES: 'repo-one',
    },
    async io => {
      globals[HTTPS_MOCK_SYMBOL] = createMockHttpsHandler(
        [
          { chunks: [JSON.stringify({ id: 99 })], statusCode: 200 },
          { chunks: ['{"message":"unprocessable"}'], statusCode: 422 },
        ],
        [],
      )
      await assert.rejects(
        () => runAppInstallationMinter(),
        err => err instanceof ExitError && err.code === 1,
      )
      assert.match(io.stderr.join(''), /token mint failed: HTTP 422/)
      assert.match(io.stderr.join(''), /Ask the <app> App owner/)
    },
  )

  // 11. Mint POST returns 201 without token
  await withEnvAndIo(
    t,
    {
      APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
      CLIENT_ID: 'Iv1.testclient',
      OWNER: 'acme-org',
      REPOSITORIES: 'repo-one',
    },
    async io => {
      globals[HTTPS_MOCK_SYMBOL] = createMockHttpsHandler(
        [
          {
            chunks: [JSON.stringify({ app_slug: 'bot', id: 99 })],
            statusCode: 200,
          },
          { chunks: ['{}'], statusCode: 201 },
        ],
        [],
      )
      await assert.rejects(
        () => runAppInstallationMinter(),
        err => err instanceof ExitError && err.code === 1,
      )
      assert.match(io.stderr.join(''), /token mint returned no token/)
    },
  )

  // 12. gh timeout path triggers req.destroy(new Error(...)) and rejects
  await withEnvAndIo(
    t,
    {
      APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
      CLIENT_ID: 'Iv1.testclient',
      OWNER: 'acme-org',
      REPOSITORIES: 'repo-one',
    },
    async () => {
      globals[HTTPS_MOCK_SYMBOL] = createMockHttpsHandler(
        [{ triggerTimeout: true }],
        [],
      )
      await assert.rejects(
        () => runAppInstallationMinter(),
        /GET \/orgs\/acme-org\/installation timed out/,
      )
    },
  )
})

async function runCliEntrypointInWorker(options: {
  env: Record<string, string>
  mockSource: string
}): Promise<{ exitCode: number | undefined; output: string; stderr: string }> {
  return await new Promise((resolve, reject) => {
    const worker = new Worker(
      `
      import { readFileSync } from 'node:fs'
      import { registerHooks } from 'node:module'
      import { parentPort, workerData } from 'node:worker_threads'

      const httpsUrl = 'data:text/javascript,' + encodeURIComponent(workerData.mockSource)
      registerHooks({
        resolve(specifier, context, nextResolve) {
          if (context.parentURL === workerData.targetUrl && specifier === 'node:https') {
            return { shortCircuit: true, url: httpsUrl }
          }
          return nextResolve(specifier, context)
        },
      })

      for (const [key, value] of Object.entries(workerData.env)) {
        process.env[key] = value
      }
      process.argv[1] = workerData.targetPath

      let stderrText = ''
      let settled = false
      const finish = exitCode => {
        if (settled) {
          return
        }
        settled = true
        let output = ''
        try {
          output = readFileSync(workerData.env.GITHUB_OUTPUT, 'utf8')
        } catch {}
        parentPort.postMessage({ exitCode, output, stderr: stderrText })
      }

      process.stderr.write = chunk => {
        stderrText += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
        return true
      }
      process.stdout.write = () => true
      process.exit = code => {
        finish(code)
      }

      await import(workerData.targetUrl)
      setTimeout(() => finish(0), 100)
      `,
      {
        eval: true,
        workerData: {
          env: options.env,
          mockSource: options.mockSource,
          targetPath,
          targetUrl: pathToFileURL(targetPath).href,
        },
      },
    )
    worker.on('message', msg => {
      resolve(
        msg as { exitCode: number | undefined; output: string; stderr: string },
      )
    })
    worker.on('error', reject)
  })
}

test('CLI entrypoint guard runs main and formats all errorMessage branches', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pr-app-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const okOut = path.join(dir, 'ok-output.txt')
  const okResult = await runCliEntrypointInWorker({
    env: {
      APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
      CLIENT_ID: 'Iv1.cli',
      GITHUB_OUTPUT: okOut,
      OWNER: 'acme',
      REPOSITORIES: 'repo-one',
    },
    mockSource: `
      import { EventEmitter } from 'node:events'
      let call = 0
      export function request(_opts, cb) {
        call += 1
        const req = new EventEmitter()
        req.setTimeout = () => {}
        req.write = () => {}
        req.destroy = () => {}
        req.end = () => {
          const res = new EventEmitter()
          res.statusCode = call === 1 ? 200 : 201
          queueMicrotask(() => {
            cb(res)
            res.emit('data', Buffer.from(call === 1 ? '{"app_id":1,"id":2,"app_slug":"cli-app"}' : '{"token":"cli_tok"}'))
            res.emit('end')
          })
        }
        return req
      }
    `,
  })
  assert.equal(okResult.exitCode, 0)
  assert.match(okResult.output, /token=cli_tok/)

  const rejectionCases: Array<{ expected: RegExp; throwExpr: string }> = [
    { expected: /\[mint-app-token\] boom/, throwExpr: "new Error('boom')" },
    {
      expected: /\[mint-app-token\] Unknown error/,
      throwExpr: "new Error('')",
    },
    { expected: /\[mint-app-token\] Unknown error/, throwExpr: 'null' },
    { expected: /\[mint-app-token\] Unknown error/, throwExpr: 'undefined' },
    { expected: /\[mint-app-token\] Unknown error/, throwExpr: "''" },
    { expected: /\[mint-app-token\] Unknown error/, throwExpr: '{}' },
    {
      expected: /\[mint-app-token\] plain string failure/,
      throwExpr: "'plain string failure'",
    },
  ]

  for (const [idx, item] of rejectionCases.entries()) {
    const res = await runCliEntrypointInWorker({
      env: {
        APP_PRIVATE_KEY: TEST_PRIVATE_KEY,
        CLIENT_ID: 'Iv1.cli',
        GITHUB_OUTPUT: path.join(dir, `err-${idx}.txt`),
        OWNER: 'acme',
        REPOSITORIES: 'repo-one',
      },
      mockSource: `
        import { EventEmitter } from 'node:events'
        export function request() {
          const req = new EventEmitter()
          req.setTimeout = () => {}
          req.write = () => {}
          req.destroy = () => {}
          req.end = () => {
            queueMicrotask(() => req.emit('error', ${item.throwExpr}))
          }
          return req
        }
      `,
    })
    assert.equal(res.exitCode, 1)
    assert.match(res.stderr, item.expected)
  }
})
