import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import type {
  AdvisoryRow,
  PlannedRow,
} from '../../../../.vowen/scripts/lockstep/auto-bump.mts'
import type {
  Manifest,
  Report,
} from '../../../../.vowen/scripts/lockstep/types.mts'

type SpawnMock = (
  command: string,
  args: readonly string[],
  options?: Record<string, unknown>,
) => Promise<{
  code?: number | null
  exitCode?: number | null
  signal?: NodeJS.Signals | null
  stdout?: unknown
  stderr?: unknown
}>

interface ChainMockState {
  spawn: SpawnMock
  readManifest: (manifestPath: string) => Partial<Manifest>
  planFromReport: (
    reports: readonly Report[],
    tags: Record<string, readonly string[]>,
  ) => { auto: PlannedRow[]; advisory: AdvisoryRow[] }
  applyBump: (config: Record<string, unknown>) => { state: string }
  vendoringEnrolled: () => boolean
  vendorActionsCheck: () => number
  infoLogs: string[]
  warnLogs: string[]
}

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'wu-deterministic-chain-'))
const MOCK_KEY = Symbol.for('vowen.test.deterministicChain.mocks')
const globals = globalThis as Record<PropertyKey, unknown>

const state: ChainMockState = {
  applyBump: () => ({ state: 'bumped' }),
  infoLogs: [],
  planFromReport: () => ({ advisory: [], auto: [] }),
  readManifest: () => ({ upstreams: {} }),
  spawn: async () => ({ code: 0, stdout: '' }),
  vendorActionsCheck: () => 0,
  vendoringEnrolled: () => false,
  warnLogs: [],
}
globals[MOCK_KEY] = state

const realPathsUrl = new URL(
  '../../../../.vowen/scripts/paths.mts',
  import.meta.url,
).href

const mockModules: Record<string, string> = {
  'mock:dc-auto-bump': `
    const s = globalThis[Symbol.for('vowen.test.deterministicChain.mocks')]
    export function planFromReport(reports, tags) {
      return s.planFromReport(reports, tags)
    }
    export function applyBump(cfg) {
      return s.applyBump(cfg)
    }
  `,
  'mock:dc-logger': `
    const s = globalThis[Symbol.for('vowen.test.deterministicChain.mocks')]
    export function getDefaultLogger() {
      return {
        info: msg => s.infoLogs.push(msg),
        warn: msg => s.warnLogs.push(msg),
      }
    }
  `,
  'mock:dc-manifest': `
    const s = globalThis[Symbol.for('vowen.test.deterministicChain.mocks')]
    export function readManifest(manifestPath) {
      return s.readManifest(manifestPath)
    }
  `,
  'mock:dc-paths': `
    export { lockstepManifestCandidates } from ${JSON.stringify(realPathsUrl)}
    export const REPO_ROOT = ${JSON.stringify(tmpRoot)}
  `,
  'mock:dc-process': `
    const s = globalThis[Symbol.for('vowen.test.deterministicChain.mocks')]
    export async function spawn(cmd, args = [], opts = {}) {
      return await s.spawn(cmd, args, opts)
    }
  `,
  'mock:dc-vendor-actions': `
    const s = globalThis[Symbol.for('vowen.test.deterministicChain.mocks')]
    export function vendoringEnrolled() {
      return s.vendoringEnrolled()
    }
    export function runCheck() {
      return s.vendorActionsCheck()
    }
  `,
}

const specifierMap: Record<string, string> = {
  '../lockstep/auto-bump.mts': 'mock:dc-auto-bump',
  '../lockstep/manifest.mts': 'mock:dc-manifest',
  '../logger/default.mts': 'mock:dc-logger',
  '../paths.mts': 'mock:dc-paths',
  '../vendor-actions.mts': 'mock:dc-vendor-actions',
  './process.mts': 'mock:dc-process',
}

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url in mockModules) {
      return {
        format: 'module',
        shortCircuit: true,
        source: mockModules[url]!,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/weekly-update/deterministic-chain.mts',
      )
    ) {
      const mapped = specifierMap[specifier]
      if (mapped) {
        return { shortCircuit: true, url: mapped }
      }
    }
    return nextResolve(specifier, context)
  },
})

test.after(() => {
  hooks.deregister()
  delete globals[MOCK_KEY]
  rmSync(tmpRoot, { force: true, recursive: true })
})

const {
  bumpLockstep,
  bumpNpmDeps,
  checkVendoredActionPins,
  fetchUpstreamTags,
  noteSubmoduleRemainder,
  parseLockstepReport,
  resolveLockstepManifestPath,
  resolveUpdateScript,
  runDeterministicChain,
  syncGhAwActionPins,
  syncPackageManagerPins,
  tagsByUpstream,
} =
  await import('../../../../.vowen/scripts/weekly-update/deterministic-chain.mts')

function resetState(t: test.TestContext): void {
  rmSync(tmpRoot, { force: true, recursive: true })
  mkdirSync(tmpRoot, { recursive: true })
  state.spawn = async () => ({ code: 0, stdout: '' })
  state.readManifest = () => ({ upstreams: {} })
  state.planFromReport = () => ({ advisory: [], auto: [] })
  state.applyBump = () => ({ state: 'bumped' })
  state.vendoringEnrolled = () => false
  state.vendorActionsCheck = () => 0
  state.infoLogs = []
  state.warnLogs = []
  t.after(() => {
    rmSync(tmpRoot, { force: true, recursive: true })
  })
}

function writeRepoFile(relPath: string, content = ''): string {
  const fullPath = path.join(tmpRoot, relPath)
  mkdirSync(path.dirname(fullPath), { recursive: true })
  writeFileSync(fullPath, content, 'utf8')
  return fullPath
}

test('resolveLockstepManifestPath and resolveUpdateScript respect precedence', t => {
  resetState(t)

  assert.equal(resolveLockstepManifestPath(tmpRoot), undefined)
  const segregated = writeRepoFile('.config/repo/lockstep.json', '{}')
  assert.equal(resolveLockstepManifestPath(tmpRoot), segregated)
  const rootManifest = writeRepoFile('lockstep.json', '{}')
  assert.equal(resolveLockstepManifestPath(tmpRoot), rootManifest)

  assert.equal(
    resolveUpdateScript(tmpRoot),
    path.join(tmpRoot, 'scripts', 'vowen', 'update.mts'),
  )
  const overlay = writeRepoFile('scripts/repo/update.mts', '')
  assert.equal(resolveUpdateScript(tmpRoot), overlay)
})

test('parseLockstepReport handles missing braces, invalid JSON, and valid JSON after noise', () => {
  assert.equal(parseLockstepReport('no json here'), undefined)
  assert.equal(parseLockstepReport('prefix {not valid json'), undefined)
  const reports = [{ id: 'row-1', kind: 'version-pin', severity: 'drift' }]
  assert.deepEqual(
    parseLockstepReport(`banner\n${JSON.stringify({ reports })}`),
    reports,
  )
})

test('fetchUpstreamTags and tagsByUpstream handle missing dirs, git tag failures, and filtering', async t => {
  resetState(t)

  assert.deepEqual(await fetchUpstreamTags('sub/missing'), [])

  mkdirSync(path.join(tmpRoot, 'sub', 'ok'), { recursive: true })
  state.spawn = async (_cmd, args) => {
    if (args.includes('fetch')) {
      return { code: 0 }
    }
    return { code: 0, stdout: '  v1.0.0 \n\nv1.1.0\r\n  \n' }
  }
  assert.deepEqual(await fetchUpstreamTags('sub/ok'), ['v1.0.0', 'v1.1.0'])

  state.spawn = async (_cmd, args) => {
    if (args.includes('fetch')) {
      throw new Error('offline')
    }
    throw Object.assign(new Error('tag failed'), { stdout: 'ignored' })
  }
  assert.deepEqual(await fetchUpstreamTags('sub/ok'), [])

  // Also cover capture rejection without stdout property and resolve with undefined stdout.
  state.spawn = async (_cmd, args) => {
    if (args.includes('fetch')) {
      return { code: 0 }
    }
    return { code: 0, stdout: undefined }
  }
  assert.deepEqual(await fetchUpstreamTags('sub/ok'), [])

  state.spawn = async (_cmd, args) => {
    if (args.includes('fetch')) {
      return { code: 0 }
    }
    throw new Error('no stdout prop')
  }
  assert.deepEqual(await fetchUpstreamTags('sub/ok'), [])

  const manifestPath = writeRepoFile('lockstep.json', '{}')
  state.readManifest = () => ({
    upstreams: {
      tracked: { submodule: 'sub/ok' } as Manifest['upstreams'][string],
    },
  })
  state.spawn = async (_cmd, args) => {
    if (args.includes('tag')) {
      return { code: 0, stdout: 'v2.0.0\n' }
    }
    return { code: 0 }
  }

  const tagMap = await tagsByUpstream(manifestPath, [
    {
      area: 'a',
      id: 'ok-row',
      kind: 'version-pin',
      messages: [],
      pinned_sha: 'aaa',
      pinned_tag: 'v1.0.0',
      head_sha: 'aaa',
      drift_count: 0,
      severity: 'ok',
      upgrade_policy: 'track-latest',
      upstream: 'tracked',
    },
    {
      area: 'a',
      id: 'fork-row',
      kind: 'file-fork',
      messages: [],
      forked_at_sha: 'aaa',
      local: 'a',
      severity: 'drift',
      upstream: 'tracked',
      upstream_path: 'a',
      drift: [],
    },
    {
      area: 'a',
      id: 'no-submodule',
      kind: 'version-pin',
      messages: [],
      pinned_sha: 'aaa',
      pinned_tag: 'v1.0.0',
      head_sha: 'bbb',
      drift_count: 1,
      severity: 'drift',
      upgrade_policy: 'track-latest',
      upstream: 'unmapped',
    },
    {
      area: 'a',
      id: 'drifting',
      kind: 'version-pin',
      messages: [],
      pinned_sha: 'aaa',
      pinned_tag: 'v1.0.0',
      head_sha: 'bbb',
      drift_count: 1,
      severity: 'drift',
      upgrade_policy: 'track-latest',
      upstream: 'tracked',
    },
  ])
  assert.deepEqual(Object.keys(tagMap), ['tracked'])
  assert.deepEqual(tagMap['tracked'], ['v2.0.0'])
})

test('bumpLockstep covers skipped, unparseable, error, bumped, skipped-apply, throw-apply, and advisory branches', async t => {
  resetState(t)

  assert.deepEqual(await bumpLockstep(), {
    name: 'lockstep',
    note: 'no manifest — skipped',
    ok: true,
  })

  writeRepoFile('lockstep.json', '{}')
  state.spawn = async () => ({ code: 0, stdout: 'not json' })
  assert.deepEqual(await bumpLockstep(), {
    name: 'lockstep',
    note: 'no parseable drift report',
    ok: true,
  })

  state.spawn = async () => ({
    code: 0,
    stdout: JSON.stringify({ reports: [] }),
  })
  state.readManifest = () => {
    throw new Error('bad manifest')
  }
  assert.deepEqual(await bumpLockstep(), {
    name: 'lockstep',
    note: 'bad manifest',
    ok: false,
  })

  state.readManifest = () => ({ upstreams: {} })
  state.planFromReport = () => ({
    advisory: [{ id: 'adv-1', kind: 'file-fork', note: 'drift' }],
    auto: [
      {
        id: 'no-tag',
        pinnedTag: 'v1.0.0',
        policy: 'track-latest',
        targetTag: undefined,
        upstream: 'u1',
      },
      {
        id: 'bumped-row',
        pinnedTag: 'v1.0.0',
        policy: 'track-latest',
        targetTag: 'v1.1.0',
        upstream: 'u1',
      },
      {
        id: 'skipped-row',
        pinnedTag: 'v1.0.0',
        policy: 'track-latest',
        targetTag: 'v1.2.0',
        upstream: 'u1',
      },
      {
        id: 'throws-row',
        pinnedTag: 'v1.0.0',
        policy: 'track-latest',
        targetTag: 'v1.3.0',
        upstream: 'u1',
      },
    ],
  })
  state.applyBump = cfg => {
    if (cfg['id'] === 'bumped-row') {
      return { state: 'bumped' }
    }
    if (cfg['id'] === 'skipped-row') {
      return { state: 'skipped' }
    }
    throw new Error('checkout failed')
  }

  assert.deepEqual(await bumpLockstep(), {
    name: 'lockstep',
    note: 'bumped 1 version-pin row(s); 1 advisory row(s) left for the AI pass',
    ok: true,
  })
  assert.deepEqual(state.warnLogs, [
    '[weekly-update] lockstep bump throws-row failed: checkout failed',
  ])

  state.planFromReport = () => ({ advisory: [], auto: [] })
  assert.deepEqual(await bumpLockstep(), {
    name: 'lockstep',
    note: 'bumped 0 version-pin row(s); no advisory rows',
    ok: true,
  })
})

test('noteSubmoduleRemainder covers absent .gitmodules, non-lockstep submodules, and lockstep-covered submodules', t => {
  resetState(t)

  assert.deepEqual(noteSubmoduleRemainder(), {
    name: 'submodules',
    note: 'no .gitmodules — skipped',
    ok: true,
  })

  writeRepoFile('.gitmodules', '')
  assert.deepEqual(noteSubmoduleRemainder(), {
    name: 'submodules',
    note: 'non-lockstep submodule bumps left for the AI pass',
    ok: true,
  })

  writeRepoFile('lockstep.json', '{}')
  assert.deepEqual(noteSubmoduleRemainder(), {
    name: 'submodules',
    note: 'covered by lockstep version-pin rows',
    ok: true,
  })
})

test('bumpNpmDeps, syncPackageManagerPins, syncGhAwActionPins, and checkVendoredActionPins report ok and failure states', async t => {
  resetState(t)

  const seenCommands: Array<{ cmd: string; args: readonly string[] }> = []
  state.spawn = async (cmd, args) => {
    seenCommands.push({ args, cmd })
    return { code: 0 }
  }

  assert.deepEqual(await bumpNpmDeps(), {
    name: 'npm-deps',
    note: undefined,
    ok: true,
  })
  assert.deepEqual(await syncPackageManagerPins(), {
    name: 'package-manager-pins',
    note: undefined,
    ok: true,
  })
  assert.deepEqual(await syncGhAwActionPins(), {
    name: 'gh-aw-action-pins',
    note: undefined,
    ok: true,
  })

  assert.deepEqual(seenCommands, [
    {
      args: [path.join(tmpRoot, 'scripts', 'vowen', 'update.mts')],
      cmd: process.execPath,
    },
    {
      args: [
        path.join(tmpRoot, 'scripts', 'vowen', 'sync-package-manager-pins.mts'),
      ],
      cmd: process.execPath,
    },
    {
      args: [
        path.join(tmpRoot, 'scripts', 'vowen', 'sync-gh-aw-action-pins.mts'),
        '--quiet',
      ],
      cmd: process.execPath,
    },
  ])

  state.spawn = async () => {
    throw new Error('step failed')
  }
  assert.deepEqual(await bumpNpmDeps(), {
    name: 'npm-deps',
    note: path.join('scripts', 'vowen', 'update.mts') + ' exited non-zero',
    ok: false,
  })
  assert.deepEqual(await syncPackageManagerPins(), {
    name: 'package-manager-pins',
    note: 'sync-package-manager-pins.mts exited non-zero',
    ok: false,
  })
  assert.deepEqual(await syncGhAwActionPins(), {
    name: 'gh-aw-action-pins',
    note: 'sync-gh-aw-action-pins.mts exited non-zero (gh aw not installed or compile failed)',
    ok: false,
  })

  assert.deepEqual(await checkVendoredActionPins(), {
    name: 'vendored-action-pins',
    note: 'no vendored upstream action pins — skipped',
    ok: true,
  })

  state.vendoringEnrolled = () => true
  state.vendorActionsCheck = () => 0
  assert.deepEqual(await checkVendoredActionPins(), {
    name: 'vendored-action-pins',
    note: undefined,
    ok: true,
  })

  state.vendorActionsCheck = () => 1
  assert.deepEqual(await checkVendoredActionPins(), {
    name: 'vendored-action-pins',
    note: 'reference pin(s) behind latest — re-pin + re-port review left for the AI pass',
    ok: true,
  })

  state.vendorActionsCheck = () => {
    throw new Error('gh api unavailable')
  }
  assert.deepEqual(await checkVendoredActionPins(), {
    name: 'vendored-action-pins',
    note: 'gh api unavailable',
    ok: false,
  })
})

test('runDeterministicChain runs all 6 steps in order and logs info/warn outcomes', async t => {
  resetState(t)

  state.spawn = async (_cmd, args) => {
    if (args[0]?.endsWith('sync-package-manager-pins.mts')) {
      throw new Error('pm failed')
    }
    return { code: 0 }
  }
  state.vendoringEnrolled = () => true
  state.vendorActionsCheck = () => 0

  const steps = await runDeterministicChain()
  assert.deepEqual(
    steps.map(s => [s.name, s.ok]),
    [
      ['lockstep', true],
      ['submodules', true],
      ['npm-deps', true],
      ['package-manager-pins', false],
      ['gh-aw-action-pins', true],
      ['vendored-action-pins', true],
    ],
  )
  assert.deepEqual(state.infoLogs, [
    '[weekly-update] chain step "lockstep" done — no manifest — skipped',
    '[weekly-update] chain step "submodules" done — no .gitmodules — skipped',
    '[weekly-update] chain step "npm-deps" done',
    '[weekly-update] chain step "gh-aw-action-pins" done',
    '[weekly-update] chain step "vendored-action-pins" done',
  ])
  assert.deepEqual(state.warnLogs, [
    '[weekly-update] chain step "package-manager-pins" warned — sync-package-manager-pins.mts exited non-zero',
  ])
})
