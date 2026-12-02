import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { HostMemorySnapshot } from '../../../../.vowen/scripts/process/memory/host.mts'
import {
  classifyResourceInventory,
  descriptorProtectionReason,
  emptyReport,
  executableName,
  inventoryProtectionReason,
  largestConsumers,
  orphanProtectionReason,
  pathContains,
  processIsClaimed,
  protectedByActiveRun,
  protectionReason,
  reportProcess,
  sameImmutableProcess,
} from '../../../../.vowen/scripts/process/resource-policy.mts'
import {
  HIGH_RESOURCE_DESCRIPTOR_COUNT,
  MAX_RESOURCE_CONSUMER_REPORT_COUNT,
  MAX_RESOURCE_PROCESS_COUNT,
  MIN_RESOURCE_ORPHAN_AGE_MS,
} from '../../../../.vowen/scripts/process/resource-types.mts'
import type {
  ResourceDescriptorProbe,
  ResourceInventory,
  ResourceProcess,
} from '../../../../.vowen/scripts/process/resource-types.mts'

const CHROME_CMD = '/usr/bin/node /opt/node_modules/chrome-devtools-mcp/main.js'
const FIXTURE_CMD =
  '/usr/bin/node /repo/vowen-cli-single-package/test/unit/core/firewall/child-fixture.mts'

function makeHostSnapshot(): HostMemorySnapshot {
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

function makeProcess(
  overrides: Partial<ResourceProcess> = {},
): ResourceProcess {
  return {
    ageMs: MIN_RESOURCE_ORPHAN_AGE_MS + 1000,
    command: CHROME_CMD,
    cwd: '/repo/worktree',
    pid: 20,
    ppid: 1,
    rssKb: 100,
    startId: 'Mon Nov 16 10:00:00 2026',
    state: 'S',
    tty: '-',
    uid: 501,
    ...overrides,
  }
}

function makeDescriptor(
  overrides: Partial<ResourceDescriptorProbe> = {},
): ResourceDescriptorProbe {
  return {
    alternateTransportDisconnected: true,
    input: 'disconnected',
    ok: true,
    openFileCount: 3,
    outputDisconnected: true,
    ...overrides,
  }
}

function makeInventory(
  overrides: Partial<ResourceInventory> = {},
): ResourceInventory {
  const entry = makeProcess()
  return {
    activeRuns: new Set(),
    activeRunsOk: true,
    claims: { ok: true, paths: [] },
    complete: true,
    descriptors: new Map([[entry.pid, makeDescriptor()]]),
    errors: [],
    host: makeHostSnapshot(),
    processes: [entry],
    uid: 501,
    ...overrides,
  }
}

describe('resource policy helpers', () => {
  it('normalizes safe executable names and falls back to unknown', () => {
    assert.equal(executableName(' /usr/bin/node --version '), 'node')
    assert.equal(executableName('bad/name+1.0_a-b'), 'name+1.0_a-b')
    assert.equal(executableName('   '), 'unknown')
    assert.equal(executableName('bad@name'), 'unknown')
    assert.equal(executableName('a'.repeat(65)), 'unknown')
  })

  it('checks directory containment on exact and nested boundaries', () => {
    assert.equal(pathContains('/repo', '/repo'), true)
    assert.equal(pathContains('/repo', '/repo/worktree'), true)
    assert.equal(pathContains('/repo', '/repository'), false)
  })

  it('checks descriptor disconnection prerequisites', () => {
    const entry = makeProcess()
    assert.equal(
      descriptorProtectionReason(
        entry,
        makeInventory({ descriptors: new Map() }),
      ),
      'stdio transport is not proven disconnected',
    )
    assert.equal(
      descriptorProtectionReason(
        entry,
        makeInventory({
          descriptors: new Map([[entry.pid, makeDescriptor({ ok: false })]]),
        }),
      ),
      'stdio transport is not proven disconnected',
    )
    assert.equal(
      descriptorProtectionReason(
        entry,
        makeInventory({
          descriptors: new Map([
            [entry.pid, makeDescriptor({ input: 'connected' })],
          ]),
        }),
      ),
      'stdio transport is not proven disconnected',
    )
    assert.equal(
      descriptorProtectionReason(
        entry,
        makeInventory({
          descriptors: new Map([
            [entry.pid, makeDescriptor({ outputDisconnected: false })],
          ]),
        }),
      ),
      'stdio transport is not proven disconnected',
    )
    assert.equal(
      descriptorProtectionReason(
        entry,
        makeInventory({
          descriptors: new Map([
            [
              entry.pid,
              makeDescriptor({ alternateTransportDisconnected: false }),
            ],
          ]),
        }),
      ),
      'stdio transport is not proven disconnected',
    )
    assert.equal(descriptorProtectionReason(entry, makeInventory()), undefined)
  })

  it('checks orphan criteria across ppid, tty, and minimum age', () => {
    assert.equal(
      orphanProtectionReason(makeProcess({ ppid: 2 })),
      'not reparented to init',
    )
    assert.equal(
      orphanProtectionReason(makeProcess({ tty: 'ttys001' })),
      'has controlling terminal',
    )
    assert.equal(
      orphanProtectionReason(
        makeProcess({ ageMs: MIN_RESOURCE_ORPHAN_AGE_MS - 1 }),
      ),
      'below conservative orphan age',
    )
    for (const tty of ['-', '?', '??']) {
      assert.equal(orphanProtectionReason(makeProcess({ tty })), undefined)
    }
  })

  it('checks process claim overlap in both directions and when cwd is absent', () => {
    assert.equal(
      processIsClaimed(makeProcess({ cwd: undefined }), makeInventory()),
      false,
    )
    assert.equal(
      processIsClaimed(
        makeProcess({ cwd: '/repo/worktree/sub' }),
        makeInventory({ claims: { ok: true, paths: ['/repo/worktree'] } }),
      ),
      true,
    )
    assert.equal(
      processIsClaimed(
        makeProcess({ cwd: '/repo' }),
        makeInventory({ claims: { ok: true, paths: ['/repo/worktree'] } }),
      ),
      true,
    )
    assert.equal(
      processIsClaimed(
        makeProcess({ cwd: '/other' }),
        makeInventory({ claims: { ok: true, paths: ['/repo/worktree'] } }),
      ),
      false,
    )
  })

  it('protects active run processes, their descendants, and their ancestors', () => {
    const ancestor = makeProcess({ pid: 10, ppid: 1 })
    const activeRun = makeProcess({ pid: 20, ppid: 10 })
    const child = makeProcess({ pid: 30, ppid: 20 })
    const unrelated = makeProcess({ pid: 40, ppid: 1 })

    assert.equal(
      protectedByActiveRun(activeRun, makeInventory({ activeRuns: new Set() })),
      false,
    )

    const inv = makeInventory({
      activeRuns: new Set([20]),
      processes: [ancestor, activeRun, child, unrelated],
    })
    assert.equal(protectedByActiveRun(activeRun, inv), true)
    assert.equal(protectedByActiveRun(child, inv), true)
    assert.equal(protectedByActiveRun(ancestor, inv), true)
    assert.equal(protectedByActiveRun(unrelated, inv), false)
  })

  it('evaluates inventory and combined protection reasons in priority order', () => {
    const entry = makeProcess()
    assert.equal(
      inventoryProtectionReason(entry, makeInventory({ activeRunsOk: false })),
      'active runs unavailable',
    )
    assert.equal(
      inventoryProtectionReason(
        entry,
        makeInventory({ claims: { ok: false, paths: [] } }),
      ),
      'claims unavailable',
    )
    assert.equal(
      inventoryProtectionReason(entry, makeInventory({ complete: false })),
      'process inventory incomplete',
    )
    assert.equal(
      inventoryProtectionReason(
        makeProcess({ cwd: undefined }),
        makeInventory(),
      ),
      'cwd unavailable',
    )
    assert.equal(
      inventoryProtectionReason(
        entry,
        makeInventory({ activeRuns: new Set([entry.pid]) }),
      ),
      'active run owns process tree',
    )
    assert.equal(
      inventoryProtectionReason(
        entry,
        makeInventory({ claims: { ok: true, paths: ['/repo'] } }),
      ),
      'active claim overlaps cwd',
    )
    assert.equal(inventoryProtectionReason(entry, makeInventory()), undefined)

    assert.equal(protectionReason(entry, makeInventory()), undefined)
    assert.equal(
      protectionReason(makeProcess({ ppid: 5 }), makeInventory()),
      'not reparented to init',
    )
    assert.equal(
      protectionReason(entry, makeInventory({ descriptors: new Map() })),
      'stdio transport is not proven disconnected',
    )
  })

  it('formats process reports and empty sweep reports', () => {
    const proc = makeProcess({ pid: 77, rssKb: 250 })
    assert.deepEqual(reportProcess(proc, 'chrome-devtools-mcp'), {
      executable: 'node',
      pid: 77,
      role: 'chrome-devtools-mcp',
      rssKb: 250,
      startId: proc.startId,
    })
    assert.deepEqual(reportProcess(proc, 'chrome-devtools-mcp', 42), {
      executable: 'node',
      openFileCount: 42,
      pid: 77,
      role: 'chrome-devtools-mcp',
      rssKb: 250,
      startId: proc.startId,
    })

    const inv = makeInventory({
      errors: ['sample warning'],
      processes: [proc, makeProcess({ pid: 78, rssKb: 150 })],
    })
    const empty = emptyReport(inv)
    assert.deepEqual(empty.errors, ['sample warning'])
    assert.equal(empty.sampledRssKb, 400)
    assert.equal(empty.timedOut, false)
    assert.deepEqual(
      empty.largestConsumers.map(item => item.pid),
      [77, 78],
    )
  })

  it('sorts largest consumers with rssKb descending and pid ascending, capped at max count', () => {
    const processes = Array.from(
      { length: MAX_RESOURCE_CONSUMER_REPORT_COUNT + 3 },
      (_, index) =>
        makeProcess({
          pid: 100 - index,
          rssKb: index < 2 ? 500 : index * 10,
        }),
    )
    const top = largestConsumers(processes)
    assert.equal(top.length, MAX_RESOURCE_CONSUMER_REPORT_COUNT)
    assert.equal(top[0]?.pid, 99)
    assert.equal(top[1]?.pid, 100)
  })

  it('compares immutable process identity strictly', () => {
    const base = makeProcess()
    assert.equal(sameImmutableProcess(base, { ...base }), true)
    assert.equal(
      sameImmutableProcess(base, { ...base, pid: base.pid + 1 }),
      false,
    )
    assert.equal(
      sameImmutableProcess(base, { ...base, uid: base.uid + 1 }),
      false,
    )
    assert.equal(
      sameImmutableProcess(base, { ...base, startId: 'other' }),
      false,
    )
    assert.equal(
      sameImmutableProcess(base, { ...base, command: 'other' }),
      false,
    )
  })

  it('classifies zombies, system, unknown, protected, candidates, high descriptors, and duplicates', () => {
    const zombie = makeProcess({ pid: 1, state: 'Z+' })
    const system = makeProcess({ pid: 2, uid: 0 })
    const unknown = makeProcess({ pid: 3, command: '/usr/bin/other' })
    const protectedProc = makeProcess({
      pid: 4,
      ppid: 99,
      command: FIXTURE_CMD,
      rssKb: 200,
    })
    const candidateOne = makeProcess({
      pid: 5,
      command: CHROME_CMD,
      rssKb: 300,
    })
    const candidateTwo = makeProcess({
      pid: 6,
      command: CHROME_CMD,
      rssKb: 400,
    })

    const descriptors = new Map<number, ResourceDescriptorProbe>([
      [
        protectedProc.pid,
        makeDescriptor({ openFileCount: HIGH_RESOURCE_DESCRIPTOR_COUNT }),
      ],
      [candidateOne.pid, makeDescriptor({ openFileCount: 10 })],
      [candidateTwo.pid, makeDescriptor({ openFileCount: 12 })],
    ])

    const report = classifyResourceInventory(
      makeInventory({
        descriptors,
        processes: [
          zombie,
          system,
          unknown,
          protectedProc,
          candidateOne,
          candidateTwo,
        ],
      }),
    )

    assert.deepEqual(
      report.zombie.map(item => item.pid),
      [1],
    )
    assert.deepEqual(
      report.system.map(item => item.pid),
      [2],
    )
    assert.deepEqual(
      report.unknown.map(item => item.pid),
      [3],
    )
    assert.deepEqual(report.protected, [
      {
        executable: 'node',
        pid: 4,
        reason: 'not reparented to init',
        role: 'firewall-child-fixture',
        rssKb: 200,
        startId: protectedProc.startId,
      },
    ])
    assert.deepEqual(
      report.candidate.map(item => item.pid),
      [5, 6],
    )
    assert.deepEqual(
      report.highDescriptorConsumers.map(item => ({
        openFileCount: item.openFileCount,
        pid: item.pid,
      })),
      [{ openFileCount: HIGH_RESOURCE_DESCRIPTOR_COUNT, pid: 4 }],
    )
    assert.deepEqual(
      report.duplicate.map(({ count, role }) => ({ count, role })),
      [{ count: 2, role: 'chrome-devtools-mcp' }],
    )

    // Verify classification caps at MAX_RESOURCE_PROCESS_COUNT
    const oversized = Array.from(
      { length: MAX_RESOURCE_PROCESS_COUNT + 5 },
      (_, index) =>
        makeProcess({ pid: 100 + index, command: '/usr/bin/other', rssKb: 1 }),
    )
    const cappedReport = classifyResourceInventory(
      makeInventory({ descriptors: new Map(), processes: oversized }),
    )
    assert.equal(cappedReport.unknown.length, MAX_RESOURCE_PROCESS_COUNT)
  })
})
