import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

interface AuthIdentityMockState {
  confirmCalls: Array<{ default?: boolean; message: string }>
  confirmImpl: (config: {
    default?: boolean
    message: string
  }) => Promise<boolean>
  ensureNpmLoginCalls: unknown[]
  ensureNpmLoginImpl: (options?: unknown) => Promise<boolean>
  httpJsonCalls: Array<{ options: unknown; url: string }>
  httpJsonImpl: (url: string, options?: unknown) => Promise<unknown>
  logs: Array<{ level: 'fail' | 'log' | 'success'; message: string }>
  runCaptureCalls: Array<{
    args: string[]
    cmd: string
    cwd: string
    options: unknown
  }>
  runCaptureImpl: (
    cmd: string,
    args: string[],
    cwd: string,
    options?: unknown,
  ) => Promise<{ code: number; stdout: string }>
  runInheritCalls: Array<{
    args: string[]
    cmd: string
    cwd: string
    env: unknown
  }>
  runInheritImpl: (
    cmd: string,
    args: string[],
    cwd: string,
    env?: unknown,
  ) => Promise<number>
  scratchCwd: string
  stageCommand: {
    argsPrefix: string[]
    command: string
    env: NodeJS.ProcessEnv
  }
}

class MockHttpResponseError extends Error {
  response: { status: number }
  constructor(status: number, message = `HTTP ${status}`) {
    super(message)
    this.response = { status }
  }
}

const MOCK_KEY = Symbol.for('vowen.test.npmAuthIdentityMocks')
const mockState: AuthIdentityMockState = {
  confirmCalls: [],
  confirmImpl: async () => false,
  ensureNpmLoginCalls: [],
  ensureNpmLoginImpl: async () => false,
  httpJsonCalls: [],
  httpJsonImpl: async () => ({ maintainers: [] }),
  logs: [],
  runCaptureCalls: [],
  runCaptureImpl: async () => ({ code: 0, stdout: '' }),
  runInheritCalls: [],
  runInheritImpl: async () => 0,
  scratchCwd: os.tmpdir(),
  stageCommand: {
    argsPrefix: [],
    command: 'pnpm',
    env: { PATH: '/usr/bin' },
  },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:auth-identity-vowen-helpers') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmAuthIdentityMocks')]
          export async function confirm(config) {
            state.confirmCalls.push(config)
            return state.confirmImpl(config)
          }
        `,
      }
    }
    if (url === 'mock:auth-identity-http-request') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmAuthIdentityMocks')]
          export class HttpResponseError extends Error {
            constructor(response) {
              super('HTTP ' + response.status)
              this.response = response
            }
          }
          export async function httpJson(url, options) {
            state.httpJsonCalls.push({ url, options })
            return state.httpJsonImpl(url, options)
          }
        `,
      }
    }
    if (url === 'mock:auth-identity-login') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmAuthIdentityMocks')]
          export async function ensureNpmLogin(options) {
            state.ensureNpmLoginCalls.push(options)
            return state.ensureNpmLoginImpl(options)
          }
        `,
      }
    }
    if (url === 'mock:auth-identity-stage-command') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmAuthIdentityMocks')]
          export function resolveNpmStageCommand() {
            return state.stageCommand
          }
        `,
      }
    }
    if (url === 'mock:auth-identity-npm-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmAuthIdentityMocks')]
          export function npmScratchCwd() {
            return state.scratchCwd
          }
        `,
      }
    }
    if (url === 'mock:auth-identity-registry-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmAuthIdentityMocks')]
          export const logger = {
            log(message) { state.logs.push({ level: 'log', message }) },
            fail(message) { state.logs.push({ level: 'fail', message }) },
            success(message) { state.logs.push({ level: 'success', message }) },
          }
          export async function runCapture(cmd, args, cwd, options) {
            state.runCaptureCalls.push({ cmd, args, cwd, options })
            return state.runCaptureImpl(cmd, args, cwd, options)
          }
          export async function runInherit(cmd, args, cwd, env) {
            state.runInheritCalls.push({ cmd, args, cwd, env })
            return state.runInheritImpl(cmd, args, cwd, env)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/registry/npm/auth-identity.mts',
      )
    ) {
      if (specifier === './vowen-helpers.mts') {
        return { shortCircuit: true, url: 'mock:auth-identity-vowen-helpers' }
      }
      if (specifier === '../../http-request.mts') {
        return { shortCircuit: true, url: 'mock:auth-identity-http-request' }
      }
      if (specifier === './login.mts') {
        return { shortCircuit: true, url: 'mock:auth-identity-login' }
      }
      if (specifier === './stage-command.mts') {
        return { shortCircuit: true, url: 'mock:auth-identity-stage-command' }
      }
      if (specifier === './shared.mts') {
        return { shortCircuit: true, url: 'mock:auth-identity-npm-shared' }
      }
      if (specifier === '../shared.mts') {
        return {
          shortCircuit: true,
          url: 'mock:auth-identity-registry-shared',
        }
      }
    }
    return nextResolve(specifier, context)
  },
})

const authIdentityUrl = new URL(
  '../../../../../.vowen/scripts/registry/npm/auth-identity.mts',
  import.meta.url,
)
const {
  describeNpmIdentity,
  ensureNpmIdentity,
  npmIdentityFor,
  npmWhoami,
  readPackageMaintainers,
  runCli,
} = await import(authIdentityUrl.href)

const httpModule = await import('mock:auth-identity-http-request')
const MockedHttpResponseError =
  httpModule.HttpResponseError as typeof MockHttpResponseError

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.confirmCalls.length = 0
  mockState.confirmImpl = async () => false
  mockState.ensureNpmLoginCalls.length = 0
  mockState.ensureNpmLoginImpl = async () => false
  mockState.httpJsonCalls.length = 0
  mockState.httpJsonImpl = async () => ({ maintainers: [] })
  mockState.logs.length = 0
  mockState.runCaptureCalls.length = 0
  mockState.runCaptureImpl = async () => ({ code: 0, stdout: '' })
  mockState.runInheritCalls.length = 0
  mockState.runInheritImpl = async () => 0
  mockState.scratchCwd = '/tmp/vowen-scratch-cwd'
  mockState.stageCommand = {
    argsPrefix: [],
    command: 'pnpm',
    env: { PATH: '/usr/bin' },
  }
}

test('npmWhoami trims username on exit 0 and returns undefined on empty or non-zero', async () => {
  resetMocks()
  mockState.stageCommand = {
    argsPrefix: ['/pinned/npm-cli.js'],
    command: '/pinned/node',
    env: { PATH: '/pinned' },
  }
  mockState.runCaptureImpl = async () => ({ code: 0, stdout: '  alice \n' })
  assert.equal(await npmWhoami(), 'alice')
  assert.deepEqual(mockState.runCaptureCalls[0], {
    cmd: '/pinned/node',
    args: ['/pinned/npm-cli.js', 'whoami'],
    cwd: '/tmp/vowen-scratch-cwd',
    options: { env: { PATH: '/pinned' } },
  })

  mockState.runCaptureImpl = async () => ({ code: 0, stdout: '   \n' })
  assert.equal(await npmWhoami(), undefined)

  mockState.runCaptureImpl = async () => ({ code: 1, stdout: 'alice' })
  assert.equal(await npmWhoami(), undefined)
})

test('readPackageMaintainers encodes scoped names and handles known, 404, and failures', async () => {
  resetMocks()
  mockState.httpJsonImpl = async () => ({
    maintainers: [{ name: 'alice' }, { name: '' }, {}, { name: 'bob' }],
  })
  assert.deepEqual(await readPackageMaintainers('@vowen/cli'), {
    kind: 'known',
    names: ['alice', 'bob'],
  })
  assert.equal(
    mockState.httpJsonCalls[0]?.url,
    'https://registry.npmjs.org/@vowen%2Fcli',
  )

  mockState.httpJsonImpl = async () => ({})
  assert.deepEqual(await readPackageMaintainers('unscoped-pkg'), {
    kind: 'known',
    names: [],
  })
  assert.equal(
    mockState.httpJsonCalls[1]?.url,
    'https://registry.npmjs.org/unscoped-pkg',
  )

  mockState.httpJsonImpl = async () => {
    throw new MockedHttpResponseError({ status: 404 } as unknown as number)
  }
  assert.deepEqual(await readPackageMaintainers('new-pkg'), {
    kind: 'unpublished',
  })

  mockState.httpJsonImpl = async () => {
    throw new MockedHttpResponseError({ status: 503 } as unknown as number)
  }
  assert.deepEqual(await readPackageMaintainers('down-pkg'), {
    kind: 'unreachable',
    detail: 'HTTP 503',
  })

  mockState.httpJsonImpl = async () => {
    throw new Error('socket hang up')
  }
  assert.deepEqual(await readPackageMaintainers('err-pkg'), {
    kind: 'unreachable',
    detail: 'socket hang up',
  })
})

test('describeNpmIdentity formats ok, unreachable, and wrong-account diagnoses', () => {
  assert.deepEqual(
    describeNpmIdentity(
      {
        currentUser: 'alice',
        ok: true,
        read: { kind: 'known', names: ['alice', 'bob'] },
      },
      'pkg',
    ),
    ['npm identity: alice; pkg maintainers: alice, bob.'],
  )

  assert.deepEqual(
    describeNpmIdentity(
      {
        currentUser: undefined,
        ok: true,
        read: { kind: 'unpublished' },
      },
      'pkg',
    ),
    [
      'npm identity: <logged out>; pkg maintainers: <unpublished — first publish, nothing to match>.',
    ],
  )

  const unreachable = describeNpmIdentity(
    {
      currentUser: 'alice',
      ok: false,
      read: { detail: 'ETIMEDOUT', kind: 'unreachable' },
    },
    'pkg',
  )
  assert.equal(unreachable.length, 3)
  assert.match(unreachable[0] ?? '', /<unreachable: ETIMEDOUT>/u)
  assert.match(unreachable[1] ?? '', /CANNOT be verified/u)
  assert.match(unreachable[2] ?? '', /npm view pkg maintainers/u)

  const mismatch = describeNpmIdentity(
    {
      currentUser: undefined,
      ok: false,
      read: { kind: 'known', names: [] },
    },
    'pkg',
  )
  assert.equal(mismatch.length, 3)
  assert.match(mismatch[0] ?? '', /<logged out>; pkg maintainers: <none>/u)
  assert.match(mismatch[1] ?? '', /EMPTY stage list for pkg/u)
  assert.match(mismatch[2] ?? '', /npm logout/u)
})

test('npmIdentityFor combines whoami and maintainer reads', async () => {
  resetMocks()
  mockState.runCaptureImpl = async () => ({ code: 1, stdout: '' })
  mockState.httpJsonImpl = async () => {
    throw new MockedHttpResponseError({ status: 404 } as unknown as number)
  }
  assert.deepEqual(await npmIdentityFor('brand-new'), {
    currentUser: undefined,
    ok: true,
    read: { kind: 'unpublished' },
  })

  mockState.runCaptureImpl = async () => ({ code: 0, stdout: 'alice\n' })
  mockState.httpJsonImpl = async () => ({ maintainers: [{ name: 'alice' }] })
  assert.deepEqual(await npmIdentityFor('my-pkg'), {
    currentUser: 'alice',
    ok: true,
    read: { kind: 'known', names: ['alice'] },
  })

  mockState.runCaptureImpl = async () => ({ code: 0, stdout: 'bob\n' })
  assert.deepEqual(await npmIdentityFor('my-pkg'), {
    currentUser: 'bob',
    ok: false,
    read: { kind: 'known', names: ['alice'] },
  })
})

test('ensureNpmIdentity handles logged-out login repair and direct success', async () => {
  resetMocks()
  mockState.runCaptureImpl = async () => ({ code: 1, stdout: '' })
  mockState.httpJsonImpl = async () => ({ maintainers: [{ name: 'alice' }] })
  mockState.ensureNpmLoginImpl = async () => false

  assert.equal(await ensureNpmIdentity('my-pkg'), false)
  assert.equal(mockState.ensureNpmLoginCalls.length, 1)

  resetMocks()
  let whoamiAttempts = 0
  mockState.runCaptureImpl = async () => {
    whoamiAttempts += 1
    return whoamiAttempts === 1
      ? { code: 1, stdout: '' }
      : { code: 0, stdout: 'alice\n' }
  }
  mockState.httpJsonImpl = async () => ({ maintainers: [{ name: 'alice' }] })
  mockState.ensureNpmLoginImpl = async () => true
  const publishContext = {
    distTag: 'latest',
    packageName: 'my-pkg',
    version: '1.0.0',
  } as never

  assert.equal(await ensureNpmIdentity('my-pkg', { publishContext }), true)
  assert.deepEqual(mockState.ensureNpmLoginCalls, [{ publishContext }])
  assert.deepEqual(mockState.logs, [
    {
      level: 'log',
      message: 'npm identity: alice; my-pkg maintainers: alice.',
    },
  ])
})

test('ensureNpmIdentity refuses without prompting when unreachable or non-TTY', async t => {
  resetMocks()
  const originalIsTTY = process.stdin.isTTY
  t.after(() => {
    Object.defineProperty(process.stdin, 'isTTY', {
      configurable: true,
      value: originalIsTTY,
    })
  })
  Object.defineProperty(process.stdin, 'isTTY', {
    configurable: true,
    value: true,
  })

  mockState.runCaptureImpl = async () => ({ code: 0, stdout: 'alice\n' })
  mockState.httpJsonImpl = async () => {
    throw new Error('network down')
  }
  assert.equal(await ensureNpmIdentity('my-pkg'), false)
  assert.equal(mockState.confirmCalls.length, 0)
  assert.equal(mockState.logs.filter(entry => entry.level === 'fail').length, 3)

  resetMocks()
  Object.defineProperty(process.stdin, 'isTTY', {
    configurable: true,
    value: false,
  })
  mockState.runCaptureImpl = async () => ({ code: 0, stdout: 'bob\n' })
  mockState.httpJsonImpl = async () => ({ maintainers: [{ name: 'alice' }] })
  assert.equal(await ensureNpmIdentity('my-pkg'), false)
  assert.equal(mockState.confirmCalls.length, 0)
  assert.equal(mockState.logs.filter(entry => entry.level === 'fail').length, 3)
})

test('ensureNpmIdentity TTY rotation covers decline, logout failure, login failure, stale rotation, different non-maintainer, and success', async t => {
  const originalIsTTY = process.stdin.isTTY
  t.after(() => {
    Object.defineProperty(process.stdin, 'isTTY', {
      configurable: true,
      value: originalIsTTY,
    })
  })
  Object.defineProperty(process.stdin, 'isTTY', {
    configurable: true,
    value: true,
  })

  // 1. User declines rotation.
  resetMocks()
  mockState.runCaptureImpl = async () => ({ code: 0, stdout: 'bob\n' })
  mockState.httpJsonImpl = async () => ({ maintainers: [{ name: 'alice' }] })
  mockState.confirmImpl = async () => false
  assert.equal(await ensureNpmIdentity('my-pkg'), false)
  assert.equal(mockState.confirmCalls.length, 1)
  assert.equal(mockState.runInheritCalls.length, 0)

  // 2. Logout exits non-zero.
  resetMocks()
  mockState.runCaptureImpl = async () => ({ code: 0, stdout: 'bob\n' })
  mockState.httpJsonImpl = async () => ({ maintainers: [{ name: 'alice' }] })
  mockState.confirmImpl = async () => true
  mockState.runInheritImpl = async () => 2
  assert.equal(await ensureNpmIdentity('my-pkg'), false)
  assert.deepEqual(mockState.runInheritCalls[0], {
    cmd: 'pnpm',
    args: ['logout'],
    cwd: '/tmp/vowen-scratch-cwd',
    env: { PATH: '/usr/bin' },
  })
  assert.ok(
    mockState.logs.some(
      entry =>
        entry.level === 'fail' &&
        entry.message === 'Registry CLI logout exited 2.',
    ),
  )

  // 3. Logout succeeds, login fails.
  resetMocks()
  mockState.runCaptureImpl = async () => ({ code: 0, stdout: 'bob\n' })
  mockState.httpJsonImpl = async () => ({ maintainers: [{ name: 'alice' }] })
  mockState.confirmImpl = async () => true
  mockState.runInheritImpl = async () => 0
  mockState.ensureNpmLoginImpl = async () => false
  assert.equal(await ensureNpmIdentity('my-pkg'), false)
  assert.equal(mockState.ensureNpmLoginCalls.length, 1)

  // 4. Rotation stays stuck on same user.
  resetMocks()
  mockState.runCaptureImpl = async () => ({ code: 0, stdout: 'bob\n' })
  mockState.httpJsonImpl = async () => ({ maintainers: [{ name: 'alice' }] })
  mockState.confirmImpl = async () => true
  mockState.runInheritImpl = async () => 0
  mockState.ensureNpmLoginImpl = async () => true
  assert.equal(await ensureNpmIdentity('my-pkg'), false)
  assert.ok(
    mockState.logs.some(
      entry =>
        entry.level === 'fail' &&
        entry.message.includes('The identity did not rotate:') &&
        entry.message.includes('still reports bob'),
    ),
  )

  // 5. Rotation stays undefined (covers `previousUser ?? 'the prior login'`).
  resetMocks()
  mockState.runCaptureImpl = async () => ({ code: 1, stdout: '' })
  mockState.httpJsonImpl = async () => ({ maintainers: [{ name: 'alice' }] })
  mockState.confirmImpl = async () => true
  mockState.runInheritImpl = async () => 0
  mockState.ensureNpmLoginImpl = async () => true
  assert.equal(await ensureNpmIdentity('my-pkg'), false)
  assert.ok(
    mockState.logs.some(
      entry =>
        entry.level === 'fail' &&
        entry.message.includes('still reports the prior login'),
    ),
  )

  // 6. Rotation switches to a different non-maintainer.
  resetMocks()
  let step = 0
  mockState.runCaptureImpl = async () => {
    step += 1
    return { code: 0, stdout: step === 1 ? 'bob\n' : 'charlie\n' }
  }
  mockState.httpJsonImpl = async () => ({ maintainers: [{ name: 'alice' }] })
  mockState.confirmImpl = async () => true
  mockState.runInheritImpl = async () => 0
  mockState.ensureNpmLoginImpl = async () => true
  assert.equal(await ensureNpmIdentity('my-pkg'), false)
  assert.equal(
    mockState.logs.some(entry =>
      entry.message.includes('The identity did not rotate'),
    ),
    false,
  )

  // 7. Rotation succeeds to maintainer.
  resetMocks()
  step = 0
  mockState.runCaptureImpl = async () => {
    step += 1
    return { code: 0, stdout: step === 1 ? 'bob\n' : 'alice\n' }
  }
  mockState.httpJsonImpl = async () => ({ maintainers: [{ name: 'alice' }] })
  mockState.confirmImpl = async () => true
  mockState.runInheritImpl = async () => 0
  mockState.ensureNpmLoginImpl = async () => true
  assert.equal(await ensureNpmIdentity('my-pkg'), true)
  assert.deepEqual(mockState.logs.at(-1), {
    level: 'success',
    message: 'npm identity ok: alice maintains my-pkg.',
  })
})

test('runCli validates package argument and propagates ensureNpmIdentity exit code', async t => {
  const originalArgv = [...process.argv]
  const originalExitCode = process.exitCode
  t.after(() => {
    process.argv = originalArgv
    process.exitCode = originalExitCode
  })

  resetMocks()
  process.argv = ['node', 'auth-identity.mts']
  process.exitCode = undefined
  await runCli()
  assert.equal(process.exitCode, 1)
  assert.deepEqual(mockState.logs, [
    {
      level: 'fail',
      message:
        'Usage: node .vowen/scripts/registry/npm/auth-identity.mts <package>',
    },
  ])

  resetMocks()
  process.argv = ['node', 'auth-identity.mts', 'my-pkg']
  process.exitCode = undefined
  mockState.runCaptureImpl = async () => ({ code: 0, stdout: 'alice\n' })
  mockState.httpJsonImpl = async () => ({ maintainers: [{ name: 'alice' }] })
  await runCli()
  assert.equal(process.exitCode, undefined)

  resetMocks()
  process.argv = ['node', 'auth-identity.mts', 'my-pkg']
  process.exitCode = undefined
  mockState.runCaptureImpl = async () => ({ code: 0, stdout: 'bob\n' })
  mockState.httpJsonImpl = async () => ({ maintainers: [{ name: 'alice' }] })
  await runCli()
  assert.equal(process.exitCode, 1)
})

test('CLI entrypoint responds to --describe and executes via --import registerHooks', async t => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-auth-id-cli-'))
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }))

  const preloadPath = path.join(tmpDir, 'preload.mts')
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cli-http') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export class HttpResponseError extends Error {
            constructor(response) { super('HTTP ' + response.status); this.response = response }
          }
          export async function httpJson() {
            return { maintainers: [{ name: 'alice' }] }
          }
        \`,
      }
    }
    if (url === 'mock:cli-stage-cmd') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export function resolveNpmStageCommand() {
            return { argsPrefix: [], command: 'pnpm', env: {} }
          }
        \`,
      }
    }
    if (url === 'mock:cli-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export const logger = {
            log(m) { console.log(m) },
            fail(m) { console.error(m) },
            success(m) { console.log(m) },
          }
          export async function runCapture() {
            return { code: 0, stdout: 'alice' }
          }
          export async function runInherit() { return 0 }
        \`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/registry/npm/auth-identity.mts')) {
      if (specifier === '../../http-request.mts') return { shortCircuit: true, url: 'mock:cli-http' }
      if (specifier === './stage-command.mts') return { shortCircuit: true, url: 'mock:cli-stage-cmd' }
      if (specifier === '../shared.mts') return { shortCircuit: true, url: 'mock:cli-shared' }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const scriptPath = path.resolve(
    '.vowen/scripts/registry/npm/auth-identity.mts',
  )
  const describeResult = await execFileAsync(process.execPath, [
    '--import',
    pathToFileURL(preloadPath).href,
    scriptPath,
    '--describe',
  ])
  assert.match(describeResult.stdout, /verifies the local npm login/u)

  const okResult = await execFileAsync(process.execPath, [
    '--import',
    pathToFileURL(preloadPath).href,
    scriptPath,
    'my-pkg',
  ])
  assert.match(
    okResult.stdout,
    /npm identity: alice; my-pkg maintainers: alice\./u,
  )
})
