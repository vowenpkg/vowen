import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as GateModule from '../../../../.vowen/scripts/weekly-update/gate.mts'

interface SpawnCall {
  args: string[]
  cmd: string
  options: Record<string, unknown>
}

interface GateMockState {
  isWin32Impl: () => boolean
  scanCalls: Array<{ content: string; todayISO: string }>
  scanImpl: (
    content: string,
    todayISO: string,
  ) => Array<{ block: string; kind: string }>
  scriptStdioImpl: (stdio: unknown) => unknown
  setRepoRoot: (dir: string) => void
  spawnCalls: SpawnCall[]
  spawnImpl: (
    cmd: string,
    args: readonly string[],
    options?: Record<string, unknown>,
  ) => Promise<{ stdout?: unknown | undefined }>
  stalePrCalls: number
  stalePrImpl: () => Promise<boolean>
  vendorCheckImpl: () => number
  vendoringEnrolledImpl: () => boolean
}

const MOCK_KEY = Symbol.for('vowen.weeklyUpdate.gate.test.mocks')
const mockState: GateMockState = {
  isWin32Impl: () => false,
  scanCalls: [],
  scanImpl: () => [],
  scriptStdioImpl: stdio => stdio,
  setRepoRoot: () => {},
  spawnCalls: [],
  spawnImpl: async () => ({ stdout: '' }),
  stalePrCalls: 0,
  stalePrImpl: async () => false,
  vendorCheckImpl: () => 0,
  vendoringEnrolledImpl: () => false,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const GATE_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'weekly-update/gate.mts'),
).href
const QUERY = '?weekly-update-gate-test=1'

const MOCK_PLATFORM_URL = `mock:gate-platform${QUERY}`
const MOCK_PROCESS_URL = `mock:gate-process${QUERY}`
const MOCK_SOAK_URL = `mock:gate-soak${QUERY}`
const MOCK_SCRIPT_OUTPUT_URL = `mock:gate-script-output${QUERY}`
const MOCK_PATHS_URL = `mock:gate-paths${QUERY}`
const MOCK_VENDOR_URL = `mock:gate-vendor${QUERY}`
const MOCK_STALE_PR_URL = `mock:gate-stale-pr${QUERY}`

const MOCK_SOURCES = new Map<string, string>([
  [
    MOCK_PLATFORM_URL,
    `
      const state = globalThis[Symbol.for('vowen.weeklyUpdate.gate.test.mocks')]
      export function isWin32() {
        return state.isWin32Impl()
      }
    `,
  ],
  [
    MOCK_PROCESS_URL,
    `
      const state = globalThis[Symbol.for('vowen.weeklyUpdate.gate.test.mocks')]
      export async function spawn(cmd, args, options = {}) {
        state.spawnCalls.push({ cmd, args: [...args], options })
        return state.spawnImpl(cmd, args, options)
      }
    `,
  ],
  [
    MOCK_SOAK_URL,
    `
      const state = globalThis[Symbol.for('vowen.weeklyUpdate.gate.test.mocks')]
      export function scan(content, todayISO) {
        state.scanCalls.push({ content, todayISO })
        return state.scanImpl(content, todayISO)
      }
    `,
  ],
  [
    MOCK_SCRIPT_OUTPUT_URL,
    `
      const state = globalThis[Symbol.for('vowen.weeklyUpdate.gate.test.mocks')]
      export function scriptStdio(stdio) {
        return state.scriptStdioImpl(stdio)
      }
    `,
  ],
  [
    MOCK_PATHS_URL,
    `
      import path from 'node:path'
      const state = globalThis[Symbol.for('vowen.weeklyUpdate.gate.test.mocks')]
      export let REPO_ROOT = ''
      export let PNPM_WORKSPACE_YAML = ''
      state.setRepoRoot = dir => {
        REPO_ROOT = dir
        PNPM_WORKSPACE_YAML = path.join(dir, 'pnpm-workspace.yaml')
      }
      export function lockstepManifestCandidates(repoRoot) {
        return [
          path.join(repoRoot, 'lockstep.json'),
          path.join(repoRoot, '.config', 'repo', 'lockstep.json'),
        ]
      }
    `,
  ],
  [
    MOCK_VENDOR_URL,
    `
      const state = globalThis[Symbol.for('vowen.weeklyUpdate.gate.test.mocks')]
      export function runCheck() {
        return state.vendorCheckImpl()
      }
      export function vendoringEnrolled() {
        return state.vendoringEnrolledImpl()
      }
    `,
  ],
  [
    MOCK_STALE_PR_URL,
    `
      const state = globalThis[Symbol.for('vowen.weeklyUpdate.gate.test.mocks')]
      export async function staleWeeklyUpdatePr() {
        state.stalePrCalls += 1
        return state.stalePrImpl()
      }
    `,
  ],
])

const hooks = registerHooks({
  load(url, context, nextLoad) {
    const source = MOCK_SOURCES.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === GATE_URL) {
      if (specifier === '../constants/platform.mts') {
        return { shortCircuit: true, url: MOCK_PLATFORM_URL }
      }
      if (specifier === './process.mts') {
        return { shortCircuit: true, url: MOCK_PROCESS_URL }
      }
      if (specifier === '../check/soak-excludes-have-dates.mts') {
        return { shortCircuit: true, url: MOCK_SOAK_URL }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: MOCK_SCRIPT_OUTPUT_URL }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: MOCK_PATHS_URL }
      }
      if (specifier === '../vendor-actions.mts') {
        return { shortCircuit: true, url: MOCK_VENDOR_URL }
      }
      if (specifier === './stale-pr.mts') {
        return { shortCircuit: true, url: MOCK_STALE_PR_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  anySubmoduleBehind,
  captureWeeklyUpdateGateCommand,
  hasActionableUpdates,
  runWeeklyUpdateGateCommand,
} = (await import(GATE_URL)) as typeof GateModule

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function setupTestRepo(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'weekly-update-gate-'))
  mockState.setRepoRoot(dir)
  mockState.isWin32Impl = () => false
  mockState.scanCalls = []
  mockState.scanImpl = () => []
  mockState.scriptStdioImpl = stdio => stdio
  mockState.spawnCalls = []
  mockState.spawnImpl = async () => ({ stdout: '' })
  mockState.stalePrCalls = 0
  mockState.stalePrImpl = async () => false
  mockState.vendorCheckImpl = () => 0
  mockState.vendoringEnrolledImpl = () => false
  t.after(() => {
    rmSync(dir, { force: true, recursive: true })
  })
  return dir
}

test('runWeeklyUpdateGateCommand returns true on success and false on error', async t => {
  const dir = setupTestRepo(t)
  mockState.scriptStdioImpl = () => ['inherit', 2, 'inherit']
  mockState.spawnImpl = async () => ({ stdout: '' })

  assert.equal(await runWeeklyUpdateGateCommand('git', ['status']), true)
  assert.deepEqual(mockState.spawnCalls[0], {
    args: ['status'],
    cmd: 'git',
    options: { cwd: dir, stdio: ['inherit', 2, 'inherit'] },
  })

  mockState.spawnImpl = async () => {
    throw new Error('command failed')
  }
  assert.equal(await runWeeklyUpdateGateCommand('git', ['status']), false)
})

test('captureWeeklyUpdateGateCommand captures stdout on success and failure', async t => {
  const dir = setupTestRepo(t)
  mockState.isWin32Impl = () => true

  mockState.spawnImpl = async () => ({ stdout: 'captured output\n' })
  assert.deepEqual(await captureWeeklyUpdateGateCommand('pnpm', ['outdated']), {
    ok: true,
    out: 'captured output\n',
  })
  assert.deepEqual(mockState.spawnCalls[0], {
    args: ['outdated'],
    cmd: 'pnpm',
    options: { cwd: dir, shell: true, stdioString: true },
  })

  mockState.spawnImpl = async () => ({ stdout: undefined })
  assert.deepEqual(await captureWeeklyUpdateGateCommand('pnpm', ['outdated']), {
    ok: true,
    out: '',
  })

  mockState.spawnImpl = async () => {
    throw Object.assign(new Error('exit 1'), { stdout: 'partial output' })
  }
  assert.deepEqual(await captureWeeklyUpdateGateCommand('pnpm', ['outdated']), {
    ok: false,
    out: 'partial output',
  })

  mockState.spawnImpl = async () => {
    throw new Error('no stdout')
  }
  assert.deepEqual(await captureWeeklyUpdateGateCommand('pnpm', ['outdated']), {
    ok: false,
    out: '',
  })
})

test('anySubmoduleBehind checks gitmodules paths, skips absent dirs, and detects behind counts', async t => {
  const dir = setupTestRepo(t)

  mockState.spawnImpl = async () => {
    throw new Error('git config failed')
  }
  assert.equal(await anySubmoduleBehind(), false)

  mkdirSync(path.join(dir, 'deps', 'up-to-date'), { recursive: true })
  mkdirSync(path.join(dir, 'deps', 'behind'), { recursive: true })

  mockState.spawnImpl = async (_cmd, args) => {
    if (args[0] === 'config') {
      return {
        stdout: [
          'submodule.missing.path deps/missing',
          'submodule.malformed.path',
          'submodule.current.path deps/up-to-date',
          'submodule.behind.path deps/behind',
        ].join('\n'),
      }
    }
    if (args[2] === 'fetch') {
      return { stdout: '' }
    }
    if (args[2] === 'rev-list' && args[1]?.endsWith('up-to-date')) {
      return { stdout: '0\n' }
    }
    if (args[2] === 'rev-list' && args[1]?.endsWith('behind')) {
      return { stdout: '4\n' }
    }
    return { stdout: '' }
  }
  assert.equal(await anySubmoduleBehind(), true)

  mockState.spawnImpl = async (_cmd, args) => {
    if (args[0] === 'config') {
      return { stdout: 'submodule.current.path deps/up-to-date\n' }
    }
    if (args[2] === 'rev-list') {
      throw new Error('rev-list failed')
    }
    return { stdout: '' }
  }
  assert.equal(await anySubmoduleBehind(), false)
})

test('hasActionableUpdates detects outdated pnpm packages immediately', async t => {
  setupTestRepo(t)
  mockState.spawnImpl = async (_cmd, args) => {
    if (args[0] === 'outdated') {
      return { stdout: 'lodash 4.17.20 4.17.21\n' }
    }
    return { stdout: '' }
  }
  assert.equal(await hasActionableUpdates(), true)
  assert.equal(mockState.stalePrCalls, 0)
})

test('hasActionableUpdates checks lockstep exit code 2 vs other errors and success', async t => {
  const dir = setupTestRepo(t)
  writeFileSync(path.join(dir, 'lockstep.json'), '{}', 'utf8')

  mockState.spawnImpl = async (_cmd, args) => {
    if (args[0] === 'outdated') {
      return { stdout: 'No outdated packages\n' }
    }
    if (args[0] === 'run' && args[1] === 'lockstep') {
      throw Object.assign(new Error('drift'), { code: 2 })
    }
    return { stdout: '' }
  }
  assert.equal(await hasActionableUpdates(), true)

  mockState.spawnImpl = async (_cmd, args) => {
    if (args[0] === 'outdated') {
      return { stdout: '' }
    }
    if (args[0] === 'run' && args[1] === 'lockstep') {
      throw Object.assign(new Error('lockstep error'), { code: 1 })
    }
    return { stdout: '' }
  }
  assert.equal(await hasActionableUpdates(), false)

  mockState.spawnImpl = async () => ({ stdout: '' })
  assert.equal(await hasActionableUpdates(), false)
})

test('hasActionableUpdates checks submodules when lockstep is absent', async t => {
  const dir = setupTestRepo(t)
  writeFileSync(path.join(dir, '.gitmodules'), '[submodule "deps/a"]\n', 'utf8')
  mkdirSync(path.join(dir, 'deps', 'a'), { recursive: true })

  mockState.spawnImpl = async (_cmd, args) => {
    if (args[0] === 'outdated') {
      return { stdout: 'No outdated packages' }
    }
    if (args[0] === 'config') {
      return { stdout: 'submodule.a.path deps/a\n' }
    }
    if (args[2] === 'rev-list') {
      return { stdout: '2\n' }
    }
    return { stdout: '' }
  }
  assert.equal(await hasActionableUpdates(), true)
})

test('hasActionableUpdates checks vendoring, stale soak excludes, and stale PR fallback', async t => {
  const dir = setupTestRepo(t)
  mockState.spawnImpl = async () => ({ stdout: '' })

  // Vendor actions behind -> true.
  mockState.vendoringEnrolledImpl = () => true
  mockState.vendorCheckImpl = () => 1
  assert.equal(await hasActionableUpdates(), true)

  // Vendor actions throws -> ignored, falls through to stale PR (false).
  mockState.vendorCheckImpl = () => {
    throw new Error('network error')
  }
  assert.equal(await hasActionableUpdates(), false)
  assert.equal(mockState.stalePrCalls, 1)

  // Vendor actions up-to-date (0), pnpm-workspace.yaml has stale minimumReleaseAgeExclude -> true.
  mockState.vendorCheckImpl = () => 0
  writeFileSync(
    path.join(dir, 'pnpm-workspace.yaml'),
    'minimumReleaseAgeExclude:\n  - foo@1.0.0\n',
    'utf8',
  )
  mockState.scanImpl = () => [
    { block: 'trustPolicyExclude', kind: 'stale' },
    { block: 'minimumReleaseAgeExclude', kind: 'stale' },
  ]
  assert.equal(await hasActionableUpdates(), true)
  assert.equal(mockState.scanCalls.length, 1)
  assert.match(mockState.scanCalls[0]!.todayISO, /^\d{4}-\d{2}-\d{2}$/u)

  // Non-matching findings fall through to staleWeeklyUpdatePr().
  mockState.scanImpl = () => [
    { block: 'trustPolicyExclude', kind: 'stale' },
    { block: 'minimumReleaseAgeExclude', kind: 'missing-date' },
  ]
  mockState.stalePrImpl = async () => true
  assert.equal(await hasActionableUpdates(), true)
  assert.equal(mockState.stalePrCalls, 2)
})
