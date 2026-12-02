import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as OrgWebModule from '../../../../../../.vowen/scripts/registry/npm/settings/org-web.mts'

interface MockTask {
  callCalls: Array<{ args: Record<string, unknown>; tool: string }>
  closeCount: number
  handoffCalls: string[]
  callImpl?:
    | ((
        tool: string,
        args: Record<string, unknown>,
      ) => Promise<Record<string, unknown>>)
    | undefined
  handoffImpl?: ((reason: string) => Promise<unknown>) | undefined
}

interface MockState {
  browseHandoffContinuedImpl?: ((value: unknown) => boolean) | undefined
  cache: Map<string, Buffer>
  openBrowseTaskCalls: Array<Record<string, unknown>>
  putCalls: Array<{ key: string; value: string | Buffer }>
  safeGetCalls: string[]
  safeGetImpl?:
    | ((key: string) => Promise<{ data: Buffer } | undefined>)
    | undefined
  successLogs: string[]
  task: MockTask
  verifyIdentityCalls: Array<{ account: string; task: unknown }>
  whoamiImpl?: (() => Promise<string | undefined>) | undefined
}

const MOCK_KEY = Symbol.for('vowen.registry.org-web.test.mocks')
const mockState: MockState = {
  cache: new Map(),
  openBrowseTaskCalls: [],
  putCalls: [],
  safeGetCalls: [],
  successLogs: [],
  task: {
    callCalls: [],
    closeCount: 0,
    handoffCalls: [],
  },
  verifyIdentityCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const ORG_WEB_PATH = path.resolve(
  process.cwd(),
  '.vowen/scripts/registry/npm/settings/org-web.mts',
)
const ORG_WEB_URL = pathToFileURL(ORG_WEB_PATH).href

const MOCK_BROWSE_TASK_URL = 'mock:org-web-browse-task?test=1'
const MOCK_AUTH_IDENTITY_URL = 'mock:org-web-auth-identity?test=1'
const MOCK_BROWSE_IDENTITY_URL = 'mock:org-web-browse-identity?test=1'
const MOCK_SHARED_URL = 'mock:org-web-shared?test=1'
const MOCK_VOWEN_HELPERS_URL = 'mock:org-web-vowen-helpers?test=1'

const MOCK_BROWSE_TASK_SOURCE = `
const state = globalThis[Symbol.for('vowen.registry.org-web.test.mocks')]
export async function openBrowseTask(opts) {
  state.openBrowseTaskCalls.push(opts)
  return {
    tabId: 1,
    async call(tool, args = {}) {
      state.task.callCalls.push({ tool, args })
      if (state.task.callImpl) {
        return await state.task.callImpl(tool, args)
      }
      return { state: 'ok', members: [], pending: [] }
    },
    async handoff(reason) {
      state.task.handoffCalls.push(reason)
      if (state.task.handoffImpl) {
        return await state.task.handoffImpl(reason)
      }
      return { outcome: 'continued' }
    },
    async close() {
      state.task.closeCount += 1
    },
    async navigate() {
      return {}
    },
  }
}
`

const MOCK_AUTH_IDENTITY_SOURCE = `
const state = globalThis[Symbol.for('vowen.registry.org-web.test.mocks')]
export async function npmWhoami() {
  if (state.whoamiImpl) {
    return await state.whoamiImpl()
  }
  return 'socket-bot'
}
`

const MOCK_BROWSE_IDENTITY_SOURCE = `
const state = globalThis[Symbol.for('vowen.registry.org-web.test.mocks')]
export function browseHandoffContinued(value) {
  if (state.browseHandoffContinuedImpl) {
    return state.browseHandoffContinuedImpl(value)
  }
  return typeof value === 'object' && value !== null && value.outcome === 'continued'
}
export async function verifyNpmBrowseIdentity(task, account) {
  state.verifyIdentityCalls.push({ task, account })
}
`

const MOCK_SHARED_SOURCE = `
const state = globalThis[Symbol.for('vowen.registry.org-web.test.mocks')]
export const logger = {
  success(message) {
    state.successLogs.push(String(message))
  },
}
`

const MOCK_VOWEN_HELPERS_SOURCE = `
const state = globalThis[Symbol.for('vowen.registry.org-web.test.mocks')]
export async function put(key, value) {
  state.putCalls.push({ key, value })
  state.cache.set(key, Buffer.isBuffer(value) ? value : Buffer.from(value, 'utf8'))
}
export async function safeGet(key) {
  state.safeGetCalls.push(key)
  if (state.safeGetImpl) {
    return await state.safeGetImpl(key)
  }
  const data = state.cache.get(key)
  return data ? { data } : undefined
}
`

registerHooks({
  load(url, context, nextLoad) {
    if (url === MOCK_BROWSE_TASK_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: MOCK_BROWSE_TASK_SOURCE,
      }
    }
    if (url === MOCK_AUTH_IDENTITY_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: MOCK_AUTH_IDENTITY_SOURCE,
      }
    }
    if (url === MOCK_BROWSE_IDENTITY_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: MOCK_BROWSE_IDENTITY_SOURCE,
      }
    }
    if (url === MOCK_SHARED_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: MOCK_SHARED_SOURCE,
      }
    }
    if (url === MOCK_VOWEN_HELPERS_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: MOCK_VOWEN_HELPERS_SOURCE,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === ORG_WEB_URL) {
      if (specifier === '../../../browser/browse/task.mts') {
        return { shortCircuit: true, url: MOCK_BROWSE_TASK_URL }
      }
      if (specifier === '../auth-identity.mts') {
        return { shortCircuit: true, url: MOCK_AUTH_IDENTITY_URL }
      }
      if (specifier === '../npm-browse-identity.mts') {
        return { shortCircuit: true, url: MOCK_BROWSE_IDENTITY_URL }
      }
      if (specifier === '../../shared.mts') {
        return { shortCircuit: true, url: MOCK_SHARED_URL }
      }
      if (specifier === '../vowen-helpers.mts') {
        return { shortCircuit: true, url: MOCK_VOWEN_HELPERS_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const orgWeb = (await import(ORG_WEB_URL)) as typeof OrgWebModule

function resetMocks(t: test.TestContext): void {
  mockState.browseHandoffContinuedImpl = undefined
  mockState.cache.clear()
  mockState.openBrowseTaskCalls = []
  mockState.putCalls = []
  mockState.safeGetCalls = []
  mockState.safeGetImpl = undefined
  mockState.successLogs = []
  mockState.task = {
    callCalls: [],
    closeCount: 0,
    handoffCalls: [],
  }
  mockState.verifyIdentityCalls = []
  mockState.whoamiImpl = undefined
  t.after(() => {
    mockState.browseHandoffContinuedImpl = undefined
    mockState.cache.clear()
    mockState.openBrowseTaskCalls = []
    mockState.putCalls = []
    mockState.safeGetCalls = []
    mockState.safeGetImpl = undefined
    mockState.successLogs = []
    mockState.task = {
      callCalls: [],
      closeCount: 0,
      handoffCalls: [],
    }
    mockState.verifyIdentityCalls = []
    mockState.whoamiImpl = undefined
  })
}

test('parseOrgContext extracts members, pending invitations, handles malformed JSON, and omits redacted fields', () => {
  const malformed = orgWeb.parseOrgContext('acme', '{not-json')
  assert.deepEqual(malformed.members, [])
  assert.deepEqual(malformed.pendingInvitations, [])
  assert.equal(malformed.org, 'acme')

  const parsed = orgWeb.parseOrgContext(
    'acme',
    JSON.stringify({
      context: {
        invitations: [{ name: 'alice' }, {}],
        list: {
          objects: [
            { role: 'owner', user: { name: 'feross' } },
            { user: { name: 'socket-bot' } },
            { role: 'developer', user: {} },
          ],
        },
        nested: [null, 'keep', { password: 'secret-value', safe: 42 }],
        token: 'npm_secret_token_value',
      },
    }),
  )
  assert.deepEqual(parsed.members, [
    { role: 'owner', user: 'feross' },
    { role: '', user: 'socket-bot' },
  ])
  assert.deepEqual(parsed.pendingInvitations, ['alice'])
  const raw = parsed.raw as Record<string, unknown>
  const ctx = raw['context'] as Record<string, unknown>
  assert.equal(Object.hasOwn(ctx, 'token'), false)
  const nested = ctx['nested'] as unknown[]
  assert.equal(nested[0], null)
  assert.equal(nested[1], 'keep')
  assert.equal(Object.hasOwn(nested[2] as object, 'password'), false)
  assert.equal((nested[2] as Record<string, unknown>)['safe'], 42)

  // Non-array invitations fallback & pendingInvitations preference
  const nonArray = orgWeb.parseOrgContext(
    'acme',
    JSON.stringify({
      context: {
        pendingInvitations: 'not-an-array',
      },
    }),
  )
  assert.deepEqual(nonArray.pendingInvitations, [])
})

test('sendOrgInvite validates inputs and checks npm CLI identity', async t => {
  resetMocks(t)

  await assert.rejects(
    () => orgWeb.sendOrgInvite('../bad', 'alice'),
    /Invalid npm organization name/,
  )
  await assert.rejects(
    () => orgWeb.sendOrgInvite('acme', 'bad user!'),
    /Invalid npm invite account or email/,
  )
  await assert.rejects(
    () => orgWeb.sendOrgInvite('acme', 'alice', '../bad'),
    /Invalid npm team name/,
  )

  mockState.whoamiImpl = async () => undefined
  await assert.rejects(
    () => orgWeb.sendOrgInvite('acme', 'alice'),
    /npm CLI identity is unavailable/,
  )
})

test('sendOrgInvite short-circuits for existing members and pending invites', async t => {
  resetMocks(t)

  mockState.task.callImpl = async () => ({
    members: ['feross'],
    pending: [],
    state: 'ok',
  })
  assert.equal(await orgWeb.sendOrgInvite('acme', 'feross'), 'already-member')
  assert.equal(mockState.task.closeCount, 1)

  mockState.task.callImpl = async () => ({
    members: [],
    pending: ['socket-bot'],
    state: 'ok',
  })
  assert.equal(
    await orgWeb.sendOrgInvite('acme', 'socket-bot'),
    'already-invited',
  )
  assert.equal(mockState.task.closeCount, 2)
})

test('sendOrgInvite handles challenge handoff, form submission, and readback verification', async t => {
  resetMocks(t)

  let callIndex = 0
  mockState.task.callImpl = async () => {
    callIndex += 1
    if (callIndex === 1) {
      return { state: 'challenge' }
    }
    if (callIndex === 2) {
      return { members: [], pending: [], state: 'ok' }
    }
    if (callIndex === 3) {
      return { state: 'submitted', status: 200 }
    }
    return { members: [], pending: ['socket-bot'], state: 'ok' }
  }

  const outcome = await orgWeb.sendOrgInvite('acme', 'socket-bot')
  assert.equal(outcome, 'invited')
  assert.equal(mockState.task.handoffCalls.length, 1)
  assert.equal(mockState.verifyIdentityCalls.length, 3)
  assert.equal(mockState.task.closeCount, 1)
  assert.deepEqual(mockState.successLogs, [
    'acme: invited socket-bot — pending their acceptance',
  ])

  // Submit succeeds and user is immediately in members rather than pending
  resetMocks(t)
  let memberCall = 0
  mockState.task.callImpl = async () => {
    memberCall += 1
    if (memberCall === 1) {
      return { members: [], pending: [], state: 'ok' }
    }
    if (memberCall === 2) {
      return { state: 'submitted', status: 200 }
    }
    return { members: ['socket-bot'], pending: [], state: 'ok' }
  }
  assert.equal(
    await orgWeb.sendOrgInvite('acme', 'socket-bot'),
    'already-member',
  )
  assert.equal(mockState.successLogs.length, 0)
  assert.equal(mockState.task.closeCount, 1)
})

test('sendOrgInvite fails closed on aborted handoff, invalid states, submit failures, and unverified invites', async t => {
  resetMocks(t)

  // Aborted challenge handoff
  mockState.task.callImpl = async () => ({ state: 'challenge' })
  mockState.task.handoffImpl = async () => ({ outcome: 'cancelled' })
  await assert.rejects(
    () => orgWeb.sendOrgInvite('acme', 'socket-bot'),
    /verification was not completed/,
  )
  assert.equal(mockState.task.closeCount, 1)

  // Non-ok before state
  resetMocks(t)
  mockState.task.callImpl = async () => ({ state: 'auth' })
  await assert.rejects(
    () => orgWeb.sendOrgInvite('acme', 'socket-bot'),
    /Could not read npm organization state \(auth\)/,
  )
  assert.equal(mockState.task.closeCount, 1)

  // Omitted member state in before read
  resetMocks(t)
  mockState.task.callImpl = async () => ({ state: 'ok' })
  await assert.rejects(
    () => orgWeb.sendOrgInvite('acme', 'socket-bot'),
    /omitted member state/,
  )
  assert.equal(mockState.task.closeCount, 1)

  // Form submit failure
  resetMocks(t)
  let submitFailIdx = 0
  mockState.task.callImpl = async () => {
    submitFailIdx += 1
    return submitFailIdx === 1
      ? { members: [], pending: [], state: 'ok' }
      : { state: 'form-ambiguous' }
  }
  await assert.rejects(
    () => orgWeb.sendOrgInvite('acme', 'socket-bot'),
    /form submit failed \(form-ambiguous\)/,
  )
  assert.equal(mockState.task.closeCount, 1)

  // After read non-ok
  resetMocks(t)
  let afterStateIdx = 0
  mockState.task.callImpl = async () => {
    afterStateIdx += 1
    if (afterStateIdx === 1) {
      return { members: [], pending: [], state: 'ok' }
    }
    if (afterStateIdx === 2) {
      return { state: 'submitted' }
    }
    return { state: 'error' }
  }
  await assert.rejects(
    () => orgWeb.sendOrgInvite('acme', 'socket-bot'),
    /could not be verified \(error\)/,
  )

  // After read omitted verification arrays
  resetMocks(t)
  let afterShapeIdx = 0
  mockState.task.callImpl = async () => {
    afterShapeIdx += 1
    if (afterShapeIdx === 1) {
      return { members: [], pending: [], state: 'ok' }
    }
    if (afterShapeIdx === 2) {
      return { state: 'submitted' }
    }
    return { state: 'ok' }
  }
  await assert.rejects(
    () => orgWeb.sendOrgInvite('acme', 'socket-bot'),
    /omitted verification state/,
  )

  // After read missing entity
  resetMocks(t)
  let afterMissingIdx = 0
  mockState.task.callImpl = async () => {
    afterMissingIdx += 1
    if (afterMissingIdx === 1) {
      return { members: [], pending: [], state: 'ok' }
    }
    if (afterMissingIdx === 2) {
      return { state: 'submitted' }
    }
    return { members: [], pending: [], state: 'ok' }
  }
  await assert.rejects(
    () => orgWeb.sendOrgInvite('acme', 'socket-bot'),
    /invitation is not present after submission/,
  )
})

test('saveOrgSnapshot and loadOrgSnapshot redact, persist, parse, and tolerate missing/corrupt cache entries', async t => {
  resetMocks(t)

  assert.equal(await orgWeb.loadOrgSnapshot('socket-bot'), undefined)

  await orgWeb.saveOrgSnapshot('socket-bot', [
    {
      members: [{ role: 'owner', user: 'feross' }],
      org: 'acme',
      pendingInvitations: ['socket-bot'],
      raw: { token: 'secret', visible: 'ok' },
    },
  ])
  assert.equal(mockState.putCalls.length, 1)
  assert.equal(mockState.putCalls[0]?.key, 'vowen:npm-org-context:socket-bot')

  const loaded = (await orgWeb.loadOrgSnapshot('socket-bot')) as {
    contexts: Array<{ org: string; raw: Record<string, unknown> }>
    savedAt: number
  }
  assert.equal(loaded.contexts[0]?.org, 'acme')
  assert.equal(loaded.contexts[0]?.raw['token'], '[redacted]')
  assert.equal(loaded.contexts[0]?.raw['visible'], 'ok')
  assert.equal(typeof loaded.savedAt, 'number')

  mockState.safeGetImpl = async () => ({
    data: Buffer.from('{bad-json', 'utf8'),
  })
  assert.equal(await orgWeb.loadOrgSnapshot('socket-bot'), undefined)
})
