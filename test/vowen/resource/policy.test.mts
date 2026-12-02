import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  classifyResourceInventory,
  executableName,
  largestConsumers,
  orphanProtectionReason,
  pathContains,
  protectionReason,
  sameImmutableProcess,
} from '../../../.vowen/scripts/process/resource-policy.mts'
import {
  HIGH_RESOURCE_DESCRIPTOR_COUNT,
  MIN_RESOURCE_ORPHAN_AGE_MS,
} from '../../../.vowen/scripts/process/resource-types.mts'

import type {
  ResourceInventory,
  ResourceProcess,
} from '../../../.vowen/scripts/process/resource-types.mts'

function processEntry(
  overrides: Partial<ResourceProcess> = {},
): ResourceProcess {
  return {
    ageMs: MIN_RESOURCE_ORPHAN_AGE_MS + 1000,
    command: '/usr/bin/chrome-devtools-mcp --serve',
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

function inventory(
  overrides: Partial<ResourceInventory> = {},
): ResourceInventory {
  const entry = processEntry()
  return {
    activeRuns: new Set(),
    activeRunsOk: true,
    claims: { ok: true, paths: [] },
    complete: true,
    descriptors: new Map([
      [
        entry.pid,
        {
          alternateTransportDisconnected: true,
          input: 'disconnected',
          openFileCount: 3,
          ok: true,
          outputDisconnected: true,
        },
      ],
    ]),
    errors: [],
    host: {
      availableBytes: 1_000_000,
      totalBytes: 2_000_000,
      pressure: 'normal',
    } as never,
    processes: [entry],
    uid: 501,
    ...overrides,
  }
}

describe('resource policy', () => {
  it('normalizes safe executable names and rejects unsafe names', () => {
    assert.equal(executableName(' /usr/bin/node --version '), 'node')
    assert.equal(executableName('bad/name'), 'name')
    assert.equal(executableName('a'.repeat(65)), 'unknown')
  })

  it('checks paths by directory boundary', () => {
    assert.equal(pathContains('/repo', '/repo/worktree'), true)
    assert.equal(pathContains('/repo', '/repo'), true)
    assert.equal(pathContains('/repo', '/repository'), false)
  })

  it('protects non-orphans, attached terminals, and young processes', () => {
    assert.equal(
      orphanProtectionReason(processEntry({ ppid: 2 })),
      'not reparented to init',
    )
    assert.equal(
      orphanProtectionReason(processEntry({ tty: 'ttys001' })),
      'has controlling terminal',
    )
    assert.equal(
      orphanProtectionReason(
        processEntry({ ageMs: MIN_RESOURCE_ORPHAN_AGE_MS - 1 }),
      ),
      'below conservative orphan age',
    )
    assert.equal(orphanProtectionReason(processEntry()), undefined)
  })

  it('reports each missing safety prerequisite', () => {
    const entry = processEntry()
    assert.equal(
      protectionReason(entry, inventory({ activeRunsOk: false })),
      'active runs unavailable',
    )
    assert.equal(
      protectionReason(entry, inventory({ claims: { ok: false, paths: [] } })),
      'claims unavailable',
    )
    assert.equal(
      protectionReason(entry, inventory({ complete: false })),
      'process inventory incomplete',
    )
    const noCwd = processEntry({ cwd: undefined })
    assert.equal(
      protectionReason(noCwd, inventory({ processes: [noCwd] })),
      'cwd unavailable',
    )
    assert.equal(
      protectionReason(entry, inventory({ descriptors: new Map() })),
      'stdio transport is not proven disconnected',
    )
  })

  it('protects active process trees and overlapping claims', () => {
    const parent = processEntry({ pid: 10, ppid: 1 })
    const child = processEntry({ pid: 20, ppid: 10 })
    const active = inventory({
      activeRuns: new Set([10]),
      processes: [parent, child],
    })
    assert.equal(
      protectionReason(child, active),
      'active run owns process tree',
    )

    const claimed = inventory({ claims: { ok: true, paths: ['/repo'] } })
    assert.equal(
      protectionReason(processEntry(), claimed),
      'active claim overlaps cwd',
    )
  })

  it('keeps immutable process identity strict', () => {
    const first = processEntry()
    assert.equal(sameImmutableProcess(first, { ...first }), true)
    assert.equal(
      sameImmutableProcess(first, { ...first, pid: first.pid + 1 }),
      false,
    )
    assert.equal(
      sameImmutableProcess(first, { ...first, uid: first.uid + 1 }),
      false,
    )
    assert.equal(
      sameImmutableProcess(first, { ...first, startId: 'other' }),
      false,
    )
    assert.equal(
      sameImmutableProcess(first, { ...first, command: 'other' }),
      false,
    )
  })

  it('sorts the largest consumers and emits a candidate only when safe', () => {
    const command =
      '/usr/bin/node /opt/node_modules/chrome-devtools-mcp/main.js'
    const small = processEntry({ pid: 21, rssKb: 50, command })
    const large = processEntry({ pid: 22, rssKb: 500, command })
    const current = inventory({
      descriptors: new Map(
        [21, 22].map(pid => [
          pid,
          {
            alternateTransportDisconnected: true,
            input: 'disconnected' as const,
            openFileCount: 3,
            ok: true,
            outputDisconnected: true,
          },
        ]),
      ),
      processes: [small, large],
    })
    assert.deepEqual(
      largestConsumers(current.processes).map(item => item.pid),
      [22, 21],
    )

    const report = classifyResourceInventory(current)
    assert.deepEqual(
      report.candidate.map(item => item.pid),
      [21, 22],
    )
    assert.deepEqual(
      report.duplicate.map(({ count, role }) => ({ count, role })),
      [{ count: 2, role: 'chrome-devtools-mcp' }],
    )
    assert.equal(report.sampledRssKb, 550)
  })

  it('separates zombies, system, unknown, and high descriptor consumers', () => {
    const command =
      '/usr/bin/node /opt/node_modules/chrome-devtools-mcp/main.js'
    const zombie = processEntry({ pid: 1, state: 'Z', command })
    const system = processEntry({ pid: 2, uid: 0 })
    const unknown = processEntry({ pid: 3, command: '/usr/bin/other' })
    const heavy = processEntry({ pid: 4, command })
    const descriptors = new Map([
      [
        zombie.pid,
        {
          ok: true,
          input: 'disconnected',
          outputDisconnected: true,
          alternateTransportDisconnected: true,
        },
      ],
      [
        system.pid,
        {
          ok: true,
          input: 'disconnected',
          outputDisconnected: true,
          alternateTransportDisconnected: true,
        },
      ],
      [
        unknown.pid,
        {
          ok: true,
          input: 'disconnected',
          outputDisconnected: true,
          alternateTransportDisconnected: true,
        },
      ],
      [
        heavy.pid,
        {
          ok: true,
          input: 'disconnected',
          outputDisconnected: true,
          alternateTransportDisconnected: true,
          openFileCount: HIGH_RESOURCE_DESCRIPTOR_COUNT,
        },
      ],
    ]) as never
    const report = classifyResourceInventory(
      inventory({ processes: [zombie, system, unknown, heavy], descriptors }),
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
    assert.deepEqual(
      report.highDescriptorConsumers.map(item => item.pid),
      [4],
    )
  })
})
