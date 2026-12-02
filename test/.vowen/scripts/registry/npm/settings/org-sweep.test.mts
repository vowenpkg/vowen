import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as OrgSweepModule from '../../../../../../.vowen/scripts/registry/npm/settings/org-sweep.mts'

interface LogEntry {
  level: 'fail' | 'info' | 'success' | 'warn'
  message: string
}

interface MockState {
  logs: LogEntry[]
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
  sendOrgInviteCalls: Array<{ entity: string; org: string }>
  sendOrgInviteImpl?:
    | ((
        org: string,
        entity: string,
      ) => Promise<'already-invited' | 'already-member' | 'invited'>)
    | undefined
  sleepCalls: number[]
}

const MOCK_KEY = Symbol.for('vowen.registry.org-sweep.test.mocks')
const mockState: MockState = {
  logs: [],
  runCaptureCalls: [],
  runWebAuthCalls: [],
  sendOrgInviteCalls: [],
  sleepCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const ORG_SWEEP_PATH = path.resolve(
  process.cwd(),
  '.vowen/scripts/registry/npm/settings/org-sweep.mts',
)
const ORG_SWEEP_URL = pathToFileURL(ORG_SWEEP_PATH).href

const MOCK_SHARED_URL = 'mock:org-sweep-shared?test=1'
const MOCK_WEB_AUTH_URL = 'mock:org-sweep-web-auth?test=1'
const MOCK_ORG_WEB_URL = 'mock:org-sweep-org-web?test=1'
const MOCK_TIMERS_URL = 'mock:org-sweep-timers?test=1'

const MOCK_SHARED_SOURCE = `
const state = globalThis[Symbol.for('vowen.registry.org-sweep.test.mocks')]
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
const state = globalThis[Symbol.for('vowen.registry.org-sweep.test.mocks')]
export async function runWebAuthTool(args, cwd) {
  state.runWebAuthCalls.push({ args: [...args], cwd })
  if (state.runWebAuthImpl) {
    return await state.runWebAuthImpl(args, cwd)
  }
  return { code: 0, stdout: '' }
}
`

const MOCK_ORG_WEB_SOURCE = `
const state = globalThis[Symbol.for('vowen.registry.org-sweep.test.mocks')]
export async function sendOrgInvite(org, entity) {
  state.sendOrgInviteCalls.push({ org, entity })
  if (state.sendOrgInviteImpl) {
    return await state.sendOrgInviteImpl(org, entity)
  }
  return 'invited'
}
`

const MOCK_TIMERS_SOURCE = `
const state = globalThis[Symbol.for('vowen.registry.org-sweep.test.mocks')]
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
    if (url === MOCK_ORG_WEB_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: MOCK_ORG_WEB_SOURCE,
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
    if (context.parentURL === ORG_SWEEP_URL) {
      if (specifier === '../../shared.mts') {
        return { shortCircuit: true, url: MOCK_SHARED_URL }
      }
      if (specifier === '../web-auth-batch.mts') {
        return { shortCircuit: true, url: MOCK_WEB_AUTH_URL }
      }
      if (specifier === './org-web.mts') {
        return { shortCircuit: true, url: MOCK_ORG_WEB_URL }
      }
      if (specifier === '../../../promises/timers.mts') {
        return { shortCircuit: true, url: MOCK_TIMERS_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const orgSweep = (await import(ORG_SWEEP_URL)) as typeof OrgSweepModule

function setupTestState(
  t: test.TestContext,
  argv: string[] = ['node', 'org-sweep.mts'],
): void {
  const prevArgv = process.argv
  const prevExitCode = process.exitCode
  process.argv = argv
  process.exitCode = undefined
  mockState.logs = []
  mockState.runCaptureCalls = []
  mockState.runCaptureImpl = undefined
  mockState.runWebAuthCalls = []
  mockState.runWebAuthImpl = undefined
  mockState.sendOrgInviteCalls = []
  mockState.sendOrgInviteImpl = undefined
  mockState.sleepCalls = []
  t.after(() => {
    process.argv = prevArgv
    process.exitCode = prevExitCode
    mockState.logs = []
    mockState.runCaptureCalls = []
    mockState.runCaptureImpl = undefined
    mockState.runWebAuthCalls = []
    mockState.runWebAuthImpl = undefined
    mockState.sendOrgInviteCalls = []
    mockState.sendOrgInviteImpl = undefined
    mockState.sleepCalls = []
  })
}

test('ORG_ROLE_LAW encodes required roles for feross and socket-bot', () => {
  assert.equal(orgSweep.ORG_ROLE_LAW.get('feross'), 'owner')
  assert.equal(orgSweep.ORG_ROLE_LAW.get('socket-bot'), 'developer')
  assert.equal(orgSweep.ORG_ROLE_LAW.size, 2)
})

test('listOrgRoles parses JSON with leading noise, handles empty output, and fails closed on non-zero exit', async t => {
  setupTestState(t)

  mockState.runCaptureImpl = async () => ({
    code: 0,
    stdout: 'npm notice\n{"feross":"owner","socket-bot":"developer"}\n',
  })
  const roles = await orgSweep.listOrgRoles('my-org')
  assert.equal(roles.get('feross'), 'owner')
  assert.equal(roles.get('socket-bot'), 'developer')
  assert.deepEqual(mockState.runCaptureCalls[0]?.args, [
    'org',
    'ls',
    'my-org',
    '--json',
  ])

  mockState.runCaptureImpl = async () => ({
    code: 0,
    stdout: 'no json object here',
  })
  const empty = await orgSweep.listOrgRoles('my-org')
  assert.equal(empty.size, 0)

  mockState.runCaptureImpl = async () => ({
    code: 1,
    stdout: 'unauthorized',
  })
  await assert.rejects(
    () => orgSweep.listOrgRoles('my-org'),
    error =>
      error instanceof orgSweep.OrgReadDiedError &&
      /npm org ls my-org exited 1/.test(error.message),
  )
})

test('main fails when no --org argument is provided', async t => {
  setupTestState(t, ['node', 'org-sweep.mts', '--org'])

  await orgSweep.main()

  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'fail' && l.message.includes('org-sweep: no targets'),
    ),
  )
})

test('main dry-run strips leading @, reports covered and would-set changes without mutating', async t => {
  setupTestState(t, ['node', 'org-sweep.mts', '--org', '@acme'])

  mockState.runCaptureImpl = async () => ({
    code: 0,
    stdout: JSON.stringify({ feross: 'owner', 'socket-bot': 'admin' }),
  })

  await orgSweep.main()

  assert.equal(process.exitCode, undefined)
  assert.equal(mockState.runWebAuthCalls.length, 0)
  assert.equal(mockState.sendOrgInviteCalls.length, 0)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'success' &&
        l.message.includes('acme:feross: already owner'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'info' &&
        l.message.includes(
          '→ acme:socket-bot: would set developer (now admin)',
        ),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'info' &&
        l.message.includes('org-sweep: would set 1, already-covered 1'),
    ),
  )
})

test('main dry-run marks missing users as not a member', async t => {
  setupTestState(t, ['node', 'org-sweep.mts', '--org', 'empty-org'])

  mockState.runCaptureImpl = async () => ({
    code: 0,
    stdout: '{}',
  })

  await orgSweep.main()

  assert.equal(process.exitCode, undefined)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'info' &&
        l.message.includes(
          '→ empty-org:feross: would set owner (not a member)',
        ),
    ),
  )
})

test('main --drive invites missing members, sets roles, and verifies readback', async t => {
  setupTestState(t, ['node', 'org-sweep.mts', '--org', 'drive-org', '--drive'])

  let readCount = 0
  mockState.runCaptureImpl = async () => {
    readCount += 1
    if (readCount === 1) {
      return {
        code: 0,
        stdout: JSON.stringify({ 'socket-bot': 'admin' }),
      }
    }
    return {
      code: 0,
      stdout: JSON.stringify({ 'socket-bot': 'developer' }),
    }
  }
  mockState.sendOrgInviteImpl = async () => 'invited'
  mockState.runWebAuthImpl = async () => ({ code: 0, stdout: 'ok' })

  await orgSweep.main()

  assert.equal(process.exitCode, undefined)
  assert.deepEqual(mockState.sendOrgInviteCalls, [
    { entity: 'feross', org: 'drive-org' },
  ])
  assert.deepEqual(mockState.runWebAuthCalls[0]?.args, [
    'org',
    'set',
    'drive-org',
    'socket-bot',
    'developer',
  ])
  assert.deepEqual(mockState.sleepCalls, [2000, 2000])
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'success' &&
        l.message.includes('drive-org:socket-bot: set developer'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'info' &&
        l.message.includes(
          'org-sweep: set 2, already-covered 0, human-only 0, failed 0',
        ),
    ),
  )
})

test('main --drive records humanMoves on invite failure and last-owner refusal, and fails on unverified/errored writes or dead reads', async t => {
  setupTestState(t, [
    'node',
    'org-sweep.mts',
    '--org',
    'dead-org',
    '--org',
    'human-org',
    '--org',
    'fail-org',
    '--drive',
  ])

  mockState.runCaptureImpl = async (_cmd, args) => {
    const org = args[2]
    if (org === 'dead-org') {
      return { code: 1, stdout: 'auth failed' }
    }
    if (org === 'human-org') {
      return {
        code: 0,
        stdout: JSON.stringify({ 'socket-bot': 'owner' }),
      }
    }
    // fail-org: both present with wrong roles, first role set exits non-zero, second exits 0 without landing
    return {
      code: 0,
      stdout: JSON.stringify({ feross: 'developer', 'socket-bot': 'admin' }),
    }
  }

  mockState.sendOrgInviteImpl = async () => {
    throw new Error('browser challenge aborted')
  }

  mockState.runWebAuthImpl = async args => {
    const org = args[2]
    const user = args[3]
    if (org === 'human-org') {
      return { code: 1, stdout: 'ERR cannot demote last owner' }
    }
    if (user === 'feross') {
      return { code: 1, stdout: 'unexpected 500 error' }
    }
    return { code: 0, stdout: 'accepted' }
  }

  await orgSweep.main()

  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'warn' &&
        l.message.includes('human move: human-org:feross'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'warn' &&
        l.message.includes('human move: human-org:socket-bot'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'fail' &&
        l.message.includes('fail-org:feross: unexpected 500 error'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'fail' &&
        l.message.includes(
          'fail-org:socket-bot: org set exited 0 but the listing does not show the role',
        ),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'fail' &&
        l.message.includes('dead-org: npm org ls dead-org exited 1'),
    ),
  )
})

test('CLI entrypoint executes runMain when invoked directly', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-org-sweep-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
const targetUrl = ${JSON.stringify(ORG_SWEEP_URL)}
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
          export async function runCapture() { return { code: 0, stdout: '{}' } }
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
    ['--import', preloadPath, ORG_SWEEP_PATH, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeRes.status, 0)
  assert.match(describeRes.stdout, /reconciles npm org membership/)

  const runRes = spawnSync(
    process.execPath,
    ['--import', preloadPath, ORG_SWEEP_PATH, '--org', 'cli-org'],
    { encoding: 'utf8' },
  )
  assert.equal(runRes.status, 0)
})
