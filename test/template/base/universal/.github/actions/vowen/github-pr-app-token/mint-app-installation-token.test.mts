import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'

import type * as MinterModuleNs from '../../../../../../../../template/base/universal/.github/actions/vowen/github-pr-app-token/mint-app-installation-token.mts'

type MinterModule = typeof MinterModuleNs

interface MockHttpsResponse {
  bodyChunks?: string[]
  statusCode?: number | undefined
}

interface MockHttpsCall {
  body: string
  options: Record<string, unknown>
}

interface MockHttpsState {
  calls: MockHttpsCall[]
  handler: (
    options: Record<string, unknown>,
    body: string,
  ) => {
    error?: unknown
    response?: MockHttpsResponse
    triggerTimeout?: boolean
  }
}

const HTTPS_MOCK_KEY = Symbol.for('vowen.test.mintAppInstallationToken.https')
const httpsState: MockHttpsState = {
  calls: [],
  handler: () => ({
    response: { bodyChunks: ['{}'], statusCode: 200 },
  }),
}
;(globalThis as Record<PropertyKey, unknown>)[HTTPS_MOCK_KEY] = httpsState

const TARGET_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../../../../template/base/universal/.github/actions/vowen/github-pr-app-token/mint-app-installation-token.mts',
      import.meta.url,
    ),
  ),
).href
const TARGET_PATH = fileURLToPath(TARGET_URL)

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === 'node:https' &&
      context.parentURL?.startsWith(TARGET_URL)
    ) {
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
          import { EventEmitter } from 'node:events'
          const state = globalThis[Symbol.for('vowen.test.mintAppInstallationToken.https')]
          export function request(options, onResponse) {
            const req = new EventEmitter()
            const bodyChunks = []
            let timeoutCb
            req.setTimeout = (_ms, cb) => {
              timeoutCb = cb
            }
            req.destroy = err => {
              queueMicrotask(() => req.emit('error', err))
            }
            req.write = chunk => {
              bodyChunks.push(String(chunk))
            }
            req.end = () => {
              const body = bodyChunks.join('')
              state.calls.push({ options, body })
              const outcome = state.handler(options, body)
              if (outcome.triggerTimeout && timeoutCb) {
                queueMicrotask(() => timeoutCb())
                return
              }
              if ('error' in outcome) {
                queueMicrotask(() => req.emit('error', outcome.error))
                return
              }
              const res = new EventEmitter()
              res.statusCode = outcome.response?.statusCode
              onResponse(res)
              queueMicrotask(() => {
                for (const chunk of outcome.response?.bodyChunks ?? []) {
                  res.emit('data', Buffer.from(chunk, 'utf8'))
                }
                res.emit('end')
              })
            }
            return req
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

class ExitSignal extends Error {
  readonly code: number | string | null | undefined

  constructor(code: number | string | null | undefined) {
    super(`process.exit(${String(code)})`)
    this.code = code
  }
}

const { privateKey: TEST_PRIVATE_KEY, publicKey: TEST_PUBLIC_KEY } =
  crypto.generateKeyPairSync('rsa', {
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

function saveEnv(): Record<string, string | undefined> {
  const snapshot: Record<string, string | undefined> = {}
  for (const key of ENV_KEYS) {
    snapshot[key] = process.env[key]
  }
  return snapshot
}

function restoreEnv(snapshot: Record<string, string | undefined>): void {
  for (const key of ENV_KEYS) {
    const value = snapshot[key]
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
}

function clearMintEnv(): void {
  for (const key of ENV_KEYS) {
    delete process.env[key]
  }
}

interface RuntimeContext {
  dir: string
  exitCodes: Array<number | string | null | undefined>
  outputPath: string
  stderrChunks: string[]
  stdoutChunks: string[]
}

async function withIsolatedRuntime(
  t: test.TestContext,
  fn: (ctx: RuntimeContext) => Promise<void>,
  options: { throwOnExit?: boolean } = {},
): Promise<void> {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-mint-app-token-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const outputPath = path.join(dir, 'github-output.txt')
  const envSnapshot = saveEnv()
  const previousExit = process.exit
  const previousStdoutWrite = process.stdout.write.bind(process.stdout)
  const previousStderrWrite = process.stderr.write.bind(process.stderr)
  const stdoutChunks: string[] = []
  const stderrChunks: string[] = []
  const exitCodes: Array<number | string | null | undefined> = []

  clearMintEnv()
  httpsState.calls = []
  httpsState.handler = () => ({
    response: { bodyChunks: ['{}'], statusCode: 200 },
  })

  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdoutChunks.push(String(chunk))
    return true
  }) as typeof process.stdout.write
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderrChunks.push(String(chunk))
    return true
  }) as typeof process.stderr.write
  process.exit = ((code?: number | string | null) => {
    exitCodes.push(code)
    if (options.throwOnExit !== false) {
      throw new ExitSignal(code)
    }
    return undefined as never
  }) as typeof process.exit

  try {
    await fn({ dir, exitCodes, outputPath, stderrChunks, stdoutChunks })
  } finally {
    process.exit = previousExit
    process.stdout.write = previousStdoutWrite
    process.stderr.write = previousStderrWrite
    restoreEnv(envSnapshot)
  }
}

let mod: MinterModule

test('top-level CLI guard catches thrown non-Error via die(errorMessage(e))', async t => {
  await withIsolatedRuntime(
    t,
    async ({ exitCodes, stderrChunks }) => {
      const initialArgv1 = process.argv[1]
      try {
        process.env['CLIENT_ID'] = '12345'
        process.env['APP_PRIVATE_KEY'] = TEST_PRIVATE_KEY
        process.env['OWNER'] = 'acme'
        process.env['REPOSITORIES'] = 'repo-one'
        process.argv[1] = TARGET_PATH

        httpsState.handler = () => ({
          error: {},
        })

        mod = (await import(TARGET_URL)) as MinterModule
        // Wait for the fire-and-forget async IIFE entrypoint to settle.
        await new Promise(resolve => setTimeout(resolve, 20))

        assert.deepEqual(exitCodes, [1])
        assert.match(
          stderrChunks.join(''),
          /^\[mint-app-token\] Unknown error\n$/u,
        )
      } finally {
        process.argv[1] = initialArgv1
      }
    },
    { throwOnExit: false },
  )
})

test('top-level CLI guard formats Error, empty Error, null, and string rejections', async () => {
  async function runEntrypointWorker(thrownKind: string) {
    return await new Promise<{ exitCode: number | undefined; stderr: string }>(
      (resolve, reject) => {
        const workerScript = `
          import { registerHooks } from 'node:module'
          import process from 'node:process'
          import { parentPort, workerData } from 'node:worker_threads'

          registerHooks({
            resolve(specifier, context, nextResolve) {
              if (specifier === 'node:https' && context.parentURL?.startsWith(workerData.targetUrl)) {
                return { shortCircuit: true, url: 'mock:worker-https' }
              }
              return nextResolve(specifier, context)
            },
            load(url, context, nextLoad) {
              if (url === 'mock:worker-https') {
                return {
                  format: 'module',
                  shortCircuit: true,
                  source: \`
                    import { EventEmitter } from 'node:events'
                    export function request() {
                      const req = new EventEmitter()
                      req.setTimeout = () => {}
                      req.destroy = () => {}
                      req.write = () => {}
                      req.end = () => {
                        queueMicrotask(() => req.emit('error', globalThis.__thrownValue))
                      }
                      return req
                    }
                  \`,
                }
              }
              return nextLoad(url, context)
            },
          })

          const values = {
            emptyError: new Error(''),
            errorWithMessage: new Error('boom-err'),
            nullVal: null,
            stringVal: 'boom-str',
          }
          globalThis.__thrownValue = values[workerData.thrownKind]
          process.env['CLIENT_ID'] = '12345'
          process.env['APP_PRIVATE_KEY'] = workerData.privateKey
          process.env['OWNER'] = 'acme'
          process.env['REPOSITORIES'] = 'repo-one'
          process.argv[1] = workerData.targetPath

          let stderr = ''
          let exitCode
          process.stderr.write = chunk => {
            stderr += String(chunk)
            return true
          }
          process.exit = code => {
            exitCode = code
          }

          await import(workerData.targetUrl)
          await new Promise(r => setTimeout(r, 20))
          parentPort.postMessage({ exitCode, stderr })
        `
        const worker = new Worker(workerScript, {
          eval: true,
          workerData: {
            privateKey: TEST_PRIVATE_KEY,
            targetPath: TARGET_PATH,
            targetUrl: TARGET_URL,
            thrownKind,
          },
        })
        worker.once('message', msg => {
          void worker.terminate()
          resolve(msg as { exitCode: number | undefined; stderr: string })
        })
        worker.once('error', reject)
      },
    )
  }

  const errMsg = await runEntrypointWorker('errorWithMessage')
  assert.equal(errMsg.exitCode, 1)
  assert.equal(errMsg.stderr, '[mint-app-token] boom-err\n')

  const emptyErr = await runEntrypointWorker('emptyError')
  assert.equal(emptyErr.exitCode, 1)
  assert.equal(emptyErr.stderr, '[mint-app-token] Unknown error\n')

  const nullErr = await runEntrypointWorker('nullVal')
  assert.equal(nullErr.exitCode, 1)
  assert.equal(nullErr.stderr, '[mint-app-token] Unknown error\n')

  const strErr = await runEntrypointWorker('stringVal')
  assert.equal(strErr.exitCode, 1)
  assert.equal(strErr.stderr, '[mint-app-token] boom-str\n')
})

test('parsePermissions returns undefined for blank input and parses valid objects', () => {
  assert.equal(mod.parsePermissions(undefined), undefined)
  assert.equal(mod.parsePermissions(''), undefined)
  assert.equal(mod.parsePermissions('  \n\t '), undefined)
  assert.deepEqual(
    mod.parsePermissions('{"contents":"write","pull_requests":"read"}'),
    { contents: 'write', pull_requests: 'read' },
  )
})

test('parsePermissions rejects malformed JSON, non-objects, arrays, and empty objects', () => {
  assert.throws(
    () => mod.parsePermissions('{bad'),
    /PERMISSIONS is not valid JSON/u,
  )
  for (const invalid of ['null', '[]', '"str"', '42', 'true', '{}']) {
    assert.throws(
      () => mod.parsePermissions(invalid),
      /PERMISSIONS must be a non-empty JSON object/u,
    )
  }
})

test('formatAppPermissionLabel formats snake_case permission keys', () => {
  assert.equal(mod.formatAppPermissionLabel('contents'), 'Contents')
  assert.equal(mod.formatAppPermissionLabel('pull_requests'), 'Pull requests')
  assert.equal(
    mod.formatAppPermissionLabel('security_events'),
    'Security events',
  )
  assert.equal(mod.formatAppPermissionLabel(''), '')
})

test('findMissingAppPermissions detects ungranted and under-granted scopes in sorted order', () => {
  assert.deepEqual(mod.findMissingAppPermissions(undefined), [])
  assert.deepEqual(mod.findMissingAppPermissions({}), [])
  assert.deepEqual(
    mod.findMissingAppPermissions({
      granted: { contents: 'admin', issues: 'write', metadata: 'read' },
      requested: { contents: 'write', issues: 'read', metadata: 'read' },
    }),
    [],
  )
  assert.deepEqual(
    mod.findMissingAppPermissions({
      granted: { contents: 'read', metadata: 'read' },
      requested: {
        contents: 'write',
        deployments: 'admin',
        issues: 'read',
        metadata: 'read',
        unknown_target: 'unknown_level',
      },
    }),
    [
      { granted: 'read', scope: 'contents', wanted: 'write' },
      { granted: undefined, scope: 'deployments', wanted: 'admin' },
      { granted: undefined, scope: 'issues', wanted: 'read' },
    ],
  )
})

test('formatAppPermissionShortfall renders shortfall details and defaults', () => {
  const emptyMsg = mod.formatAppPermissionShortfall(undefined)
  assert.match(
    emptyMsg,
    /the  GitHub App installation on  does not grant every requested permission\./u,
  )

  const msg = mod.formatAppPermissionShortfall({
    missing: [
      { granted: undefined, scope: 'issues', wanted: 'read' },
      { granted: 'read', scope: 'pull_requests', wanted: 'write' },
    ],
    owner: 'acme',
    slug: 'vowen-bot',
  })
  assert.match(msg, /vowen-bot GitHub App installation on acme/u)
  assert.match(msg, /Saw: issues = <not granted>; wanted read\./u)
  assert.match(msg, /Saw: pull_requests = read; wanted write\./u)
  assert.match(msg, /Repository permissions -> Issues -> Read-only/u)
  assert.match(
    msg,
    /Repository permissions -> Pull requests -> Read and write/u,
  )
})

test('formatAppTokenMintFailure handles 5xx, 422, and other non-201 statuses', () => {
  const err500 = mod.formatAppTokenMintFailure({
    installationId: 99,
    owner: 'acme',
    slug: 'vowen-bot',
    status: 503,
  })
  assert.match(err500, /HTTP 503/u)
  assert.match(err500, /GitHub returned a server error/u)

  const err422 = mod.formatAppTokenMintFailure({
    installationId: 99,
    owner: 'acme',
    slug: 'vowen-bot',
    status: 422,
  })
  assert.match(err422, /HTTP 422/u)
  assert.match(err422, /rejected the requested repositories or permissions/u)
  assert.match(err422, /Ask the vowen-bot App owner/u)

  const err403 = mod.formatAppTokenMintFailure({
    installationId: 99,
    owner: 'acme',
    slug: 'vowen-bot',
    status: 403,
  })
  assert.match(err403, /HTTP 403/u)
  assert.match(err403, /rejected the installation-token request/u)
})

test('parseRepositories splits comma/newline lists and rejects blank inputs', () => {
  assert.throws(
    () => mod.parseRepositories(undefined),
    /Saw: a blank value; wanted one or more repository names/u,
  )
  assert.throws(
    () => mod.parseRepositories('  \n\t '),
    /Saw: a blank value; wanted one or more repository names/u,
  )
  assert.throws(
    () => mod.parseRepositories(', ,\n , '),
    /Saw: no repository names; wanted one or more names/u,
  )
  assert.deepEqual(mod.parseRepositories('alpha, beta\ngamma\n\n  delta , '), [
    'alpha',
    'beta',
    'gamma',
    'delta',
  ])
})

test('appCredentialEnvironment selects credential env names by role', () => {
  const defaultCreds = mod.appCredentialEnvironment(undefined)
  assert.equal(Object.getPrototypeOf(defaultCreds), null)
  assert.deepEqual(
    { ...defaultCreds },
    { clientId: 'CLIENT_ID', privateKey: 'APP_PRIVATE_KEY' },
  )

  assert.deepEqual(
    { ...mod.appCredentialEnvironment('pr') },
    { clientId: 'VOWEN_PR_CLIENT_ID', privateKey: 'VOWEN_PR_APP_PRIVATE_KEY' },
  )
  assert.deepEqual(
    { ...mod.appCredentialEnvironment('release') },
    {
      clientId: 'VOWEN_RELEASE_CLIENT_ID',
      privateKey: 'VOWEN_RELEASE_APP_PRIVATE_KEY',
    },
  )
  assert.throws(
    () => mod.appCredentialEnvironment('admin'),
    /App credential role is invalid/u,
  )
})

test('appInstallationIdentityOutputs validates app_id and id', () => {
  assert.equal(mod.appInstallationIdentityOutputs(undefined), '')
  assert.equal(mod.appInstallationIdentityOutputs({}), '')
  assert.equal(mod.appInstallationIdentityOutputs({ app_id: 0, id: 10 }), '')
  assert.equal(mod.appInstallationIdentityOutputs({ app_id: 10, id: -1 }), '')
  assert.equal(mod.appInstallationIdentityOutputs({ app_id: 1.5, id: 10 }), '')
  assert.equal(
    mod.appInstallationIdentityOutputs({
      app_id: Number.MAX_SAFE_INTEGER + 1,
      id: 10,
    }),
    '',
  )
  assert.equal(
    mod.appInstallationIdentityOutputs({ app_id: 123, id: 456 }),
    'app-id=123\ninstallation-id=456\n',
  )
})

test('appInstallationPermissionMetadata normalizes installation fields', () => {
  assert.deepEqual(mod.appInstallationPermissionMetadata(undefined), {
    permissions: {},
    repositoryAccessVerified: false,
    repositorySelection: undefined,
    slug: undefined,
  })

  assert.deepEqual(
    mod.appInstallationPermissionMetadata({
      app_id: 77,
      app_slug: 'vowen-app-1',
      id: 88,
      permissions: {
        actions: 'read',
        contents: 'write',
        deployments: 'admin',
        issues: 'none',
        unrelated: 'write',
      },
      repository_selection: 'selected',
    }),
    {
      appId: 77,
      installationId: 88,
      permissions: {
        actions: 'read',
        contents: 'write',
        deployments: 'admin',
      },
      repositoryAccessVerified: false,
      repositorySelection: 'selected',
      slug: 'vowen-app-1',
    },
  )

  assert.deepEqual(
    mod.appInstallationPermissionMetadata({
      app_id: 0,
      app_slug: 'Invalid_Slug!',
      id: 88,
      repository_selection: 'invalid',
    }),
    {
      permissions: {},
      repositoryAccessVerified: false,
      repositorySelection: undefined,
      slug: undefined,
    },
  )
})

test('requestAppInstallationToken retries transient 5xx responses and stops at attempt 2', async () => {
  const sleeps: number[] = []
  let callCount = 0
  const responses = [
    { body: 'err1', status: 500 },
    { body: 'err2', status: 502 },
    { body: '{"token":"ok"}', status: 201 },
  ]
  const result = await mod.requestAppInstallationToken({
    body: '{"repositories":["r"]}',
    jwt: 'jwt-1',
    method: 'POST',
    path: '/app/installations/1/access_tokens',
    requestImpl: async () => responses[callCount++]!,
    sleepImpl: async ms => {
      sleeps.push(ms)
    },
  })
  assert.deepEqual(result, { body: '{"token":"ok"}', status: 201 })
  assert.deepEqual(sleeps, [1000, 2000])

  const exhaustedSleeps: number[] = []
  let exhaustedCalls = 0
  const exhausted = await mod.requestAppInstallationToken({
    body: '{}',
    jwt: 'jwt-2',
    method: 'POST',
    path: '/app/installations/1/access_tokens',
    requestImpl: async () => {
      exhaustedCalls += 1
      return { body: 'down', status: exhaustedCalls === 1 ? 503 : 504 }
    },
    sleepImpl: async ms => {
      exhaustedSleeps.push(ms)
    },
  })
  assert.equal(exhaustedCalls, 3)
  assert.deepEqual(exhaustedSleeps, [1000, 2000])
  assert.deepEqual(exhausted, { body: 'down', status: 504 })

  let nonRetryCalls = 0
  const nonRetry = await mod.requestAppInstallationToken({
    body: '{}',
    jwt: 'jwt-3',
    method: 'POST',
    path: '/app/installations/1/access_tokens',
    requestImpl: async () => {
      nonRetryCalls += 1
      return { body: 'bad', status: 422 }
    },
    sleepImpl: async () => {
      throw new Error('should not sleep')
    },
  })
  assert.equal(nonRetryCalls, 1)
  assert.deepEqual(nonRetry, { body: 'bad', status: 422 })
})

test('requestAppInstallationToken default gh/sleep handles HTTP chunks, missing statusCode, timeouts, and errors', async t => {
  await withIsolatedRuntime(t, async () => {
    const origSetTimeout = globalThis.setTimeout
    globalThis.setTimeout = ((fn: () => void) => {
      queueMicrotask(fn)
      return 0 as unknown as ReturnType<typeof setTimeout>
    }) as typeof setTimeout
    try {
      let attempt = 0
      httpsState.handler = () => {
        attempt += 1
        if (attempt === 1) {
          return { response: { bodyChunks: ['retry'], statusCode: 502 } }
        }
        return {
          response: { bodyChunks: ['{"ok":', 'true}'], statusCode: 201 },
        }
      }

      const res = await mod.requestAppInstallationToken({
        body: '{"a":1}',
        jwt: 'jwt-token',
        method: 'POST',
        path: '/app/installations/5/access_tokens',
      })
      assert.deepEqual(res, { body: '{"ok":true}', status: 201 })
      assert.equal(httpsState.calls.length, 2)
      const firstHeaders = httpsState.calls[0]?.options['headers'] as
        | Record<string, string>
        | undefined
      assert.equal(firstHeaders?.['content-type'], 'application/json')
      assert.equal(firstHeaders?.['content-length'], '7')

      httpsState.handler = () => ({
        response: { bodyChunks: [], statusCode: undefined },
      })
      const noStatus = await mod.requestAppInstallationToken({
        jwt: 'jwt-token',
        method: 'GET',
        path: '/orgs/acme/installation',
      })
      assert.deepEqual(noStatus, { body: '', status: 0 })

      httpsState.handler = () => ({ triggerTimeout: true })
      await assert.rejects(
        () =>
          mod.requestAppInstallationToken({
            jwt: 'jwt-token',
            method: 'GET',
            path: '/orgs/acme/installation',
          }),
        /GET \/orgs\/acme\/installation timed out/u,
      )

      httpsState.handler = () => ({ error: new Error('ECONNRESET') })
      await assert.rejects(
        () =>
          mod.requestAppInstallationToken({
            jwt: 'jwt-token',
            method: 'POST',
            path: '/app/installations/5/access_tokens',
          }),
        /ECONNRESET/u,
      )
    } finally {
      globalThis.setTimeout = origSetTimeout
    }
  })
})

test('runAppInstallationMinter mints token via default gh, masks token, and writes outputs', async t => {
  await withIsolatedRuntime(
    t,
    async ({ outputPath, stderrChunks, stdoutChunks }) => {
      process.env['CLIENT_ID'] = 'Iv1.123456'
      process.env['APP_PRIVATE_KEY'] = TEST_PRIVATE_KEY
      process.env['OWNER'] = 'my org'
      process.env['REPOSITORIES'] = 'repo-a, repo-b'
      process.env['PERMISSIONS'] = '{"contents":"write"}'
      process.env['GITHUB_OUTPUT'] = outputPath

      httpsState.handler = options => {
        const reqPath = String(options['path'])
        if (reqPath === '/orgs/my%20org/installation') {
          return {
            response: {
              bodyChunks: [
                JSON.stringify({
                  app_id: 101,
                  app_slug: 'vowen-pr-app',
                  id: 202,
                  permissions: { contents: 'write', metadata: 'read' },
                  repository_selection: 'selected',
                }),
              ],
              statusCode: 200,
            },
          }
        }
        if (reqPath === '/app/installations/202/access_tokens') {
          return {
            response: {
              bodyChunks: [JSON.stringify({ token: 'ghs_secret_token' })],
              statusCode: 201,
            },
          }
        }
        return { response: { bodyChunks: ['not found'], statusCode: 404 } }
      }

      await mod.runAppInstallationMinter()

      assert.equal(stderrChunks.length, 0)
      assert.deepEqual(stdoutChunks, ['::add-mask::ghs_secret_token\n'])

      const written = readFileSync(outputPath, 'utf8')
      assert.equal(
        written,
        'token=ghs_secret_token\napp-id=101\ninstallation-id=202\nslug=vowen-pr-app\n',
      )

      const getCall = httpsState.calls[0]!
      const authHeader = (getCall.options['headers'] as Record<string, string>)[
        'authorization'
      ]!
      const jwt = authHeader.replace(/^Bearer /u, '')
      const [headerB64, payloadB64, sigB64] = jwt.split('.')
      assert.ok(headerB64 && payloadB64 && sigB64)
      assert.deepEqual(
        JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8')),
        { alg: 'RS256', typ: 'JWT' },
      )
      const claims = JSON.parse(
        Buffer.from(payloadB64, 'base64url').toString('utf8'),
      ) as { exp: number; iat: number; iss: string }
      assert.equal(claims.iss, 'Iv1.123456')
      assert.equal(claims.exp - claims.iat, 600)
      const verified = crypto
        .createVerify('RSA-SHA256')
        .update(`${headerB64}.${payloadB64}`)
        .verify(TEST_PUBLIC_KEY, sigB64, 'base64url')
      assert.equal(verified, true)

      const postCall = httpsState.calls[1]!
      assert.deepEqual(JSON.parse(postCall.body), {
        permissions: { contents: 'write' },
        repositories: ['repo-a', 'repo-b'],
      })
    },
  )
})

test('runAppInstallationMinter supports CREDENTIAL_ROLE, omits mask/permissions/slug when absent', async t => {
  await withIsolatedRuntime(t, async ({ outputPath, stdoutChunks }) => {
    process.env['CREDENTIAL_ROLE'] = 'release'
    process.env['VOWEN_RELEASE_CLIENT_ID'] = 'Iv1.release'
    process.env['VOWEN_RELEASE_APP_PRIVATE_KEY'] = TEST_PRIVATE_KEY
    process.env['OWNER'] = 'acme'
    process.env['REPOSITORIES'] = 'repo-release'
    process.env['GITHUB_OUTPUT'] = outputPath

    httpsState.handler = options => {
      if (String(options['path']).endsWith('/installation')) {
        return {
          response: {
            bodyChunks: [
              JSON.stringify({
                app_id: 0,
                app_slug: '',
                id: 303,
              }),
            ],
            statusCode: 200,
          },
        }
      }
      return {
        response: {
          bodyChunks: [JSON.stringify({ token: 'ghs_release_token' })],
          statusCode: 201,
        },
      }
    }

    await mod.runAppInstallationMinter()

    assert.deepEqual(stdoutChunks, [])
    assert.equal(readFileSync(outputPath, 'utf8'), 'token=ghs_release_token\n')
    const postCall = httpsState.calls[1]!
    assert.deepEqual(JSON.parse(postCall.body), {
      repositories: ['repo-release'],
    })
  })
})

test('runAppInstallationMinter INSPECT_PERMISSIONS=1 writes metadata and exits before minting', async t => {
  await withIsolatedRuntime(t, async ({ outputPath }) => {
    process.env['INSPECT_PERMISSIONS'] = '1'
    process.env['CLIENT_ID'] = 'Iv1.inspect'
    process.env['APP_PRIVATE_KEY'] = TEST_PRIVATE_KEY
    process.env['OWNER'] = 'acme'
    process.env['REPOSITORIES'] = 'repo-one'
    process.env['GITHUB_OUTPUT'] = outputPath

    await mod.runAppInstallationMinter(async () => ({
      body: JSON.stringify({
        app_id: 11,
        app_slug: 'inspector-app',
        id: 22,
        permissions: { contents: 'read' },
        repository_selection: 'all',
      }),
      status: 200,
    }))

    assert.deepEqual(JSON.parse(readFileSync(outputPath, 'utf8')), {
      appId: 11,
      installationId: 22,
      permissions: { contents: 'read' },
      repositoryAccessVerified: false,
      repositorySelection: 'all',
      slug: 'inspector-app',
    })
    assert.equal(httpsState.calls.length, 0)
  })
})

test('runAppInstallationMinter calls die on missing env and masks protected children', async t => {
  await withIsolatedRuntime(t, async ({ exitCodes, stderrChunks }) => {
    await assert.rejects(() => mod.runAppInstallationMinter(), ExitSignal)
    assert.deepEqual(exitCodes, [1])
    assert.match(stderrChunks.join(''), /required env CLIENT_ID is not set/u)
  })

  await withIsolatedRuntime(t, async ({ exitCodes, stderrChunks }) => {
    process.env['CREDENTIAL_ROLE'] = 'pr'
    await assert.rejects(() => mod.runAppInstallationMinter(), ExitSignal)
    assert.deepEqual(exitCodes, [1])
    assert.match(stderrChunks.join(''), /protected credential child/u)
  })

  await withIsolatedRuntime(t, async ({ exitCodes, stderrChunks }) => {
    process.env['INSPECT_PERMISSIONS'] = '1'
    await assert.rejects(() => mod.runAppInstallationMinter(), ExitSignal)
    assert.deepEqual(exitCodes, [1])
    assert.match(stderrChunks.join(''), /protected credential child/u)
  })
})

test('runAppInstallationMinter calls die on lookup failure, missing id, shortfall, mint failure, and empty token', async t => {
  await withIsolatedRuntime(t, async ({ stderrChunks }) => {
    process.env['CLIENT_ID'] = 'Iv1.1'
    process.env['APP_PRIVATE_KEY'] = TEST_PRIVATE_KEY
    process.env['OWNER'] = 'acme'
    process.env['REPOSITORIES'] = 'repo-1'
    await assert.rejects(
      () =>
        mod.runAppInstallationMinter(async () => ({
          body: 'Not Found',
          status: 404,
        })),
      ExitSignal,
    )
    assert.match(stderrChunks.join(''), /installation lookup failed: HTTP 404/u)
  })

  await withIsolatedRuntime(t, async ({ stderrChunks }) => {
    process.env['CLIENT_ID'] = 'Iv1.1'
    process.env['APP_PRIVATE_KEY'] = TEST_PRIVATE_KEY
    process.env['OWNER'] = 'acme'
    process.env['REPOSITORIES'] = 'repo-1'
    await assert.rejects(
      () =>
        mod.runAppInstallationMinter(async () => ({
          body: JSON.stringify({ id: null }),
          status: 200,
        })),
      ExitSignal,
    )
    assert.match(stderrChunks.join(''), /installation lookup returned no id/u)
  })

  await withIsolatedRuntime(t, async ({ stderrChunks }) => {
    process.env['CLIENT_ID'] = 'Iv1.1'
    process.env['APP_PRIVATE_KEY'] = TEST_PRIVATE_KEY
    process.env['OWNER'] = 'acme'
    process.env['REPOSITORIES'] = 'repo-1'
    process.env['PERMISSIONS'] = '{"contents":"write"}'
    await assert.rejects(
      () =>
        mod.runAppInstallationMinter(async () => ({
          body: JSON.stringify({ id: 10, permissions: { contents: 'read' } }),
          status: 200,
        })),
      ExitSignal,
    )
    assert.match(
      stderrChunks.join(''),
      /the <app> GitHub App installation on acme/u,
    )
  })

  await withIsolatedRuntime(t, async ({ stderrChunks }) => {
    process.env['CLIENT_ID'] = 'Iv1.1'
    process.env['APP_PRIVATE_KEY'] = TEST_PRIVATE_KEY
    process.env['OWNER'] = 'acme'
    process.env['REPOSITORIES'] = 'repo-1'
    httpsState.handler = () => ({
      response: { bodyChunks: ['{"message":"forbidden"}'], statusCode: 422 },
    })
    await assert.rejects(
      () =>
        mod.runAppInstallationMinter(async () => ({
          body: JSON.stringify({ id: 10 }),
          status: 200,
        })),
      ExitSignal,
    )
    assert.match(stderrChunks.join(''), /token mint failed: HTTP 422/u)
    assert.match(stderrChunks.join(''), /Ask the <app> App owner/u)
  })

  await withIsolatedRuntime(t, async ({ stderrChunks }) => {
    process.env['CLIENT_ID'] = 'Iv1.1'
    process.env['APP_PRIVATE_KEY'] = TEST_PRIVATE_KEY
    process.env['OWNER'] = 'acme'
    process.env['REPOSITORIES'] = 'repo-1'
    httpsState.handler = () => ({
      response: { bodyChunks: ['{}'], statusCode: 201 },
    })
    await assert.rejects(
      () =>
        mod.runAppInstallationMinter(async () => ({
          body: JSON.stringify({ app_slug: 'my-app', id: 10 }),
          status: 200,
        })),
      ExitSignal,
    )
    assert.match(stderrChunks.join(''), /token mint returned no token/u)
  })
})
