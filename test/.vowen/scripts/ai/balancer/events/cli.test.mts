import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { mock } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  EVENT_COMMAND_POLICY,
  eventDoctor,
  main,
  parseEventCommandDocument,
  SCRIPT_META,
} from '../../../../../../.vowen/scripts/ai/balancer/events/cli.mts'
import { EventStateStore } from '../../../../../../.vowen/scripts/ai/balancer/events/store.mts'
import type {
  EventJudgmentEvaluator,
  OrchestrationEvent,
} from '../../../../../../.vowen/scripts/ai/balancer/events/types.mts'
import {
  clearPath,
  setPath,
} from '../../../../../../.vowen/scripts/paths/runtime.mts'
import { closeVowenState } from '../../../../../../.vowen/scripts/state/db.mts'
import { initializeVowenStateSchema } from '../../../../../../.vowen/scripts/state/schema.mts'

const cliScriptPath = fileURLToPath(
  new URL(
    '../../../../../../.vowen/scripts/ai/balancer/events/cli.mts',
    import.meta.url,
  ),
)

function createStore(t: test.TestContext): EventStateStore {
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
  const db = new DatabaseSync(':memory:')
  initializeVowenStateSchema(db)
  t.after(() => db.close())
  return new EventStateStore({ database: () => db })
}

const VALID_DOCUMENT = {
  event: {
    deadlineMs: 123_456,
    duplicateDigest: 'digest-cli-1',
    duplicateVerified: true,
    explicitRecipient: 'owner-1',
    id: 'evt-cli-1',
    intent: 'ordinary',
    outcome: 'success',
    ownerActive: true,
    ownerId: 'owner-1',
    parentId: 'parent-1',
    publishResult: false,
    repository: 'vowen',
    requiredGate: false,
    securityAlert: false,
    source: 'system',
    summary: 'Build finished cleanly',
    taskId: 'task-1',
    type: 'tool',
    urgency: 'normal',
  },
  owners: [
    {
      active: true,
      id: 'owner-1',
      repository: 'vowen',
      taskId: 'task-1',
      typedInbox: true,
    },
  ],
}

test('EVENT_COMMAND_POLICY and SCRIPT_META expose expected configuration', () => {
  assert.deepEqual(EVENT_COMMAND_POLICY, {
    confidenceThreshold: 0.7,
    marginThreshold: 0.2,
    maxQueueAgeMs: 30_000,
    maxSummaryCharacters: 256,
  })
  assert.equal(SCRIPT_META.json, 'result')
  assert.match(SCRIPT_META.help, /route <event\.json>/)
})

test('parseEventCommandDocument parses full and minimal documents and rejects invalid shapes', () => {
  const full = parseEventCommandDocument(JSON.stringify(VALID_DOCUMENT))
  assert.equal(full.event.id, 'evt-cli-1')
  assert.equal(full.event.intent, 'ordinary')
  assert.equal(full.event.outcome, 'success')
  assert.equal(full.owners.length, 1)
  assert.equal(full.owners[0]?.typedInbox, true)

  const minimal = parseEventCommandDocument(
    JSON.stringify({
      event: {
        id: 'evt-min',
        repository: 'vowen',
        source: 'external',
        summary: 'Minimal summary',
        type: 'email',
        urgency: 'low',
      },
      owners: [
        {
          id: 'owner-min',
          repository: 'vowen',
          taskId: 'task-min',
        },
      ],
    }),
  )
  assert.equal(minimal.event.ownerActive, false)
  assert.equal(minimal.event.intent, undefined)
  assert.equal(minimal.event.outcome, undefined)
  assert.equal(minimal.event.deadlineMs, undefined)
  assert.equal(minimal.owners[0]?.active, false)
  assert.equal(minimal.owners[0]?.typedInbox, false)

  assert.throws(
    () => parseEventCommandDocument('[]'),
    /Where: command document/,
  )
  assert.throws(
    () => parseEventCommandDocument(JSON.stringify({ event: {} })),
    /Where: command document/,
  )
  assert.throws(
    () =>
      parseEventCommandDocument(JSON.stringify({ event: null, owners: [] })),
    /Where: event/,
  )
  assert.throws(
    () =>
      parseEventCommandDocument(
        JSON.stringify({
          event: VALID_DOCUMENT.event,
          owners: ['not-an-object'],
        }),
      ),
    /Where: owners\[0\]/,
  )
  assert.throws(
    () =>
      parseEventCommandDocument(
        JSON.stringify({
          event: { ...VALID_DOCUMENT.event, id: '' },
          owners: [],
        }),
      ),
    /Where: event\.id/,
  )
  assert.throws(
    () =>
      parseEventCommandDocument(
        JSON.stringify({
          event: { ...VALID_DOCUMENT.event, summary: 'bad\u0000summary' },
          owners: [],
        }),
      ),
    /Where: event\.summary/,
  )
  assert.throws(
    () =>
      parseEventCommandDocument(
        JSON.stringify({
          event: { ...VALID_DOCUMENT.event, type: 'unknown-type' },
          owners: [],
        }),
      ),
    /Where: event\.type/,
  )
  assert.throws(
    () =>
      parseEventCommandDocument(
        JSON.stringify({
          event: { ...VALID_DOCUMENT.event, ownerActive: 'yes' },
          owners: [],
        }),
      ),
    /Where: event\.ownerActive/,
  )
  assert.throws(
    () =>
      parseEventCommandDocument(
        JSON.stringify({
          event: { ...VALID_DOCUMENT.event, deadlineMs: -5 },
          owners: [],
        }),
      ),
    /Where: event\.deadlineMs/,
  )
})

test('eventDoctor inspects state DB readiness, fix flag, and provider capability', async t => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-events-doctor-'))
  setPath('socket-state-dir', tmpDir)
  t.after(() => {
    closeVowenState()
    clearPath('socket-state-dir')
    rmSync(tmpDir, { force: true, recursive: true })
  })

  // 1. No DB file yet, readCapability returns undefined -> unavailable
  const missingBoth = await eventDoctor({
    readCapability: async () => undefined,
  })
  assert.deepEqual(missingBoth, {
    data: {
      providerReady: false,
      stateReady: false,
      status: 'unavailable',
    },
    exitCode: 0,
  })

  // 2. Empty SQLite DB (missing jev_event_* tables) -> stateReady false; throwing readCapability -> providerReady false
  const dbFile = path.join(tmpDir, 'vowen.sqlite')
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
  const emptyDb = new DatabaseSync(dbFile)
  emptyDb.close()
  const emptySchema = await eventDoctor({
    readCapability: async () => {
      throw new Error('keychain locked')
    },
  })
  assert.deepEqual(emptySchema, {
    data: {
      providerReady: false,
      stateReady: false,
      status: 'unavailable',
    },
    exitCode: 0,
  })

  // 3. fix: true without injected store initializes schema via EventStateStore; valid capability -> ready
  const fixed = await eventDoctor({
    fix: true,
    readCapability: async () => 'a'.repeat(64),
  })
  assert.deepEqual(fixed, {
    data: {
      providerReady: true,
      stateReady: true,
      status: 'ready',
    },
    exitCode: 0,
  })

  // 4. fix: true with injected store
  const memStore = createStore(t)
  const fixedWithStore = await eventDoctor({
    fix: true,
    readCapability: async () => 'b'.repeat(64),
    store: memStore,
  })
  assert.equal((fixedWithStore.data as { status: string }).status, 'ready')
})

test('main handles doctor, recover, ack, release, route, and error paths', async t => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-events-main-'))
  setPath('socket-state-dir', tmpDir)
  const savedArgv = process.argv
  const stdoutLines: string[] = []
  const stdoutMock = mock.method(
    process.stdout,
    'write',
    (chunk: string | Uint8Array) => {
      stdoutLines.push(String(chunk))
      return true
    },
  )
  t.after(() => {
    stdoutMock.mock.restore()
    process.argv = savedArgv
    closeVowenState()
    clearPath('socket-state-dir')
    rmSync(tmpDir, { force: true, recursive: true })
  })

  process.argv = ['node', 'cli.mts']

  // doctor --fix and unknown doctor option
  await assert.rejects(
    () => main(['doctor', '--bogus']),
    /Event doctor option rejected/,
  )
  const docRes = await main(['doctor', '--fix'], {
    readCapability: async () => 'c'.repeat(64),
  })
  assert.equal((docRes.data as { status: string }).status, 'ready')
  assert.ok(stdoutLines.some(line => line.includes('"ready"')))

  // doctor with --json suppresses duplicate logger output
  stdoutLines.length = 0
  process.argv = ['node', 'cli.mts', 'doctor', '--json']
  await main(['doctor'], {
    readCapability: async () => undefined,
  })
  assert.equal(stdoutLines.length, 0)

  // recover, ack, release with injected store
  process.argv = ['node', 'cli.mts']
  const store = createStore(t)
  const queuedEvent: OrchestrationEvent = {
    id: 'evt-cli-queue',
    ownerActive: false,
    repository: 'vowen',
    source: 'external',
    summary: 'Queued item',
    type: 'email',
    urgency: 'low',
  }
  assert.equal(store.enqueue(queuedEvent, 1000, 10_000, 500), true)

  const recovered = await main(['recover'], { store })
  assert.equal((recovered.data as Array<{ eventId: string }>).length, 1)

  const released = await main(['release', 'evt-cli-queue'], { store })
  assert.deepEqual(released.data, {
    eventId: 'evt-cli-queue',
    released: true,
  })

  const acked = await main(['ack', 'evt-cli-queue'], { store })
  assert.deepEqual(acked.data, {
    acknowledged: true,
    eventId: 'evt-cli-queue',
  })

  // invalid command / missing route file / invalid mode
  await assert.rejects(() => main([]), /Event command rejected/)
  await assert.rejects(() => main(['route']), /Event command rejected/)

  const eventFile = path.join(tmpDir, 'event.json')
  writeFileSync(
    eventFile,
    JSON.stringify({
      ...VALID_DOCUMENT,
      event: {
        ...VALID_DOCUMENT.event,
        deadlineMs: undefined,
        explicitRecipient: undefined,
      },
    }),
  )
  await assert.rejects(
    () => main(['route', eventFile, '--mode', 'active'], { store }),
    /Event mode rejected/,
  )

  const mockEvaluator = (async () => ({
    answers: {
      event_action: {
        choice: 'queue',
        confidence: 0.9,
        probabilities: {
          append_task: 0.02,
          human_attention: 0.03,
          queue: 0.9,
          route_subagent: 0.02,
          wake_orchestrator: 0.03,
        },
        type: 'choice',
      },
    },
    ok: true,
    receipt: {
      costStatus: 'unavailable',
      model: 'mock',
      providerRequestId: 'req-cli',
      usage: { inputTokens: 1, outputTokens: 1 },
      usageStatus: 'provider-reported',
    },
  })) as unknown as EventJudgmentEvaluator

  const routedShadow = await main(['route', eventFile, '--mode', 'shadow'], {
    evaluator: mockEvaluator,
    store,
  })
  assert.equal((routedShadow.data as { mode: string }).mode, 'shadow')
  assert.equal(
    (routedShadow.data as { advice?: { action: string } }).advice?.action,
    'queue',
  )

  // Default mode 'off' and default store
  const routedOff = await main(['route', eventFile], {
    deliver: async () => false,
    evaluator: mockEvaluator,
  })
  assert.equal((routedOff.data as { mode: string }).mode, 'off')
})

test('CLI entrypoint executes --help, --describe --json, doctor, and route with isolated hooks', t => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-events-cli-proc-'))
  t.after(() => rmSync(tmpDir, { force: true, recursive: true }))

  const stateDir = path.join(tmpDir, 'state')
  const eventFile = path.join(tmpDir, 'event.json')
  writeFileSync(
    eventFile,
    JSON.stringify({
      ...VALID_DOCUMENT,
      event: {
        ...VALID_DOCUMENT.event,
        deadlineMs: undefined,
        explicitRecipient: undefined,
      },
    }),
  )

  const helpRes = spawnSync(process.execPath, [cliScriptPath, '--help'], {
    encoding: 'utf8',
    env: { ...process.env, VOWEN_STATE_DIR: stateDir },
  })
  assert.equal(helpRes.status, 0, helpRes.stderr)
  assert.match(helpRes.stdout, /Usage: pnpm run jev:events/)

  const describeRes = spawnSync(
    process.execPath,
    [cliScriptPath, '--describe', '--json'],
    {
      encoding: 'utf8',
      env: { ...process.env, VOWEN_STATE_DIR: stateDir },
    },
  )
  assert.equal(describeRes.status, 0, describeRes.stderr)
  assert.match(describeRes.stdout, /orchestrator wake behavior/)

  // Child process with registerHooks mocking loopback-auth and typed-judgment/client
  const authMockPath = path.join(tmpDir, 'auth-mock.mjs')
  const judgmentMockPath = path.join(tmpDir, 'judgment-mock.mjs')
  const preloadPath = path.join(tmpDir, 'preload.mjs')

  writeFileSync(
    authMockPath,
    `export async function readTypeSafeLoopbackCapability() {
  return '0'.repeat(64)
}
`,
  )
  writeFileSync(
    judgmentMockPath,
    `export async function evaluateJudgment() {
  return { ok: false, code: 'unconfigured', status: 'unconfigured' }
}
`,
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/events/cli.mts')) {
      if (specifier === '../loopback-auth.mts') {
        return {
          shortCircuit: true,
          url: ${JSON.stringify(pathToFileURL(authMockPath).href)},
        }
      }
      if (specifier === '../../typed-judgment/client.mts') {
        return {
          shortCircuit: true,
          url: ${JSON.stringify(pathToFileURL(judgmentMockPath).href)},
        }
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const doctorRes = spawnSync(
    process.execPath,
    ['--import', preloadPath, cliScriptPath, 'doctor', '--fix', '--json'],
    {
      encoding: 'utf8',
      env: { ...process.env, VOWEN_STATE_DIR: stateDir },
    },
  )
  assert.equal(doctorRes.status, 0, doctorRes.stderr)
  const doctorJson = JSON.parse(doctorRes.stdout) as {
    data: { providerReady: boolean; stateReady: boolean; status: string }
    ok: boolean
  }
  assert.equal(doctorJson.ok, true)
  assert.equal(doctorJson.data.status, 'ready')

  const routeRes = spawnSync(
    process.execPath,
    [
      '--import',
      preloadPath,
      cliScriptPath,
      'route',
      eventFile,
      '--mode',
      'shadow',
      '--json',
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, VOWEN_STATE_DIR: stateDir },
    },
  )
  assert.equal(routeRes.status, 0, routeRes.stderr)
  const routeJson = JSON.parse(routeRes.stdout) as {
    data: { disposition: { action: string; reason: string }; mode: string }
    ok: boolean
  }
  assert.equal(routeJson.ok, true)
  assert.equal(routeJson.data.mode, 'shadow')
  assert.equal(routeJson.data.disposition.action, 'wake-orchestrator')
})
