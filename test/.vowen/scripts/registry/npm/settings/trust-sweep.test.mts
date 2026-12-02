import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as TrustSweepModule from '../../../../../../.vowen/scripts/registry/npm/settings/trust-sweep.mts'

interface LogEntry {
  level: 'fail' | 'log'
  message: string
}

interface MockChildProcess extends EventEmitter {
  stderr: EventEmitter
  stdout: EventEmitter
}

interface MockState {
  applyOneCalls: Array<{
    options: Record<string, unknown>
    pkg: string
  }>
  applyOneImpl?:
    | ((
        pkg: string,
        options: Record<string, unknown>,
      ) => Promise<{
        detail?: string | undefined
        pkg: string
        status: string
      }>)
    | undefined
  browserMainCalls: number
  browserMainImpl?: (() => Promise<void>) | undefined
  capturedMain?: (() => Promise<unknown>) | undefined
  capturedMeta?: unknown
  expectedRepositoryImpl?:
    | ((pkg: string) => Promise<string | undefined>)
    | undefined
  expandWorklistImpl?: (() => Promise<string[]>) | undefined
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
  sleepCalls: number[]
  spawnCalls: Array<{ args: string[]; cmd: string; options: unknown }>
  spawnImpl?:
    | ((cmd: string, args: string[], options: unknown) => MockChildProcess)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.registry.trust-sweep.test.mocks')
const mockState: MockState = {
  applyOneCalls: [],
  browserMainCalls: 0,
  logs: [],
  runCaptureCalls: [],
  runWebAuthCalls: [],
  sleepCalls: [],
  spawnCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const TRUST_SWEEP_PATH = path.resolve(
  process.cwd(),
  '.vowen/scripts/registry/npm/settings/trust-sweep.mts',
)
const TRUST_SWEEP_URL = pathToFileURL(TRUST_SWEEP_PATH).href

const MOCK_SHARED_URL = 'mock:trust-sweep-shared?test=1'
const MOCK_WEB_AUTH_URL = 'mock:trust-sweep-web-auth?test=1'
const MOCK_BROWSER_URL = 'mock:trust-sweep-browser?test=1'
const MOCK_EXPECTED_REPO_URL = 'mock:trust-sweep-expected-repo?test=1'
const MOCK_TIMERS_URL = 'mock:trust-sweep-timers?test=1'
const MOCK_CHILD_PROCESS_URL = 'mock:trust-sweep-child-process?test=1'
const MOCK_IS_MAIN_URL = 'mock:trust-sweep-is-main?test=1'
const MOCK_RUN_MAIN_URL = 'mock:trust-sweep-run-main?test=1'

const MOCK_SOURCES: Record<string, string> = {
  [MOCK_BROWSER_URL]: `
const state = globalThis[Symbol.for('vowen.registry.trust-sweep.test.mocks')]
export async function applyOne(pkg, options) {
  state.applyOneCalls.push({ pkg, options })
  if (state.applyOneImpl) {
    return await state.applyOneImpl(pkg, options)
  }
  return { pkg, status: 'applied' }
}
export async function expandVowenRegistryWorklist() {
  if (state.expandWorklistImpl) {
    return await state.expandWorklistImpl()
  }
  return []
}
export async function main() {
  state.browserMainCalls += 1
  if (state.browserMainImpl) {
    return await state.browserMainImpl()
  }
}
`,
  [MOCK_CHILD_PROCESS_URL]: `
import { EventEmitter } from 'node:events'
const state = globalThis[Symbol.for('vowen.registry.trust-sweep.test.mocks')]
export function spawn(cmd, args, options) {
  state.spawnCalls.push({ cmd, args: [...args], options })
  if (state.spawnImpl) {
    return state.spawnImpl(cmd, args, options)
  }
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  queueMicrotask(() => child.emit('close', 1))
  return child
}
`,
  [MOCK_EXPECTED_REPO_URL]: `
const state = globalThis[Symbol.for('vowen.registry.trust-sweep.test.mocks')]
export async function expectedRepositoryFor(pkg) {
  if (state.expectedRepositoryImpl) {
    return await state.expectedRepositoryImpl(pkg)
  }
  return 'example-org/vowen-registry'
}
`,
  [MOCK_IS_MAIN_URL]: `
export function isMainModule() {
  return true
}
`,
  [MOCK_RUN_MAIN_URL]: `
const state = globalThis[Symbol.for('vowen.registry.trust-sweep.test.mocks')]
export function runMain(fn, meta) {
  state.capturedMain = fn
  state.capturedMeta = meta
}
`,
  [MOCK_SHARED_URL]: `
const state = globalThis[Symbol.for('vowen.registry.trust-sweep.test.mocks')]
export const logger = {
  fail(message) { state.logs.push({ level: 'fail', message: String(message) }) },
  log(message) { state.logs.push({ level: 'log', message: String(message) }) },
}
export async function runCapture(cmd, args, cwd) {
  state.runCaptureCalls.push({ cmd, args: [...args], cwd })
  if (state.runCaptureImpl) {
    return await state.runCaptureImpl(cmd, args, cwd)
  }
  return { code: 0, stdout: '[]' }
}
`,
  [MOCK_TIMERS_URL]: `
const state = globalThis[Symbol.for('vowen.registry.trust-sweep.test.mocks')]
export async function sleep(ms) {
  state.sleepCalls.push(ms)
}
`,
  [MOCK_WEB_AUTH_URL]: `
const state = globalThis[Symbol.for('vowen.registry.trust-sweep.test.mocks')]
export async function runWebAuthTool(args, cwd) {
  state.runWebAuthCalls.push({ args: [...args], cwd })
  if (state.runWebAuthImpl) {
    return await state.runWebAuthImpl(args, cwd)
  }
  return { code: 0, stdout: '' }
}
`,
}

const SPECIFIER_MAP: Record<string, string> = {
  '../../../check/trusted-publishers-match-source.mts': MOCK_EXPECTED_REPO_URL,
  '../../../process/is-main-module.mts': MOCK_IS_MAIN_URL,
  '../../../process/main/run.mts': MOCK_RUN_MAIN_URL,
  '../../../promises/timers.mts': MOCK_TIMERS_URL,
  '../../shared.mts': MOCK_SHARED_URL,
  '../web-auth-batch.mts': MOCK_WEB_AUTH_URL,
  './trusted-publisher/browser.mts': MOCK_BROWSER_URL,
  'node:child_process': MOCK_CHILD_PROCESS_URL,
}

registerHooks({
  load(url, context, nextLoad) {
    const source = MOCK_SOURCES[url]
    if (source !== undefined) {
      return {
        format: 'module',
        shortCircuit: true,
        source,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TRUST_SWEEP_URL) {
      const target = SPECIFIER_MAP[specifier]
      if (target !== undefined) {
        return { shortCircuit: true, url: target }
      }
    }
    return nextResolve(specifier, context)
  },
})

const trustSweep = (await import(TRUST_SWEEP_URL)) as typeof TrustSweepModule

function makeCanonicalBinding(
  overrides: {
    environment?: string
    file?: string
    id?: string
    permissions?: string[]
    repository?: string
    type?: string
  } = {},
) {
  return {
    claims: {
      environment: overrides.environment ?? 'publish-npm',
      repository: overrides.repository ?? 'example-org/vowen-registry',
      workflow_ref: {
        file: overrides.file ?? 'publish-npm.yml',
      },
    },
    id: overrides.id ?? 'pub-canonical',
    permissions: overrides.permissions ?? [
      'createStagedPackage',
      'manageDistTags',
    ],
    type: overrides.type ?? 'github',
  }
}

function makeLegacyBinding(
  overrides: {
    environment?: string
    file?: string
    id?: string | undefined
    permissions?: string[]
    repository?: string
  } = {},
) {
  const row: Record<string, unknown> = {
    claims: {
      environment: overrides.environment ?? 'npm-publish',
      repository: overrides.repository ?? 'example-org/vowen-registry',
      workflow_ref: {
        file: overrides.file ?? 'npm-publish.yml',
      },
    },
    permissions: overrides.permissions ?? ['createStagedPackage'],
    type: 'github',
  }
  if (!('id' in overrides) || overrides.id !== undefined) {
    row['id'] = overrides.id ?? 'pub-legacy'
  }
  return row
}

function createMockChild(): MockChildProcess {
  const child = new EventEmitter() as MockChildProcess
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  return child
}

const registeredTeardowns = new WeakSet<test.TestContext>()

function setupTestState(
  t: test.TestContext,
  argv: string[] = ['node', 'trust-sweep.mts'],
): void {
  if (!registeredTeardowns.has(t)) {
    registeredTeardowns.add(t)
    const prevArgv = process.argv
    const prevExitCode = process.exitCode
    t.after(() => {
      process.argv = prevArgv
      process.exitCode = prevExitCode
      mockState.applyOneCalls = []
      mockState.applyOneImpl = undefined
      mockState.browserMainCalls = 0
      mockState.browserMainImpl = undefined
      mockState.expectedRepositoryImpl = undefined
      mockState.expandWorklistImpl = undefined
      mockState.logs = []
      mockState.runCaptureCalls = []
      mockState.runCaptureImpl = undefined
      mockState.runWebAuthCalls = []
      mockState.runWebAuthImpl = undefined
      mockState.sleepCalls = []
      mockState.spawnCalls = []
      mockState.spawnImpl = undefined
    })
  }
  process.argv = argv
  process.exitCode = undefined
  mockState.applyOneCalls = []
  mockState.applyOneImpl = undefined
  mockState.browserMainCalls = 0
  mockState.browserMainImpl = undefined
  mockState.expectedRepositoryImpl = undefined
  mockState.expandWorklistImpl = undefined
  mockState.logs = []
  mockState.runCaptureCalls = []
  mockState.runCaptureImpl = undefined
  mockState.runWebAuthCalls = []
  mockState.runWebAuthImpl = undefined
  mockState.sleepCalls = []
  mockState.spawnCalls = []
  mockState.spawnImpl = undefined
}

async function runCapturedMain(): Promise<unknown> {
  assert.equal(typeof mockState.capturedMain, 'function')
  return await mockState.capturedMain!()
}

test('conformsToLaw validates full canonical trust config and permission order', () => {
  const repo = 'example-org/vowen-registry'
  assert.equal(
    trustSweep.conformsToLaw(
      {
        environment: 'publish-npm',
        file: 'publish-npm.yml',
        permissions: ['manageDistTags', 'createStagedPackage'],
        repository: repo,
        type: 'github',
      },
      repo,
    ),
    true,
  )

  assert.equal(
    trustSweep.conformsToLaw(
      {
        environment: 'publish-npm',
        file: 'publish-npm.yml',
        repository: repo,
        type: 'github',
      },
      repo,
    ),
    false,
  )

  assert.equal(
    trustSweep.conformsToLaw(
      {
        environment: 'npm-publish',
        file: 'publish-npm.yml',
        permissions: ['createStagedPackage', 'manageDistTags'],
        repository: repo,
        type: 'github',
      },
      repo,
    ),
    false,
  )

  assert.equal(
    trustSweep.conformsToLaw(
      {
        environment: 'publish-npm',
        file: 'publish-npm.yml',
        permissions: ['createPackage', 'manageDistTags'],
        repository: repo,
        type: 'gitlab',
      },
      repo,
    ),
    false,
  )

  assert.equal(
    trustSweep.conformsToLaw(
      {
        environment: 'publish-npm',
        file: 'publish-npm.yml',
        permissions: ['createPackage', 'manageDistTags'],
        repository: repo,
        type: 'github',
      },
      repo,
    ),
    false,
  )
})

test('npmTrust delegates to runWebAuthTool with scratch cwd', async t => {
  setupTestState(t)
  mockState.runWebAuthImpl = async () => ({ code: 0, stdout: 'revoked' })

  const res = await trustSweep.npmTrust(['revoke', 'pkg-a', '--id=123'])
  assert.deepEqual(res, { code: 0, stdout: 'revoked' })
  assert.equal(mockState.runWebAuthCalls.length, 1)
  assert.deepEqual(mockState.runWebAuthCalls[0]?.args, [
    'trust',
    'revoke',
    'pkg-a',
    '--id=123',
  ])
  assert.equal(mockState.runWebAuthCalls[0]?.cwd, os.tmpdir())
})

test('trustListAll and trustList parse bindings and fail closed on errors', async t => {
  setupTestState(t)

  mockState.runCaptureImpl = async () => ({
    code: 0,
    stdout: JSON.stringify([makeCanonicalBinding()]),
  })
  const bindings = await trustSweep.trustList('pkg-a')
  assert.equal(bindings.length, 1)
  assert.equal(bindings[0]?.id, 'pub-canonical')
  assert.deepEqual(mockState.runCaptureCalls[0]?.args, [
    'trust',
    'list',
    'pkg-a',
    '--json',
  ])

  // Clean exit with JSON error envelope including authUrl.
  mockState.runCaptureImpl = async () => ({
    code: 0,
    stdout:
      'npm notice\n' +
      JSON.stringify({
        error: { authUrl: 'https://www.npmjs.com/auth/cli/xyz' },
      }),
  })
  await assert.rejects(
    () => trustSweep.trustListAll('pkg-a'),
    error =>
      error instanceof trustSweep.TrustAuthDiedError &&
      error.message.includes(
        'Approve here (expires in minutes): https://www.npmjs.com/auth/cli/xyz',
      ),
  )

  // Non-zero exit with non-JSON stdout.
  mockState.runCaptureImpl = async () => ({
    code: 1,
    stdout: 'E401 unauthorized',
  })
  await assert.rejects(
    () => trustSweep.trustListAll('pkg-a'),
    error =>
      error instanceof trustSweep.TrustAuthDiedError &&
      error.message.includes('refused (exit 1)') &&
      !error.message.includes('Approve here'),
  )

  // Non-zero exit with broken JSON after '{'.
  mockState.runCaptureImpl = async () => ({
    code: 1,
    stdout: '{not-valid-json',
  })
  await assert.rejects(
    () => trustSweep.trustListAll('pkg-a'),
    error => error instanceof trustSweep.TrustAuthDiedError,
  )
})

test('sweepOne handles conforming, dry-run plans, repository resolution, permission mismatch, and non-auth errors', async t => {
  setupTestState(t)

  // Conforming config via expectedRepositoryFor.
  mockState.expectedRepositoryImpl = async () => 'example-org/custom-repo'
  mockState.runCaptureImpl = async () => ({
    code: 0,
    stdout: JSON.stringify([
      makeCanonicalBinding({ repository: 'example-org/custom-repo' }),
    ]),
  })
  assert.deepEqual(await trustSweep.sweepOne('pkg-ok', { drive: false }), {
    pkg: 'pkg-ok',
    status: 'conforms',
  })

  // Dry-run with empty config and fallback to LAW.repository.
  mockState.expectedRepositoryImpl = async () => undefined
  mockState.runCaptureImpl = async () => ({ code: 0, stdout: '[]' })
  const emptyPlan = await trustSweep.sweepOne('pkg-empty', { drive: false })
  assert.equal(emptyPlan.status, 'planned')
  assert.match(
    emptyPlan.detail ?? '',
    /\[dry-run\] \(no config\) -> add publish-npm\.yml @ example-org\/vowen-registry \/ env publish-npm/,
  )

  // Dry-run with canonical + superseded binding and binding missing workflow/env names.
  mockState.runCaptureImpl = async () => ({
    code: 0,
    stdout: JSON.stringify([
      {
        claims: {},
        id: 'pub-blank',
        permissions: ['createStagedPackage'],
        type: 'github',
      },
      makeCanonicalBinding(),
      makeLegacyBinding(),
    ]),
  })
  const cleanupPlan = await trustSweep.sweepOne('pkg-cleanup', {
    drive: false,
    repository: 'example-org/vowen-registry',
  })
  assert.equal(cleanupPlan.status, 'planned')
  assert.match(
    cleanupPlan.detail ?? '',
    /\[dry-run\] \(none\) \/ env \(empty\) -> remove 1 superseded/,
  )

  // Dry-run with legacy binding only (add + remove).
  mockState.runCaptureImpl = async () => ({
    code: 0,
    stdout: JSON.stringify([makeLegacyBinding()]),
  })
  const migratePlan = await trustSweep.sweepOne('pkg-mig', {
    drive: false,
    repository: 'example-org/vowen-registry',
  })
  assert.equal(migratePlan.status, 'planned')
  assert.match(
    migratePlan.detail ?? '',
    /\[dry-run\] npm-publish\.yml \/ env npm-publish -> add publish-npm\.yml, remove 1 superseded/,
  )

  // Permission-only mismatch refuses create/revoke.
  mockState.runCaptureImpl = async () => ({
    code: 0,
    stdout: JSON.stringify([
      makeCanonicalBinding({ permissions: ['createStagedPackage'] }),
    ]),
  })
  const mismatch = await trustSweep.sweepOne('pkg-perm', {
    drive: true,
    repository: 'example-org/vowen-registry',
  })
  assert.equal(mismatch.status, 'failed')
  assert.match(mismatch.detail ?? '', /permission mismatch/)

  // Non-auth error during parsing becomes failed result.
  mockState.runCaptureImpl = async () => ({
    code: 0,
    stdout: JSON.stringify([{ bad: true }]),
  })
  const malformed = await trustSweep.sweepOne('pkg-bad', {
    drive: false,
    repository: 'single-segment-repo',
  })
  assert.equal(malformed.status, 'failed')
  assert.match(malformed.detail ?? '', /permissions are invalid/)

  // Auth error rethrows out of sweepOne.
  mockState.runCaptureImpl = async () => ({ code: 1, stdout: 'E401' })
  await assert.rejects(
    () => trustSweep.sweepOne('pkg-auth', { drive: false }),
    error => error instanceof trustSweep.TrustAuthDiedError,
  )
})

test('sweepOne --drive covers create, verify, revoke, and writeTrustLaw failure branches', async t => {
  setupTestState(t)
  const repo = 'example-org/vowen-registry'

  // 1. Browser applyOne fails with detail and without detail.
  mockState.runCaptureImpl = async () => ({ code: 0, stdout: '[]' })
  mockState.applyOneImpl = async () => ({
    detail: 'click failed',
    pkg: 'pkg-fail-detail',
    status: 'failed',
  })
  assert.deepEqual(
    await trustSweep.sweepOne('pkg-fail-detail', {
      drive: true,
      repository: repo,
    }),
    { detail: 'click failed', pkg: 'pkg-fail-detail', status: 'failed' },
  )

  mockState.applyOneImpl = async () => ({
    pkg: 'pkg-fail-default',
    status: 'skipped',
  })
  assert.deepEqual(
    await trustSweep.sweepOne('pkg-fail-default', {
      drive: true,
      repository: repo,
    }),
    {
      detail: 'browser configuration failed',
      pkg: 'pkg-fail-default',
      status: 'failed',
    },
  )

  // 2. Browser succeeds, but registry re-read does not echo the law.
  mockState.applyOneImpl = async () => ({
    pkg: 'pkg-no-echo',
    status: 'applied',
  })
  mockState.runCaptureImpl = async () => ({ code: 0, stdout: '[]' })
  assert.deepEqual(
    await trustSweep.sweepOne('pkg-no-echo', { drive: true, repository: repo }),
    {
      detail: 'registry re-read does not echo the law after create',
      pkg: 'pkg-no-echo',
      status: 'failed',
    },
  )

  // 3. Browser returns 'conforms', re-read echoes canonical without stale -> applied.
  let readCount = 0
  mockState.applyOneImpl = async () => ({
    pkg: 'pkg-clean',
    status: 'conforms',
  })
  mockState.runCaptureImpl = async () => {
    readCount += 1
    return {
      code: 0,
      stdout: readCount === 1 ? '[]' : JSON.stringify([makeCanonicalBinding()]),
    }
  }
  assert.deepEqual(
    await trustSweep.sweepOne('pkg-clean', { drive: true, repository: repo }),
    { pkg: 'pkg-clean', status: 'applied' },
  )

  // 4. Superseded binding without id fails before revoke.
  mockState.runCaptureImpl = async () => ({
    code: 0,
    stdout: JSON.stringify([
      makeCanonicalBinding(),
      makeLegacyBinding({ id: undefined }),
    ]),
  })
  assert.deepEqual(
    await trustSweep.sweepOne('pkg-no-id', { drive: true, repository: repo }),
    {
      detail: 'superseded binding has no exact id',
      pkg: 'pkg-no-id',
      status: 'failed',
    },
  )

  // 5. Revoke exits non-zero.
  mockState.runCaptureImpl = async () => ({
    code: 0,
    stdout: JSON.stringify([makeCanonicalBinding(), makeLegacyBinding()]),
  })
  mockState.runWebAuthImpl = async () => ({ code: 2, stdout: 'revoke failed' })
  assert.deepEqual(
    await trustSweep.sweepOne('pkg-revoke-fail', {
      drive: true,
      repository: repo,
    }),
    { detail: 'revoke exited 2', pkg: 'pkg-revoke-fail', status: 'failed' },
  )

  // 6. Revoke exits 0, but final read still shows superseded binding.
  mockState.runCaptureImpl = async () => ({
    code: 0,
    stdout: JSON.stringify([makeCanonicalBinding(), makeLegacyBinding()]),
  })
  mockState.runWebAuthImpl = async () => ({ code: 0, stdout: 'ok' })
  assert.deepEqual(
    await trustSweep.sweepOne('pkg-dirty-final', {
      drive: true,
      repository: repo,
    }),
    {
      detail: 'registry final read did not confirm cleanup',
      pkg: 'pkg-dirty-final',
      status: 'failed',
    },
  )

  // 7. Full create + verify + revoke + final read confirmation.
  let fullReads = 0
  mockState.applyOneCalls = []
  mockState.runWebAuthCalls = []
  mockState.applyOneImpl = async () => ({ pkg: 'pkg-full', status: 'applied' })
  mockState.runCaptureImpl = async () => {
    fullReads += 1
    if (fullReads === 1) {
      return { code: 0, stdout: JSON.stringify([makeLegacyBinding()]) }
    }
    if (fullReads === 2) {
      return {
        code: 0,
        stdout: JSON.stringify([makeCanonicalBinding(), makeLegacyBinding()]),
      }
    }
    return { code: 0, stdout: JSON.stringify([makeCanonicalBinding()]) }
  }
  assert.deepEqual(
    await trustSweep.sweepOne('pkg-full', { drive: true, repository: repo }),
    { pkg: 'pkg-full', status: 'applied' },
  )
  assert.equal(mockState.applyOneCalls.length, 1)
  assert.deepEqual(mockState.runWebAuthCalls[0]?.args, [
    'trust',
    'revoke',
    'pkg-full',
    '--id=pub-legacy',
  ])
})

test('main handles permissions mode, empty worklist, --vowen-registry, pacing, and summary exit codes', async t => {
  // 1. Permissions delegation.
  setupTestState(t, ['node', 'trust-sweep.mts', 'permissions', 'pkg-a'])
  await runCapturedMain()
  assert.equal(mockState.browserMainCalls, 1)
  assert.equal(process.exitCode, undefined)

  // 2. Empty package list fails.
  setupTestState(t, ['node', 'trust-sweep.mts'])
  await runCapturedMain()
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'fail' && l.message.includes('no packages'),
    ),
  )

  // 3. --vowen-registry expansion + dry-run mixed outcomes + pacing sleep.
  setupTestState(t, [
    'node',
    'trust-sweep.mts',
    '--vowen-registry',
    '--repo',
    'example-org/vowen-registry',
  ])
  mockState.expandWorklistImpl = async () => ['pkg-conforms', 'pkg-planned']
  mockState.runCaptureImpl = async (_cmd, args) => {
    if (args[2] === 'pkg-conforms') {
      return { code: 0, stdout: JSON.stringify([makeCanonicalBinding()]) }
    }
    return { code: 0, stdout: '[]' }
  }
  await runCapturedMain()
  assert.equal(process.exitCode, undefined)
  assert.deepEqual(mockState.sleepCalls, [2000])
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'log' &&
        l.message.includes(
          'Trust-sweep dry-run summary: 0 applied, 1 planned, 1 conforming, 0 failed.',
        ),
    ),
  )

  // 4. --drive with applied + failed sets process.exitCode = 1.
  setupTestState(t, [
    'node',
    'trust-sweep.mts',
    'pkg-applied',
    'pkg-failed',
    '--drive',
    '--repo',
    'example-org/vowen-registry',
  ])
  let driveReads = 0
  mockState.applyOneImpl = async pkg =>
    pkg === 'pkg-applied'
      ? { pkg, status: 'applied' }
      : { detail: 'write error', pkg, status: 'failed' }
  mockState.runCaptureImpl = async (_cmd, args) => {
    if (args[2] === 'pkg-applied') {
      driveReads += 1
      return {
        code: 0,
        stdout:
          driveReads === 1 ? '[]' : JSON.stringify([makeCanonicalBinding()]),
      }
    }
    return { code: 0, stdout: '[]' }
  }
  await runCapturedMain()
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'fail' &&
        l.message.includes('pkg-failed: failed — write error'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'log' &&
        l.message.includes(
          'Trust-sweep drive summary: 1 applied, 0 planned, 0 conforming, 1 failed.',
        ),
    ),
  )
})

test('main handles TrustAuthDiedError window reopen recovery, non-auth rethrows, dead token, and reopen cap', async t => {
  // 1. Reopen succeeds once (auth URL split across stderr/stdout + second chunk ignored), then package conforms.
  setupTestState(t, ['node', 'trust-sweep.mts', '--drive', 'pkg-reauth'])
  let listCalls = 0
  mockState.runCaptureImpl = async () => {
    listCalls += 1
    if (listCalls === 1) {
      return { code: 1, stdout: 'EOTP' }
    }
    return { code: 0, stdout: JSON.stringify([makeCanonicalBinding()]) }
  }
  mockState.spawnImpl = () => {
    const child = createMockChild()
    queueMicrotask(() => {
      child.stdout.emit('data', Buffer.from('Authenticate your account at:\n'))
      child.stderr.emit(
        'data',
        Buffer.from('https://www.npmjs.com/auth/cli/reopen-1\n'),
      )
      child.stdout.emit('data', Buffer.from('already announced chunk\n'))
      child.emit('close', 0)
    })
    return child
  }
  await runCapturedMain()
  assert.equal(process.exitCode, undefined)
  assert.equal(mockState.spawnCalls.length, 1)
  assert.ok(
    mockState.logs.some(l =>
      l.message.includes(
        'APPROVE HERE (expires in minutes): https://www.npmjs.com/auth/cli/reopen-1',
      ),
    ),
  )

  // 2. Reopen offers no URL (dead token) -> stops with exitCode 1.
  setupTestState(t, ['node', 'trust-sweep.mts', '--drive', 'pkg-dead-token'])
  mockState.runCaptureImpl = async () => ({ code: 1, stdout: 'E401' })
  mockState.spawnImpl = () => {
    const child = createMockChild()
    queueMicrotask(() => {
      child.stderr.emit('data', Buffer.from('E401 unauthorized\n'))
      child.emit('close', 0)
    })
    return child
  }
  await runCapturedMain()
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(l =>
      l.message.includes('No web-auth flow was offered'),
    ),
  )

  // 3. Spawn error event -> reopen returns false and stops cleanly.
  setupTestState(t, ['node', 'trust-sweep.mts', '--drive', 'pkg-spawn-err'])
  mockState.spawnImpl = () => {
    const child = createMockChild()
    queueMicrotask(() => {
      child.emit('error', new Error('spawn ENOENT'))
    })
    return child
  }
  await runCapturedMain()
  assert.equal(process.exitCode, 1)

  // 4. Exceeding MAX_WINDOW_REOPENS (12) stops the sweep.
  setupTestState(t, [
    'node',
    'trust-sweep.mts',
    'pkg-loop',
    '--repo',
    'example-org/vowen-registry',
  ])
  mockState.runCaptureImpl = async () => ({ code: 1, stdout: 'EOTP' })
  mockState.spawnImpl = () => {
    const child = createMockChild()
    queueMicrotask(() => {
      child.stdout.emit(
        'data',
        Buffer.from(
          'Authenticate your account at: https://www.npmjs.com/auth/cli/loop\n',
        ),
      )
      child.emit('close', 0)
    })
    return child
  }
  await runCapturedMain()
  assert.equal(process.exitCode, 1)
  assert.equal(mockState.spawnCalls.length, 12)
  assert.ok(
    mockState.logs.some(l => l.message.includes('after 12 window reopens')),
  )

  // 5. Non-TrustAuthDiedError thrown by sweepOne (from expectedRepositoryFor) is rethrown by main().
  setupTestState(t, ['node', 'trust-sweep.mts', '--drive', 'pkg-unexpected'])
  mockState.expectedRepositoryImpl = async () => {
    throw new Error('git failure')
  }
  await assert.rejects(() => runCapturedMain(), /git failure/)
})

test('CLI entrypoint responds to --describe and runs dry-run via --import registerHooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-trust-sweep-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const targetUrl = ${JSON.stringify(TRUST_SWEEP_URL)}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetUrl) {
      if (specifier === '../../shared.mts') {
        return { shortCircuit: true, url: 'mock:cli-shared' }
      }
      if (specifier === '../../../check/trusted-publishers-match-source.mts') {
        return { shortCircuit: true, url: 'mock:cli-expected-repo' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:cli-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export const logger = { fail(m) { console.error(m) }, log(m) { console.log(m) } }
          export async function runCapture() { return { code: 0, stdout: '[]' } }
        \`,
      }
    }
    if (url === 'mock:cli-expected-repo') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export async function expectedRepositoryFor() { return 'example-org/vowen-registry' }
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
    ['--import', preloadPath, TRUST_SWEEP_PATH, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeRes.status, 0)
  assert.match(describeRes.stdout, /bulk-sweeps npm trusted-publisher configs/)

  const runRes = spawnSync(
    process.execPath,
    [
      '--import',
      preloadPath,
      TRUST_SWEEP_PATH,
      '--repo',
      'example-org/vowen-registry',
      'pkg-cli',
    ],
    { encoding: 'utf8' },
  )
  assert.equal(runRes.status, 0)
  assert.match(runRes.stdout, /pkg-cli: planned/)
})
