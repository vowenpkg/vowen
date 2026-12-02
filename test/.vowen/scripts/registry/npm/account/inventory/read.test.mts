import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { BrowseTask } from '../../../../../../../.vowen/scripts/browser/browse/task.mts'
import type { ScriptMeta } from '../../../../../../../.vowen/scripts/process/main/run.mts'
import type {
  InventoryCollectorConfig,
  NpmInventoryResult,
} from '../../../../../../../.vowen/scripts/registry/npm/account/inventory/types.mts'

interface ReadMockState {
  browseTaskCalls: Array<Record<string, unknown>>
  capturedMain?: (() => Promise<void>) | undefined
  capturedMeta?: ScriptMeta | undefined
  collectOverride?:
    | ((
        config: InventoryCollectorConfig,
        realCollect: (
          config: InventoryCollectorConfig,
        ) => Promise<NpmInventoryResult>,
      ) => Promise<NpmInventoryResult>)
    | undefined
  handoffContinued: boolean
  initialPromise?: Promise<void> | undefined
  isMain: boolean
  logs: string[]
  taskFactory: () => BrowseTask
  verifyCalls: Array<{ expectedAccount: string }>
  whoami: () => Promise<string | undefined>
}

const MOCK_KEY = Symbol.for('vowen.test.inventoryReadMocks')
const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../../../..',
)
const READ_MTS_PATH = path.join(
  REPO_ROOT,
  '.vowen/scripts/registry/npm/account/inventory/read.mts',
)
const COLLECT_MTS_URL = pathToFileURL(
  path.join(
    REPO_ROOT,
    '.vowen/scripts/registry/npm/account/inventory/collect.mts',
  ),
).href

function defaultProfileContext(): Record<string, unknown> {
  return {
    auditLogEnabled: true,
    stagedPublishingEnabled: true,
    isAddingNewTotpDeprecated: false,
    tfaEnabled: true,
    tfaDevices: {
      mode: 'auth-and-writes',
      totp: { pending: false },
      webauthn: [{ id: 'key-1' }],
    },
    memberships: {
      total: 0,
      objects: [],
    },
  }
}

function makeFakeTask(
  evalHandler: (arg: Record<string, unknown>) => Record<string, unknown>,
  handoffHandler: (reason: string) => unknown = () => ({
    outcome: 'cancelled',
  }),
): BrowseTask {
  return {
    tabId: 1,
    async call<T = unknown>(_tool: string, args?: Record<string, unknown>) {
      return evalHandler((args?.['arg'] as Record<string, unknown>) ?? {}) as T
    },
    async close() {},
    async handoff(reason: string) {
      return handoffHandler(reason)
    },
    async navigate() {
      return undefined
    },
  }
}

const mockState: ReadMockState = {
  browseTaskCalls: [],
  handoffContinued: false,
  isMain: true,
  logs: [],
  taskFactory: () =>
    makeFakeTask(arg => {
      const url = String(arg['url'] ?? '')
      if (url.endsWith('/profile')) {
        return {
          state: 'ok',
          status: 200,
          context: defaultProfileContext(),
        }
      }
      if (url.endsWith('/staged-packages')) {
        return {
          state: 'ok',
          status: 200,
          context: { stagedVersions: { total: 0, objects: [] } },
        }
      }
      return { state: 'ok', status: 200, context: { auditLogEnabled: true } }
    }),
  verifyCalls: [],
  whoami: async () => 'alice',
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:read-browse-task') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.inventoryReadMocks')]
          export async function withBrowseTask(options, fn) {
            state.browseTaskCalls.push(options)
            return await fn(state.taskFactory())
          }
        `,
      }
    }
    if (url === 'mock:read-auth-identity') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.inventoryReadMocks')]
          export async function npmWhoami() {
            return await state.whoami()
          }
        `,
      }
    }
    if (url === 'mock:read-browse-identity') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.inventoryReadMocks')]
          export function browseHandoffContinued(value) {
            return typeof value === 'object' && value !== null && value.outcome === 'continued'
          }
          export async function verifyNpmBrowseIdentity(_task, expectedAccount) {
            state.verifyCalls.push({ expectedAccount })
          }
        `,
      }
    }
    if (url === 'mock:read-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.inventoryReadMocks')]
          export const logger = {
            log(msg) { state.logs.push(String(msg)) },
          }
        `,
      }
    }
    if (url === 'mock:read-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.inventoryReadMocks')]
          export function isMainModule() {
            return state.isMain
          }
        `,
      }
    }
    if (url === 'mock:read-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.inventoryReadMocks')]
          export function runMain(fn, meta) {
            state.capturedMain = fn
            state.capturedMeta = meta
            state.initialPromise = fn()
          }
        `,
      }
    }
    if (url === 'mock:read-collect') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realCollect from ${JSON.stringify(COLLECT_MTS_URL)}
          const state = globalThis[Symbol.for('vowen.test.inventoryReadMocks')]
          export const inventoryFindings = realCollect.inventoryFindings
          export async function collectNpmInventory(config) {
            if (state.collectOverride) {
              return await state.collectOverride(config, realCollect.collectNpmInventory)
            }
            return await realCollect.collectNpmInventory(config)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/registry/npm/account/inventory/read.mts',
      )
    ) {
      const map: Record<string, string> = {
        '../../../../browser/browse/task.mts': 'mock:read-browse-task',
        '../../auth-identity.mts': 'mock:read-auth-identity',
        '../../npm-browse-identity.mts': 'mock:read-browse-identity',
        '../../../shared.mts': 'mock:read-shared',
        '../../../../process/is-main-module.mts': 'mock:read-is-main',
        '../../../../process/main/run.mts': 'mock:read-run-main',
        './collect.mts': 'mock:read-collect',
      }
      if (map[specifier]) {
        return { shortCircuit: true, url: map[specifier] }
      }
    }
    return nextResolve(specifier, context)
  },
})

const savedArgv = process.argv
process.argv = ['node', READ_MTS_PATH, '--json']
const readModule =
  await import('../../../../../../../.vowen/scripts/registry/npm/account/inventory/read.mts')
await mockState.initialPromise
process.argv = savedArgv

function resetMockState(): void {
  mockState.browseTaskCalls = []
  mockState.collectOverride = undefined
  mockState.logs = []
  mockState.verifyCalls = []
  mockState.whoami = async () => 'alice'
}

test('initial main() invocation emitted JSON inventory and wired SCRIPT_META', () => {
  assert.ok(mockState.capturedMain)
  assert.equal(mockState.capturedMeta?.json, 'native')
  assert.equal(mockState.logs.length, 1)
  const parsed = JSON.parse(mockState.logs[0]!) as {
    account: string
    entries: Array<{ id: string }>
  }
  assert.equal(parsed.account, 'alice')
  assert.deepEqual(
    parsed.entries.map(entry => entry.id),
    ['profile', 'staged-packages', 'billing'],
  )
})

test('readAccountInventory rejects when npmWhoami is unavailable', async () => {
  resetMockState()
  mockState.whoami = async () => undefined
  await assert.rejects(
    () => readModule.readAccountInventory(),
    /npm CLI identity is unavailable; refusing account inventory/,
  )
})

test('readAccountInventory verifies browse identity and collects full inventory', async () => {
  resetMockState()
  mockState.taskFactory = () =>
    makeFakeTask(arg => {
      const url = String(arg['url'] ?? '')
      if (url.endsWith('/profile')) {
        return {
          state: 'ok',
          status: 200,
          context: {
            ...defaultProfileContext(),
            memberships: {
              total: 1,
              objects: [{ org: { name: 'acme' }, role: 'owner' }],
            },
          },
        }
      }
      if (url.endsWith('/staged-packages')) {
        return {
          state: 'ok',
          status: 200,
          context: { stagedVersions: { total: 0, objects: [] } },
        }
      }
      return { state: 'ok', status: 200, context: { auditLogEnabled: true } }
    })

  const inventory = await readModule.readAccountInventory({ quiet: false })
  assert.equal(inventory.account, 'alice')
  assert.equal(
    inventory.profileId,
    crypto.createHash('sha256').update('alice').digest('hex'),
  )
  assert.deepEqual(mockState.browseTaskCalls, [
    {
      allowedOrigins: ['https://www.npmjs.com'],
      group: 'npm-account-inventory',
      targetUrl: 'https://www.npmjs.com/settings/alice/profile',
    },
  ])
  assert.deepEqual(mockState.verifyCalls, [{ expectedAccount: 'alice' }])
  assert.equal(inventory.state, 'partial')
  assert.equal(inventory.entries.length, 4)
  assert.ok(
    mockState.logs.some(line => line.includes('Read profile for alice.')),
  )
  assert.ok(
    mockState.logs.some(line => line.includes('Read org-teams for acme.')),
  )
})

test('collectAccountInventory handles missing identity, challenge handoffs, and response normalization', async () => {
  resetMockState()
  mockState.whoami = async () => undefined
  await assert.rejects(
    () => readModule.collectAccountInventory(makeFakeTask(() => ({}))),
    /npm CLI identity is unavailable/,
  )

  // Challenge with continued handoff succeeds on retry; also exercise boolean complete/recognized
  resetMockState()
  let profileAttempt = 0
  const continuedTask = makeFakeTask(
    arg => {
      const url = String(arg['url'] ?? '')
      if (url.endsWith('/profile')) {
        profileAttempt += 1
        if (profileAttempt === 1) {
          return { state: 'challenge', status: 403 }
        }
        return {
          state: 'ok',
          status: 200,
          complete: true,
          recognized: true,
          context: defaultProfileContext(),
        }
      }
      if (url.endsWith('/staged-packages')) {
        return {
          state: 'ok',
          status: 200,
          context: { stagedVersions: { total: 0, objects: [] } },
        }
      }
      return { state: 'ok', status: 200, context: {} }
    },
    () => ({ outcome: 'continued' }),
  )
  const continuedResult = await readModule.collectAccountInventory(
    continuedTask,
    { quiet: true },
  )
  assert.equal(continuedResult.state, 'partial')
  assert.deepEqual(mockState.verifyCalls, [{ expectedAccount: 'alice' }])
  assert.equal(mockState.logs.length, 0)

  // Rate-limited and auth states in readInventoryPage are preserved
  resetMockState()
  const rateLimitedResult = await readModule.collectAccountInventory(
    makeFakeTask(arg => {
      const url = String(arg['url'] ?? '')
      if (url.endsWith('/profile')) {
        return {
          state: 'ok',
          status: 200,
          context: defaultProfileContext(),
        }
      }
      return { state: 'rate-limited', status: 429 }
    }),
    { quiet: true },
    'alice',
  )
  assert.equal(rateLimitedResult.state, 'rate-limited')

  resetMockState()
  const authResult = await readModule.collectAccountInventory(
    makeFakeTask(arg => {
      const url = String(arg['url'] ?? '')
      if (url.endsWith('/profile')) {
        return {
          state: 'ok',
          status: 200,
          context: defaultProfileContext(),
        }
      }
      return { state: 'auth', status: 401 }
    }),
    { quiet: true },
    'alice',
  )
  assert.equal(authResult.state, 'auth')

  // Challenge with cancelled handoff stays in challenge state without re-verifying
  resetMockState()
  const cancelledTask = makeFakeTask(
    arg => {
      const url = String(arg['url'] ?? '')
      if (url.endsWith('/profile')) {
        return {
          state: 'ok',
          status: 200,
          context: defaultProfileContext(),
        }
      }
      return { state: 'challenge', status: 'bad-status' as unknown as number }
    },
    () => ({ outcome: 'cancelled' }),
  )
  const cancelledResult = await readModule.collectAccountInventory(
    cancelledTask,
    { quiet: true },
    'alice',
  )
  assert.equal(cancelledResult.state, 'challenge')
  assert.equal(mockState.verifyCalls.length, 0)

  // Final identity check returning non-ok (wrong-origin -> 'error') sets state to 'auth'
  resetMockState()
  let identityCalls = 0
  const driftTask = makeFakeTask(arg => {
    const url = String(arg['url'] ?? '')
    if (url.endsWith('/profile')) {
      identityCalls += 1
      if (identityCalls === 1) {
        return {
          state: 'ok',
          status: 200,
          context: defaultProfileContext(),
        }
      }
      return { state: 'wrong-origin' }
    }
    return { state: 'ok', status: 200, context: {} }
  })
  const driftResult = await readModule.collectAccountInventory(
    driftTask,
    { quiet: true },
    'alice',
  )
  assert.equal(driftResult.state, 'auth')

  // Unknown pageId passed to transport returns { state: 'error', status: 0 }
  resetMockState()
  let transportResult: Record<string, unknown> | undefined
  mockState.collectOverride = async config => {
    transportResult = (await config.transport({
      pageId: 'nonexistent-page',
      account: 'alice',
    })) as unknown as Record<string, unknown>
    return {
      account: 'alice',
      collectedAt: '2026-01-01T00:00:00.000Z',
      entries: [],
      findings: [],
      posture: undefined,
      state: 'error',
    }
  }
  const unknownPageResult = await readModule.collectAccountInventory(
    makeFakeTask(() => ({})),
    { quiet: true },
    'alice',
  )
  assert.equal(unknownPageResult.state, 'error')
  assert.deepEqual(transportResult, { state: 'error', status: 0 })
})

test('main() formats JSON and human summaries with snapshots, comparisons, postures, errors, and findings', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-inv-read-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const snapshotA = path.join(dir, 'snap-a.json')
  const snapshotB = path.join(dir, 'snap-b.json')

  const originalArgv = process.argv
  t.after(() => {
    process.argv = originalArgv
  })

  // 1) --json --snapshot <snapshotA>
  resetMockState()
  mockState.taskFactory = () =>
    makeFakeTask(arg => {
      const url = String(arg['url'] ?? '')
      if (url.endsWith('/profile')) {
        return {
          state: 'ok',
          status: 200,
          context: {
            auditLogEnabled: false,
            stagedPublishingEnabled: false,
            isAddingNewTotpDeprecated: true,
            tfaEnabled: true,
            tfaDevices: { mode: 'auth-and-writes', webauthn: [] },
            memberships: { total: 0, objects: [] },
          },
        }
      }
      if (url.endsWith('/staged-packages')) {
        return {
          state: 'ok',
          status: 200,
          context: { stagedVersions: { total: 0, objects: [] } },
        }
      }
      return { state: 'ok', status: 200, context: {} }
    })
  process.argv = ['node', READ_MTS_PATH, '--json', '--snapshot', snapshotA]
  await mockState.capturedMain!()
  const savedA = JSON.parse(readFileSync(snapshotA, 'utf8')) as {
    account: string
  }
  assert.equal(savedA.account, 'alice')

  // 2) --json --compare <snapshotA> --snapshot <snapshotB>
  resetMockState()
  process.argv = [
    'node',
    READ_MTS_PATH,
    '--json',
    '--compare',
    snapshotA,
    '--snapshot',
    snapshotB,
  ]
  await mockState.capturedMain!()
  const jsonWithCompare = JSON.parse(mockState.logs[0]!) as {
    comparison: Array<{ id: string; state: string }>
    inventory: { account: string }
  }
  assert.equal(jsonWithCompare.inventory.account, 'alice')
  assert.ok(Array.isArray(jsonWithCompare.comparison))

  // 3) Human summary with comparison, findings, posture, and failed entry
  resetMockState()
  mockState.collectOverride = async () => ({
    account: 'alice',
    collectedAt: '2026-01-01T00:00:00.000Z',
    entries: [
      {
        account: 'alice',
        complete: true,
        context: {},
        diagnostics: [],
        id: 'profile',
        principal: 'alice',
        recognized: true,
        status: 200,
        url: 'https://www.npmjs.com/settings/alice/profile',
      },
      {
        account: 'alice',
        complete: false,
        context: {},
        diagnostics: [],
        error: 'timed out',
        id: 'billing',
        principal: 'alice',
        recognized: false,
        status: 504,
        url: 'https://www.npmjs.com/settings/alice/billing',
      },
    ],
    findings: ['Enable audit log.'],
    posture: {
      auditLogEnabled: undefined,
      orgRoles: [],
      stagedPublishingEnabled: undefined,
      totpEnrollmentClosed: undefined,
      twoFactorMode: undefined,
      webauthnDeviceCount: undefined,
    },
    state: 'partial',
  })
  // Write a matching snapshot for --compare
  writeFileSync(
    snapshotA,
    JSON.stringify({
      version: 1,
      account: 'alice',
      collectedAt: '2026-01-01T00:00:00.000Z',
      profileId: crypto.createHash('sha256').update('alice').digest('hex'),
      pages: [],
    }),
  )
  process.argv = ['node', READ_MTS_PATH, '--compare', snapshotA]
  await mockState.capturedMain!()
  const output = mockState.logs.join('\n')
  assert.match(output, /npm account inventory for alice \(partial\)/)
  assert.match(output, /profile: HTTP 200/)
  assert.match(output, /billing: FAILED — timed out/)
  assert.match(output, /two-factor mode: unknown/)
  assert.match(output, /Findings:/)
  assert.match(output, /- Enable audit log\./)

  // 4) Human summary with empty account and without comparison, posture, or findings
  resetMockState()
  mockState.collectOverride = async () => ({
    account: '',
    collectedAt: '2026-01-01T00:00:00.000Z',
    entries: [],
    findings: [],
    posture: undefined,
    state: 'error',
  })
  process.argv = ['node', READ_MTS_PATH]
  await mockState.capturedMain!()
  const emptyOutput = mockState.logs.join('\n')
  assert.match(
    emptyOutput,
    /npm account inventory for unknown account \(error\)/,
  )
  assert.doesNotMatch(emptyOutput, /two-factor mode:/)
  assert.doesNotMatch(emptyOutput, /Findings:/)
})

test('CLI entrypoint responds to --describe --json in isolated child process', t => {
  hooks.deregister()
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-inv-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `
import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    return nextResolve(specifier, context)
  },
})
`,
    'utf8',
  )

  const cliRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, READ_MTS_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(cliRun.status, 0, cliRun.stderr)
  const manifest = JSON.parse(cliRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'read.mts')
  assert.match(manifest.description, /npm account-settings inventory/)
})
