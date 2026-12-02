import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'

import { withEnvSync } from '../../../../.vowen/scripts/env/rewire.mts'
import type { HostMemorySnapshot } from '../../../../.vowen/scripts/process/memory/host.mts'
import {
  MAX_RESOURCE_PROBE_COUNT,
  MAX_RESOURCE_PROCESS_COUNT,
} from '../../../../.vowen/scripts/process/resource-types.mts'

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface SpawnMockResult {
  error?: Error | undefined
  signal?: NodeJS.Signals | null | undefined
  status?: number | null | undefined
  stderr?: string | undefined
  stdout?: unknown
}

interface InspectionMockState {
  hostSampleCalls: Array<{ timeoutMs?: number | undefined } | undefined>
  hostSnapshot: HostMemorySnapshot
  spawnCalls: SpawnCall[]
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => SpawnMockResult
}

const MOCK_KEY = Symbol.for('vowen.test.resourceInspectionMocks')

function defaultHostSnapshot(): HostMemorySnapshot {
  return {
    headroomSource: 'available',
    occupiedSwapBytes: 0,
    physicalMemoryBytes: 16 * 1024 ** 3,
    platform: 'darwin',
    pressure: 'normal',
    sampledAt: 1000,
    sensors: [{ name: 'test', status: 'ok' }],
    usableHeadroomBytes: 8 * 1024 ** 3,
  }
}

const mockState: InspectionMockState = {
  hostSampleCalls: [],
  hostSnapshot: defaultHostSnapshot(),
  spawnCalls: [],
  spawnHandler: () => ({
    signal: null,
    status: 0,
    stderr: '',
    stdout: '',
  }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:resource-inspection-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.resourceInspectionMocks')]
          export function spawnSync(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:resource-inspection-host-memory') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.resourceInspectionMocks')]
          export function sampleHostMemory(options) {
            state.hostSampleCalls.push(options)
            return state.hostSnapshot
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/process/resource-inspection.mts',
      )
    ) {
      if (specifier === './child-process.mts') {
        return {
          shortCircuit: true,
          url: 'mock:resource-inspection-child-process',
        }
      }
      if (specifier === './memory/host.mts') {
        return {
          shortCircuit: true,
          url: 'mock:resource-inspection-host-memory',
        }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  isValidProcessNumbers,
  parseElapsedMs,
  parseResourceProcessRow,
  parseResourceProcessTable,
  parseResourceProcessTableResult,
  readResourceClaimStore,
  readResourceInventory,
  resourceRoleForProcess,
} = await import('../../../../.vowen/scripts/process/resource-inspection.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.hostSampleCalls.length = 0
  mockState.hostSnapshot = defaultHostSnapshot()
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = () => ({
    signal: null,
    status: 0,
    stderr: '',
    stdout: '',
  })
}

function makePsRow(
  overrides: Partial<{
    command: string
    elapsed: string
    pid: number
    ppid: number
    rssKb: number
    startId: string
    state: string
    tty: string
    uid: number
  }> = {},
): string {
  const {
    command = '/usr/bin/node /opt/node_modules/chrome-devtools-mcp/main.js',
    elapsed = '45:00',
    pid = 100,
    ppid = 1,
    rssKb = 512,
    startId = 'Mon Nov 16 10:00:00 2026',
    state = 'S',
    tty = '?',
    uid = 501,
  } = overrides
  return `${pid} ${ppid} ${uid} ${state} ${elapsed} ${rssKb} ${tty} ${startId} ${command}`
}

function activeRunsPath(homeDir: string): string {
  return path.join(
    homeDir,
    '.claude',
    'hooks',
    'stale-process-sweeper',
    'active-runs',
  )
}

describe('resource inspection helpers', () => {
  it('validates process numeric fields across signed and unsigned 32-bit UID bounds', () => {
    assert.equal(isValidProcessNumbers(0, 0, -2, 0), true)
    assert.equal(isValidProcessNumbers(1, 0, -2_147_483_648, 0), true)
    assert.equal(isValidProcessNumbers(1, 0, 4_294_967_295, 2), true)

    assert.equal(isValidProcessNumbers(-1, 0, 1, 2), false)
    assert.equal(isValidProcessNumbers(1, -1, 1, 2), false)
    assert.equal(isValidProcessNumbers(1, 0, -2_147_483_649, 2), false)
    assert.equal(isValidProcessNumbers(1, 0, 4_294_967_296, 2), false)
    assert.equal(isValidProcessNumbers(1, 0, 1, -1), false)
    assert.equal(isValidProcessNumbers(1.5, 0, 1, 2), false)
    assert.equal(
      isValidProcessNumbers(1, 0, 1, Number.POSITIVE_INFINITY),
      false,
    )
  })

  it('parses valid elapsed durations and rejects malformed or overflowing values', () => {
    assert.equal(parseElapsedMs('01:02'), 62_000)
    assert.equal(parseElapsedMs(' 02:03:04 '), 7_384_000)
    assert.equal(parseElapsedMs('1-02:03:04'), 93_784_000)

    for (const invalid of [
      '',
      '10',
      '1:2:3:4',
      '1-02:03',
      '1-02:03:04:05',
      '1-24:03:04',
      '00:60:00',
      '00:00:60',
      '24:00:00',
      '-1:00',
      'ab:cd',
      '999999999999-00:00:00',
    ]) {
      assert.equal(parseElapsedMs(invalid), undefined, invalid)
    }
  })

  it('parses valid ps rows and rejects malformed or out-of-range rows', () => {
    const parsed = parseResourceProcessRow(
      ' 42 1 -2 S 00:12 123 ? Mon Nov 16 10:00:00 2026 /usr/bin/node --title test app.mjs',
    )
    assert.deepEqual(parsed, {
      ageMs: 12_000,
      command: '/usr/bin/node --title test app.mjs',
      pid: 42,
      ppid: 1,
      rssKb: 123,
      startId: 'Mon Nov 16 10:00:00 2026',
      state: 'S',
      tty: '?',
      uid: -2,
    })

    assert.equal(parseResourceProcessRow('header row'), undefined)
    assert.equal(
      parseResourceProcessRow(
        '42 1 501 S 00:12 123 ? Mon Nov 16 10:00:00 2026 ',
      ),
      undefined,
    )
    assert.equal(
      parseResourceProcessRow(
        '42 1 9999999999 S 00:12 123 ? Mon Nov 16 10:00:00 2026 node app.mjs',
      ),
      undefined,
    )
    assert.equal(
      parseResourceProcessRow(
        '42 1 501 S 99:99 123 ? Mon Nov 16 10:00:00 2026 node app.mjs',
      ),
      undefined,
    )
  })

  it('parses process tables and counts malformed and non-empty rows', () => {
    const row1 = makePsRow({ pid: 10 })
    const row2 = makePsRow({ pid: 11 })
    const tableText = ['', '  ', row1, 'bad row', row2].join('\n')

    const result = parseResourceProcessTableResult(tableText)
    assert.equal(result.malformedRows, 1)
    assert.equal(result.rowCount, 3)
    assert.deepEqual(
      result.processes.map(entry => entry.pid),
      [10, 11],
    )
    assert.deepEqual(
      parseResourceProcessTable(tableText).map(entry => entry.pid),
      [10, 11],
    )
  })

  it('classifies racked fff-mcp, chrome-devtools-mcp, firewall-child-fixture, and unknown roles', t => {
    const tempHome = mkdtempSync(path.join(os.tmpdir(), 'vowen-role-'))
    t.after(() => rmSync(tempHome, { recursive: true, force: true }))
    t.mock.method(os, 'homedir', () => tempHome)

    const baseRow = {
      ageMs: 1000,
      pid: 1,
      ppid: 1,
      rssKb: 10,
      startId: 'Mon Nov 16 10:00:00 2026',
      state: 'S',
      tty: '?',
      uid: 501,
    }

    assert.equal(
      resourceRoleForProcess({
        ...baseRow,
        command: `${path.join(tempHome, '.vowen', '_vowen', 'rack', 'fff', '1.2.3-beta.1', 'fff-mcp')} --stdio`,
      }),
      'fff-mcp',
    )
    assert.equal(
      resourceRoleForProcess({
        ...baseRow,
        command: `${path.join(tempHome, '.vowen', '_vowen', 'rack', 'fff', 'not-semver', 'fff-mcp')}`,
      }),
      'unknown',
    )
    assert.equal(
      resourceRoleForProcess({
        ...baseRow,
        command: `${path.join(tempHome, '.vowen', '_vowen', 'rack', 'fff', '1.2.3', 'other')}`,
      }),
      'unknown',
    )
    assert.equal(
      resourceRoleForProcess({
        ...baseRow,
        command: '/usr/bin/python3 script.py',
      }),
      'unknown',
    )
    assert.equal(
      resourceRoleForProcess({
        ...baseRow,
        command:
          '/usr/bin/node --no-warnings --enable-source-maps /opt/chrome-devtools-mcp/build/main.js',
      }),
      'chrome-devtools-mcp',
    )
    assert.equal(
      resourceRoleForProcess({
        ...baseRow,
        command: '/usr/bin/node -- /opt/chrome-devtools-mcp/main.js',
      }),
      'chrome-devtools-mcp',
    )
    assert.equal(
      resourceRoleForProcess({
        ...baseRow,
        command: '/usr/bin/node --inspect /opt/chrome-devtools-mcp/main.js',
      }),
      'unknown',
    )
    assert.equal(
      resourceRoleForProcess({
        ...baseRow,
        command: '/usr/bin/node -- -flag-as-script',
      }),
      'unknown',
    )
    assert.equal(
      resourceRoleForProcess({
        ...baseRow,
        command: '/usr/bin/node',
      }),
      'unknown',
    )
    assert.equal(
      resourceRoleForProcess({
        ...baseRow,
        command: '/usr/bin/node /opt/chrome-devtools-mcp//main.js',
      }),
      'unknown',
    )
    assert.equal(
      resourceRoleForProcess({
        ...baseRow,
        command:
          'node /repo/vowen-cli-single-package/test/unit/core/firewall/child-fixture.mts',
      }),
      'firewall-child-fixture',
    )
    assert.equal(
      resourceRoleForProcess({
        ...baseRow,
        command:
          'node vowen-cli-single-package/test/unit/core/firewall/child-fixture.mts',
      }),
      'firewall-child-fixture',
    )
    assert.equal(
      resourceRoleForProcess({
        ...baseRow,
        command: 'node /repo/other/script.mjs',
      }),
      'unknown',
    )
  })

  it('reads active claims, skips abandoned claims, and handles corrupt claim stores', t => {
    const storeDir = realpathSync(
      mkdtempSync(path.join(os.tmpdir(), 'vowen-claim-store-')),
    )
    t.after(() => rmSync(storeDir, { recursive: true, force: true }))

    assert.deepEqual(readResourceClaimStore(path.join(storeDir, 'missing')), {
      errors: [],
      paths: [],
    })

    const now = Date.now()
    const validDir = path.join(storeDir, 'valid')
    mkdirSync(validDir, { recursive: true })
    writeFileSync(
      path.join(validDir, 'snapshot.json'),
      JSON.stringify({
        schemaVersion: 1,
        actors: [
          {
            actorId: '0123456789abcdef',
            harness: 'claude',
            identityKind: 'session',
            leaseExpiresAt: now + 60_000,
            updatedAt: now,
            claims: [
              { at: now, note: 'work', path: '/tmp/repo-a' },
              { at: now, note: 'work', path: '/tmp/repo-b' },
            ],
          },
          {
            actorId: 'fedcba9876543210',
            harness: 'claude',
            identityKind: 'session',
            leaseExpiresAt: now - 1000,
            updatedAt: now - 2000,
            claims: [{ at: now - 2000, note: 'stale', path: '/tmp/stale' }],
          },
        ],
        legacyFingerprints: {},
        legacyAdoptions: [],
        legacyReconciliations: [],
      }),
    )

    assert.deepEqual(readResourceClaimStore(validDir), {
      errors: [],
      paths: ['/tmp/repo-a', '/tmp/repo-b'],
    })

    const corruptDir = path.join(storeDir, 'corrupt')
    mkdirSync(corruptDir, { recursive: true })
    writeFileSync(path.join(corruptDir, 'snapshot.json'), '{not-valid-json')
    assert.deepEqual(readResourceClaimStore(corruptDir), {
      errors: ['claim data unavailable'],
      paths: [],
    })
  })
})

describe('readResourceInventory', () => {
  it('aggregates process table, lsof descriptors, active runs, claims, and host memory', t => {
    resetMocks()
    const tempRoot = realpathSync(
      mkdtempSync(path.join(os.tmpdir(), 'vowen-inv-')),
    )
    t.after(() => rmSync(tempRoot, { recursive: true, force: true }))

    const tempHome = path.join(tempRoot, 'home')
    const tempTmp = path.join(tempRoot, 'tmp')
    const repoRoot = path.join(tempRoot, 'repo')
    const processCwd = path.join(tempRoot, 'proc-cwd')
    mkdirSync(tempHome, { recursive: true })
    mkdirSync(tempTmp, { recursive: true })
    mkdirSync(repoRoot, { recursive: true })
    mkdirSync(processCwd, { recursive: true })

    const runsDir = activeRunsPath(tempHome)
    mkdirSync(runsDir, { recursive: true })
    writeFileSync(path.join(runsDir, '3001'), '')
    writeFileSync(path.join(runsDir, '3002'), '')
    writeFileSync(path.join(runsDir, '1'), '')
    writeFileSync(path.join(runsDir, 'not-a-pid'), '')

    const repoClaimDir = path.join(repoRoot, '.cache', 'vowen', 'socket-claims')
    mkdirSync(repoClaimDir, { recursive: true })
    const now = Date.now()
    writeFileSync(
      path.join(repoClaimDir, 'snapshot.json'),
      JSON.stringify({
        schemaVersion: 1,
        actors: [
          {
            actorId: '1111222233334444',
            harness: 'claude',
            identityKind: 'session',
            leaseExpiresAt: now + 60_000,
            updatedAt: now,
            claims: [{ at: now, note: 'held', path: processCwd }],
          },
        ],
        legacyFingerprints: {},
        legacyAdoptions: [],
        legacyReconciliations: [],
      }),
    )

    t.mock.method(os, 'homedir', () => tempHome)
    t.mock.method(process, 'kill', (pid: number, signal?: string | number) => {
      assert.equal(signal, 0)
      if (pid === 3001) {
        return true
      }
      const err = new Error('ESRCH') as NodeJS.ErrnoException
      err.code = 'ESRCH'
      throw err
    })

    const fffBin = path.join(
      tempHome,
      '.vowen',
      '_vowen',
      'rack',
      'fff',
      '1.0.0',
      'fff-mcp',
    )
    const psOutput = [
      makePsRow({ pid: 101, rssKb: 100, command: fffBin }),
      makePsRow({ pid: 102, rssKb: 300 }),
      makePsRow({ pid: 103, rssKb: 300 }),
      makePsRow({ pid: 104, rssKb: 900, command: '/usr/bin/other' }),
    ].join('\n')

    const lsofOutput = [
      'p102',
      'fcwd',
      'tDIR',
      `n${processCwd}`,
      'f0',
      'tCHR',
      'n/dev/null',
      'f1',
      'tCHR',
      'n/dev/null',
      'f2',
      'tCHR',
      'n/dev/null',
    ].join('\n')

    mockState.spawnHandler = command => {
      if (command === 'ps') {
        return { signal: null, status: 0, stdout: psOutput }
      }
      if (command === 'lsof') {
        return { signal: null, status: 0, stdout: lsofOutput }
      }
      return { signal: null, status: 1, stdout: '' }
    }

    const inventory = withEnvSync({ TMPDIR: tempTmp }, () =>
      readResourceInventory(repoRoot),
    )

    assert.equal(inventory.complete, true)
    assert.deepEqual(inventory.errors, [])
    assert.equal(inventory.activeRunsOk, true)
    assert.deepEqual([...inventory.activeRuns], [3001])
    assert.equal(inventory.claims.ok, true)
    assert.deepEqual(inventory.claims.paths, [processCwd])
    assert.equal(inventory.processes.length, 4)
    assert.equal(
      inventory.processes.find(entry => entry.pid === 102)?.cwd,
      processCwd,
    )
    assert.equal(
      inventory.processes.find(entry => entry.pid === 101)?.cwd,
      undefined,
    )
    assert.equal(inventory.descriptors.get(102)?.ok, true)
    assert.deepEqual(mockState.hostSampleCalls, [{ timeoutMs: 1000 }])
    assert.equal(mockState.spawnCalls[0]?.command, 'ps')
    assert.equal(mockState.spawnCalls[1]?.command, 'lsof')
    assert.deepEqual(mockState.spawnCalls[1]?.args, [
      '-a',
      '-p',
      '102,103,101',
      '-F',
      'pftn',
    ])
  })

  it('batches lsof probes, handles lsof/active-run failures, and stops at deadline', t => {
    resetMocks()
    const tempRoot = realpathSync(
      mkdtempSync(path.join(os.tmpdir(), 'vowen-inv-batch-')),
    )
    t.after(() => rmSync(tempRoot, { recursive: true, force: true }))

    const tempHome = path.join(tempRoot, 'home')
    const tempTmp = path.join(tempRoot, 'tmp')
    const repoRoot = path.join(tempRoot, 'repo')
    mkdirSync(tempHome, { recursive: true })
    mkdirSync(tempTmp, { recursive: true })
    mkdirSync(repoRoot, { recursive: true })

    // Missing active-runs dir returns ok: true, empty set
    t.mock.method(os, 'homedir', () => tempHome)

    const candidateRows = Array.from(
      { length: MAX_RESOURCE_PROBE_COUNT + 2 },
      (_, index) => makePsRow({ pid: 200 + index, rssKb: 100 }),
    ).join('\n')

    let nowMs = 10_000
    t.mock.method(Date, 'now', () => nowMs)

    let lsofCallCount = 0
    mockState.spawnHandler = command => {
      if (command === 'ps') {
        return {
          signal: null,
          status: 0,
          stdout: `${candidateRows}\nbad row\n`,
        }
      }
      lsofCallCount += 1
      if (lsofCallCount === 1) {
        return { signal: null, status: 1, stdout: '' }
      }
      nowMs = 10_500
      return { signal: null, status: 0, stdout: 'p249\nfcwd\ntDIR\nn/repo\n' }
    }

    const first = withEnvSync({ TMPDIR: tempTmp }, () =>
      readResourceInventory(repoRoot, { deadline: 10_400 }),
    )
    assert.equal(lsofCallCount, 2)
    assert.equal(first.complete, false)
    assert.equal(first.activeRunsOk, true)
    assert.deepEqual(first.errors, [
      'descriptor probe unavailable (exit status 1)',
      'process table contained 1 malformed rows',
    ])
    assert.deepEqual(mockState.hostSampleCalls, [{ timeoutMs: 1 }])

    // Now test deadline already reached before second batch and active-runs EPERM
    resetMocks()
    nowMs = 20_000
    const runsDir = activeRunsPath(tempHome)
    mkdirSync(runsDir, { recursive: true })
    writeFileSync(path.join(runsDir, '4001'), '')
    t.mock.method(process, 'kill', () => {
      const err = new Error('EPERM') as NodeJS.ErrnoException
      err.code = 'EPERM'
      throw err
    })

    let batchCalls = 0
    mockState.spawnHandler = command => {
      if (command === 'ps') {
        return { signal: null, status: 0, stdout: candidateRows }
      }
      batchCalls += 1
      nowMs = 20_500
      return { signal: null, status: 0, stdout: '' }
    }

    const second = withEnvSync({ TMPDIR: tempTmp }, () =>
      readResourceInventory(repoRoot, { deadline: 20_200 }),
    )
    assert.equal(batchCalls, 1)
    assert.equal(second.activeRunsOk, false)
    assert.equal(second.complete, false)
    assert.deepEqual(second.errors, ['active runs unavailable'])
  })

  it('reports all readCommand failure modes, active-runs fs errors, and capped process tables', t => {
    resetMocks()
    const tempRoot = realpathSync(
      mkdtempSync(path.join(os.tmpdir(), 'vowen-inv-err-')),
    )
    t.after(() => rmSync(tempRoot, { recursive: true, force: true }))

    const tempHome = path.join(tempRoot, 'home')
    const tempTmp = path.join(tempRoot, 'tmp')
    const repoRoot = path.join(tempRoot, 'repo')
    mkdirSync(path.dirname(activeRunsPath(tempHome)), { recursive: true })
    // Place a regular file at activeRunsPath so readdirSync throws ENOTDIR
    writeFileSync(activeRunsPath(tempHome), 'not-a-dir')
    mkdirSync(tempTmp, { recursive: true })
    mkdirSync(repoRoot, { recursive: true })
    t.mock.method(os, 'homedir', () => tempHome)

    const failures: Array<{ expected: string; result: SpawnMockResult }> = [
      {
        expected: 'process table unavailable (spawn error ENOENT)',
        result: {
          error: Object.assign(new Error('missing'), { code: 'ENOENT' }),
        },
      },
      {
        expected: 'process table unavailable (spawn error)',
        result: { error: new Error('plain error') },
      },
      {
        expected: 'process table unavailable (terminated by SIGTERM)',
        result: { signal: 'SIGTERM', status: null },
      },
      {
        expected: 'process table unavailable (stdout unavailable)',
        result: { status: 0, stdout: Buffer.from('not-string') },
      },
    ]

    for (const entry of failures) {
      resetMocks()
      mockState.spawnHandler = () => entry.result
      const inv = withEnvSync({ TMPDIR: tempTmp }, () =>
        readResourceInventory(repoRoot),
      )
      assert.equal(inv.complete, false)
      assert.equal(inv.activeRunsOk, false)
      assert.deepEqual(inv.errors, [entry.expected, 'active runs unavailable'])
    }

    // Verify slicing at MAX_RESOURCE_PROCESS_COUNT marks inventory incomplete
    resetMocks()
    const oversizedTable = Array.from(
      { length: MAX_RESOURCE_PROCESS_COUNT + 1 },
      (_, index) =>
        makePsRow({
          command: '/usr/bin/other',
          pid: 1000 + index,
          rssKb: 10,
        }),
    ).join('\n')
    mockState.spawnHandler = () => ({ status: 0, stdout: oversizedTable })
    const capped = withEnvSync({ TMPDIR: tempTmp }, () =>
      readResourceInventory(repoRoot),
    )
    assert.equal(capped.processes.length, MAX_RESOURCE_PROCESS_COUNT)
    assert.equal(capped.complete, false)
  })
})
