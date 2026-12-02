import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as OwnerSweepModule from '../../../../../../.vowen/scripts/registry/npm/settings/owner-sweep.mts'

interface LogEntry {
  level: 'fail' | 'info' | 'success' | 'warn'
  message: string
}

interface MockState {
  allowReauthOnceCalls: number
  logs: LogEntry[]
  outputNeedsReauthImpl?: ((output: string) => boolean) | undefined
  runCaptureCalls: Array<{ args: string[]; cmd: string; cwd: string }>
  runCaptureImpl?:
    | ((
        cmd: string,
        args: string[],
        cwd: string,
      ) => Promise<{ code: number; stdout: string }>)
    | undefined
  runWebAuthCalls: Array<{ args: string[]; cwd: string }>
  runWebAuthImpl?:
    | ((
        args: string[],
        cwd: string,
      ) => Promise<{ code: number; stdout: string }>)
    | undefined
  sleepCalls: number[]
}

const MOCK_KEY = Symbol.for('vowen.registry.owner-sweep.test.mocks')
const mockState: MockState = {
  allowReauthOnceCalls: 0,
  logs: [],
  runCaptureCalls: [],
  runWebAuthCalls: [],
  sleepCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const OWNER_SWEEP_PATH = path.resolve(
  process.cwd(),
  '.vowen/scripts/registry/npm/settings/owner-sweep.mts',
)
const OWNER_SWEEP_URL = pathToFileURL(OWNER_SWEEP_PATH).href

const MOCK_SHARED_URL = 'mock:owner-sweep-shared?test=1'
const MOCK_WEB_AUTH_URL = 'mock:owner-sweep-web-auth?test=1'
const MOCK_TIMERS_URL = 'mock:owner-sweep-timers?test=1'

const MOCK_SHARED_SOURCE = `
const state = globalThis[Symbol.for('vowen.registry.owner-sweep.test.mocks')]
export const logger = {
  fail(message) { state.logs.push({ level: 'fail', message: String(message) }) },
  info(message) { state.logs.push({ level: 'info', message: String(message) }) },
  success(message) { state.logs.push({ level: 'success', message: String(message) }) },
  warn(message) { state.logs.push({ level: 'warn', message: String(message) }) },
}
export async function runCapture(cmd, args, cwd) {
  state.runCaptureCalls.push({ cmd, args: [...args], cwd })
  if (state.runCaptureImpl) {
    return await state.runCaptureImpl(cmd, args, cwd)
  }
  return { code: 0, stdout: '{}' }
}
`

const MOCK_WEB_AUTH_SOURCE = `
const state = globalThis[Symbol.for('vowen.registry.owner-sweep.test.mocks')]
export function allowReauthOnce() {
  state.allowReauthOnceCalls += 1
}
export function outputNeedsReauth(output) {
  if (state.outputNeedsReauthImpl) {
    return state.outputNeedsReauthImpl(output)
  }
  return /\\bEOTP\\b|Authenticate your account at:/i.test(output)
}
export async function runWebAuthTool(args, cwd) {
  state.runWebAuthCalls.push({ args: [...args], cwd })
  if (state.runWebAuthImpl) {
    return await state.runWebAuthImpl(args, cwd)
  }
  return { code: 0, stdout: '' }
}
`

const MOCK_TIMERS_SOURCE = `
const state = globalThis[Symbol.for('vowen.registry.owner-sweep.test.mocks')]
export async function sleep(ms) {
  state.sleepCalls.push(ms)
}
`

registerHooks({
  load(url, context, nextLoad) {
    if (url === MOCK_SHARED_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: MOCK_SHARED_SOURCE,
      }
    }
    if (url === MOCK_WEB_AUTH_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: MOCK_WEB_AUTH_SOURCE,
      }
    }
    if (url === MOCK_TIMERS_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: MOCK_TIMERS_SOURCE,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === OWNER_SWEEP_URL) {
      if (specifier === '../../shared.mts') {
        return { shortCircuit: true, url: MOCK_SHARED_URL }
      }
      if (specifier === '../web-auth-batch.mts') {
        return { shortCircuit: true, url: MOCK_WEB_AUTH_URL }
      }
      if (specifier === '../../../promises/timers.mts') {
        return { shortCircuit: true, url: MOCK_TIMERS_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const ownerSweep = (await import(OWNER_SWEEP_URL)) as typeof OwnerSweepModule

function setupTestState(
  t: test.TestContext,
  argv: string[] = ['node', 'owner-sweep.mts'],
): void {
  const prevArgv = process.argv
  const prevExitCode = process.exitCode
  process.argv = argv
  process.exitCode = undefined
  mockState.allowReauthOnceCalls = 0
  mockState.logs = []
  mockState.outputNeedsReauthImpl = undefined
  mockState.runCaptureCalls = []
  mockState.runCaptureImpl = undefined
  mockState.runWebAuthCalls = []
  mockState.runWebAuthImpl = undefined
  mockState.sleepCalls = []
  t.after(() => {
    process.argv = prevArgv
    process.exitCode = prevExitCode
    mockState.allowReauthOnceCalls = 0
    mockState.logs = []
    mockState.outputNeedsReauthImpl = undefined
    mockState.runCaptureCalls = []
    mockState.runCaptureImpl = undefined
    mockState.runWebAuthCalls = []
    mockState.runWebAuthImpl = undefined
    mockState.sleepCalls = []
  })
}

test('listOrgPackages parses sorted keys after noise, handles missing JSON, and fails closed on non-zero exit', async t => {
  setupTestState(t)

  mockState.runCaptureImpl = async () => ({
    code: 0,
    stdout: 'npm notice\n{"zeta":"read-write","alpha":"read-only"}\n',
  })
  const pkgs = await ownerSweep.listOrgPackages('acme')
  assert.deepEqual(pkgs, ['alpha', 'zeta'])
  assert.deepEqual(mockState.runCaptureCalls[0]?.args, [
    'access',
    'list',
    'packages',
    'acme',
    '--json',
  ])

  mockState.runCaptureImpl = async () => ({
    code: 0,
    stdout: 'nothing to see here',
  })
  assert.deepEqual(await ownerSweep.listOrgPackages('acme'), [])

  mockState.runCaptureImpl = async () => ({
    code: 1,
    stdout: 'unauthorized',
  })
  await assert.rejects(
    () => ownerSweep.listOrgPackages('acme'),
    error =>
      error instanceof ownerSweep.OwnerReadDiedError &&
      /npm access list packages acme exited 1/.test(error.message),
  )
})

test('listOwners parses usernames from owner lines and fails closed on non-zero exit', async t => {
  setupTestState(t)

  mockState.runCaptureImpl = async () => ({
    code: 0,
    stdout: '  alice <alice@example.com>\r\n\r\nsocket-bot <bot@example.com>\n',
  })
  const owners = await ownerSweep.listOwners('pkg-a')
  assert.deepEqual(owners, ['alice', 'socket-bot'])
  assert.deepEqual(mockState.runCaptureCalls[0]?.args, ['owner', 'ls', 'pkg-a'])

  mockState.runCaptureImpl = async () => ({
    code: 2,
    stdout: 'E401',
  })
  await assert.rejects(
    () => ownerSweep.listOwners('pkg-a'),
    error =>
      error instanceof ownerSweep.OwnerReadDiedError &&
      /npm owner ls pkg-a exited 2/.test(error.message),
  )
})

test('listMyPackages resolves whoami last line and fails closed when whoami errors or is empty', async t => {
  setupTestState(t)

  mockState.runCaptureImpl = async (_cmd, args) => {
    if (args[0] === 'whoami') {
      return { code: 0, stdout: 'npm notice\r\n  jdalton  \r\n' }
    }
    return { code: 0, stdout: JSON.stringify({ 'pkg-b': 'read-write' }) }
  }
  const pkgs = await ownerSweep.listMyPackages()
  assert.deepEqual(pkgs, ['pkg-b'])
  assert.deepEqual(mockState.runCaptureCalls[1]?.args, [
    'access',
    'list',
    'packages',
    'jdalton',
    '--json',
  ])

  mockState.runCaptureImpl = async () => ({ code: 1, stdout: '' })
  await assert.rejects(
    () => ownerSweep.listMyPackages(),
    error =>
      error instanceof ownerSweep.OwnerReadDiedError &&
      /npm whoami failed/.test(error.message),
  )

  mockState.runCaptureImpl = async () => ({ code: 0, stdout: '   \r\n  ' })
  await assert.rejects(
    () => ownerSweep.listMyPackages(),
    error =>
      error instanceof ownerSweep.OwnerReadDiedError &&
      /npm whoami failed/.test(error.message),
  )
})

test('main fails when no --scope, --pkg, or --mine targets are given', async t => {
  setupTestState(t)
  for (const argv of [
    ['node', 'owner-sweep.mts'],
    ['node', 'owner-sweep.mts', '--scope'],
    ['node', 'owner-sweep.mts', '--pkg'],
    ['node', 'owner-sweep.mts', '--grantee'],
  ]) {
    process.argv = argv
    process.exitCode = undefined
    mockState.logs = []

    await ownerSweep.main()

    assert.equal(process.exitCode, 1)
    assert.ok(
      mockState.logs.some(
        l =>
          l.level === 'fail' && l.message.includes('owner-sweep: no targets'),
      ),
    )
  }
})

test('main dry-run combines --pkg, --mine, and --scope, skips covered packages, and reports would-grant', async t => {
  setupTestState(t, [
    'node',
    'owner-sweep.mts',
    '--pkg',
    'bare-pkg',
    '--mine',
    '--scope',
    '@acme',
    '--grantee',
    'custom-bot',
  ])

  mockState.runCaptureImpl = async (_cmd, args) => {
    if (args[0] === 'whoami') {
      return { code: 0, stdout: 'jdalton\n' }
    }
    if (args[0] === 'access' && args[3] === 'jdalton') {
      return { code: 0, stdout: JSON.stringify({ 'mine-pkg': 'read-write' }) }
    }
    if (args[0] === 'access' && args[3] === 'acme') {
      return { code: 0, stdout: JSON.stringify({ 'org-pkg': 'read-write' }) }
    }
    if (args[0] === 'owner' && args[2] === 'bare-pkg') {
      return { code: 0, stdout: 'custom-bot <bot@example.com>\n' }
    }
    return { code: 0, stdout: 'jdalton <j@example.com>\n' }
  }

  await ownerSweep.main()

  assert.equal(process.exitCode, undefined)
  assert.equal(mockState.runWebAuthCalls.length, 0)
  assert.equal(mockState.sleepCalls.length, 0)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'success' &&
        l.message.includes('bare-pkg: custom-bot already a maintainer'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'info' &&
        l.message.includes('→ mine-pkg: would add custom-bot (dry-run)'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'info' &&
        l.message.includes(
          'owner-sweep: would grant 2, invited 0, already-covered 1, failed 0 of 3',
        ),
    ),
  )
})

test('main --drive handles grants, reauth retry, pending invites, new invites, unverified exits, and failures', async t => {
  setupTestState(t, [
    'node',
    'owner-sweep.mts',
    '--pkg',
    'reauth-grant-pkg',
    '--pkg',
    'pending-invite-pkg',
    '--pkg',
    'new-invite-pkg',
    '--pkg',
    'unverified-pkg',
    '--pkg',
    'error-pkg',
    '--pkg',
    'throw-pkg',
    '--drive',
  ])

  const ownerReads = new Map<string, number>()
  mockState.runCaptureImpl = async (_cmd, args) => {
    const pkg = args[2]!
    const count = (ownerReads.get(pkg) ?? 0) + 1
    ownerReads.set(pkg, count)
    if (pkg === 'reauth-grant-pkg' && count >= 2) {
      return {
        code: 0,
        stdout: 'jdalton <j@example.com>\nsocket-bot <b@e.com>\n',
      }
    }
    return { code: 0, stdout: 'jdalton <j@example.com>\n' }
  }

  let reauthAttempts = 0
  mockState.runWebAuthImpl = async args => {
    const pkg = args[3]!
    if (pkg === 'reauth-grant-pkg') {
      reauthAttempts += 1
      if (reauthAttempts === 1) {
        return { code: 1, stdout: 'npm error code EOTP' }
      }
      return { code: 0, stdout: 'added socket-bot' }
    }
    if (pkg === 'pending-invite-pkg') {
      return { code: 1, stdout: 'E409 user already has a pending invite' }
    }
    if (pkg === 'new-invite-pkg') {
      return {
        code: 0,
        stdout: 'socket-bot invited to package new-invite-pkg successfully',
      }
    }
    if (pkg === 'unverified-pkg') {
      return { code: 0, stdout: 'ok' }
    }
    if (pkg === 'throw-pkg') {
      throw new Error('wrapper crashed')
    }
    return { code: 1, stdout: 'E403 forbidden' }
  }

  await ownerSweep.main()

  assert.equal(process.exitCode, 1)
  assert.equal(mockState.allowReauthOnceCalls, 1)
  assert.deepEqual(mockState.sleepCalls, [2000, 2000, 2000, 2000, 2000])
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'warn' &&
        l.message.includes('reauth-grant-pkg: the 2FA window lapsed'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'success' &&
        l.message.includes('reauth-grant-pkg: added socket-bot'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'success' &&
        l.message.includes('pending-invite-pkg: socket-bot already invited'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'success' &&
        l.message.includes('new-invite-pkg: socket-bot invited'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'fail' &&
        l.message.includes(
          'unverified-pkg: add reported success but did not land',
        ),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'fail' &&
        l.message.includes('error-pkg: owner add exited 1'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'fail' && l.message.includes('throw-pkg: wrapper crashed'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'info' &&
        l.message.includes(
          'owner-sweep: granted 1, invited 2, already-covered 0, failed 3 of 6',
        ),
    ),
  )
})

test('main rethrows OwnerReadDiedError instead of swallowing it as a per-package failure', async t => {
  setupTestState(t, ['node', 'owner-sweep.mts', '--pkg', 'dead-pkg'])

  mockState.runCaptureImpl = async () => ({
    code: 1,
    stdout: 'unauthenticated',
  })

  await assert.rejects(
    () => ownerSweep.main(),
    error => error instanceof ownerSweep.OwnerReadDiedError,
  )
})

test('CLI entrypoint executes runMain when invoked directly', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-owner-sweep-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const targetUrl = ${JSON.stringify(OWNER_SWEEP_URL)}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetUrl && specifier === '../../shared.mts') {
      return { shortCircuit: true, url: 'mock:cli-shared' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:cli-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export const logger = { fail() {}, info() {}, success() {}, warn() {} }
          export async function runCapture() { return { code: 0, stdout: 'alice <a@b.c>' } }
        \`,
      }
    }
    return nextLoad(url, context)
  },
})
`,
    'utf8',
  )

  const describeRes = spawnSync(
    process.execPath,
    ['--import', preloadPath, OWNER_SWEEP_PATH, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeRes.status, 0)
  assert.match(describeRes.stdout, /grants an npm account maintainer access/)

  const runRes = spawnSync(
    process.execPath,
    ['--import', preloadPath, OWNER_SWEEP_PATH, '--pkg', 'cli-pkg'],
    { encoding: 'utf8' },
  )
  assert.equal(runRes.status, 0)
})
