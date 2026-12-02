import assert from 'node:assert/strict'
import test from 'node:test'

import {
  HIGH_RESOURCE_DESCRIPTOR_COUNT,
  MAX_RESOURCE_CONSUMER_REPORT_COUNT,
  MAX_RESOURCE_PROBE_COUNT,
  MAX_RESOURCE_PROCESS_COUNT,
  MAX_RESOURCE_SWEEP_BUDGET_MS,
  MIN_RESOURCE_ORPHAN_AGE_MS,
} from '../../../../.vowen/scripts/process/resource-types.mts'

import type {
  ResourceClaims,
  ResourceDescriptorProbe,
  ResourceInventory,
  ResourceProcess,
  ResourceProcessReport,
  ResourceProtectedReport,
  ResourceRole,
  ResourceSweepDependencies,
  ResourceSweepOptions,
  ResourceSweepParseResult,
  ResourceSweepReport,
} from '../../../../.vowen/scripts/process/resource-types.mts'

test('resource-types exports expected numeric limits', () => {
  assert.equal(MAX_RESOURCE_PROBE_COUNT, 48)
  assert.equal(MAX_RESOURCE_PROCESS_COUNT, 4096)
  assert.equal(MAX_RESOURCE_CONSUMER_REPORT_COUNT, 10)
  assert.equal(HIGH_RESOURCE_DESCRIPTOR_COUNT, 256)
  assert.equal(MIN_RESOURCE_ORPHAN_AGE_MS, 30 * 60 * 1000)
  assert.equal(MAX_RESOURCE_SWEEP_BUDGET_MS, 60_000)
})

test('resource-types interfaces and union types are assignable', () => {
  const role: ResourceRole = 'chrome-devtools-mcp'
  const proc: ResourceProcess = {
    ageMs: MIN_RESOURCE_ORPHAN_AGE_MS,
    command: 'node main.js',
    pid: 100,
    ppid: 1,
    rssKb: 1024,
    startId: 'Mon Nov 20 00:00:00 2026',
    state: 'S',
    tty: '?',
    uid: 501,
  }
  const probe: ResourceDescriptorProbe = {
    alternateTransportDisconnected: true,
    input: 'disconnected',
    openFileCount: 8,
    ok: true,
    outputDisconnected: true,
  }
  const claims: ResourceClaims = { ok: true, paths: ['/tmp/repo'] }
  const inventory: ResourceInventory = {
    activeRuns: new Set([200]),
    activeRunsOk: true,
    claims,
    complete: true,
    descriptors: new Map([[100, probe]]),
    errors: [],
    host: {
      platform: 'darwin',
      pressure: 'normal',
      sampledAt: 1,
      sensors: [],
    },
    processes: [proc],
    uid: 501,
  }
  const procReport: ResourceProcessReport = {
    executable: 'node',
    openFileCount: 8,
    pid: 100,
    role,
    rssKb: 1024,
    startId: proc.startId,
  }
  const protectedReport: ResourceProtectedReport = {
    ...procReport,
    reason: 'active run owns process tree',
  }
  const sweepReport: ResourceSweepReport = {
    candidate: [procReport],
    duplicate: [{ count: 2, role }],
    errors: [],
    exited: [],
    highDescriptorConsumers: [],
    host: inventory.host,
    largestConsumers: [procReport],
    polls: 0,
    protected: [protectedReport],
    protectedWaitExpired: false,
    sampledRssKb: 1024,
    selected: [procReport],
    signalled: [{ pid: 100, signal: 'SIGTERM' }],
    survivors: [],
    system: [],
    timedOut: false,
    unknown: [],
    zombie: [],
  }
  const options: ResourceSweepOptions = {
    budgetMs: 5000,
    fix: false,
    repoRoot: '/tmp/repo',
  }
  const parseResult: ResourceSweepParseResult = {
    budgetMs: 5000,
    fix: false,
  }
  const deps: ResourceSweepDependencies = {
    now: () => 0,
    readInventory: () => inventory,
    signal: () => {},
    sleep: async () => {},
  }

  assert.equal(sweepReport.candidate.length, 1)
  assert.equal(options.fix, false)
  assert.equal(parseResult.budgetMs, 5000)
  assert.equal(typeof deps.now, 'function')
})
