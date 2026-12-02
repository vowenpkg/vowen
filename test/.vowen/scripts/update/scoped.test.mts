import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { SOAK_DAYS } from '../../../../.vowen/scripts/constants/soak.mts'
import type * as ScopedModule from '../../../../.vowen/scripts/update/scoped.mts'

interface SpawnCall {
  args: string[]
  cmd: string
  options: Record<string, unknown> | undefined
}

interface ScopedMockState {
  advanceAdminTsrsPin?: ((root: string) => Promise<void>) | undefined
  applyVowenPinLockstepPass?: (() => void) | undefined
  failLogs: string[]
  isWin32: boolean
  recordAdminSoakExclusions?:
    | ((packages: readonly string[], root: string) => Promise<number>)
    | undefined
  recordCategorySoakExclusions?:
    | ((packages: readonly string[], root: string) => Promise<number>)
    | undefined
  repoRoot: string
  runPatchMaintenancePass?:
    | (() => Promise<{ patchGateBlocked?: boolean }>)
    | undefined
  runTelemetryScanPass?: (() => void) | undefined
  setRepoRoot?: ((root: string) => void) | undefined
  spawn?:
    | ((
        cmd: string,
        args: string[],
        options?: Record<string, unknown>,
      ) => Promise<{
        code?: number | null | undefined
        stderr?: string | undefined
        stdout?: string | undefined
      }>)
    | undefined
  spawnCalls: SpawnCall[]
  stderr: string[]
  stdout: string[]
  writeLogs: string[]
}

const MOCK_KEY = Symbol.for('vowen.update.scoped.test.mocks')
const INITIAL_ROOT = path.join(os.tmpdir(), 'vowen-scoped-update-init')
const mockState: ScopedMockState = {
  failLogs: [],
  isWin32: false,
  repoRoot: INITIAL_ROOT,
  spawnCalls: [],
  stderr: [],
  stdout: [],
  writeLogs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const SCOPED_PATH = path.join(SCRIPTS_DIR, 'update/scoped.mts')
const SCOPED_URL = pathToFileURL(SCOPED_PATH).href
const MOCK_QUERY = '?scoped-mock=1'

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

const WRAPPER_SOURCES = new Map<string, string>([
  [
    `${scriptUrl('constants/platform.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.update.scoped.test.mocks')]
export function isWin32() {
  return state.isWin32
}
`,
  ],
  [
    `${scriptUrl('update/process.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.update.scoped.test.mocks')]
export async function spawn(cmd, args, options) {
  state.spawnCalls.push({ cmd, args: [...args], options })
  if (state.spawn) {
    return await state.spawn(cmd, args, options)
  }
  return { code: 0, exitCode: 0, signal: null, stdout: '', stderr: '' }
}
`,
  ],
  [
    `${scriptUrl('paths.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('paths.mts')}'
const state = globalThis[Symbol.for('vowen.update.scoped.test.mocks')]
export let REPO_ROOT = state.repoRoot
export const resolvePackageJsonPath = real.resolvePackageJsonPath
state.setRepoRoot = root => {
  REPO_ROOT = root
  state.repoRoot = root
}
`,
  ],
  [
    `${scriptUrl('process/script-output.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('process/script-output.mts')}'
const state = globalThis[Symbol.for('vowen.update.scoped.test.mocks')]
const loggerProxy = {
  error() {},
  fail(message) {
    state.failLogs.push(String(message))
  },
  info() {},
  log() {},
  warn() {},
  write(message) {
    state.writeLogs.push(String(message))
  },
}
export function getScriptLogger() {
  return loggerProxy
}
export const scriptStdio = real.scriptStdio
export function writeScriptStderr(text) {
  state.stderr.push(String(text))
  return true
}
export function writeScriptStdout(text) {
  state.stdout.push(String(text))
  return true
}
`,
  ],
  [
    `${scriptUrl('update/admin-soak.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.update.scoped.test.mocks')]
export async function advanceAdminTsrsPin(root) {
  if (state.advanceAdminTsrsPin) {
    await state.advanceAdminTsrsPin(root)
  }
}
export async function recordAdminSoakExclusions(packages, root) {
  return state.recordAdminSoakExclusions
    ? await state.recordAdminSoakExclusions(packages, root)
    : 0
}
export async function recordCategorySoakExclusions(packages, root) {
  return state.recordCategorySoakExclusions
    ? await state.recordCategorySoakExclusions(packages, root)
    : 0
}
`,
  ],
  [
    `${scriptUrl('update.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.update.scoped.test.mocks')]
export async function runPatchMaintenancePass() {
  return state.runPatchMaintenancePass
    ? await state.runPatchMaintenancePass()
    : { patchGateBlocked: false }
}
export function runTelemetryScanPass() {
  state.runTelemetryScanPass?.()
}
export function applyVowenPinLockstepPass() {
  state.applyVowenPinLockstepPass?.()
}
`,
  ],
])

registerHooks({
  load(url, context, nextLoad) {
    const wrapperSource = WRAPPER_SOURCES.get(url)
    if (wrapperSource !== undefined) {
      return {
        format: 'module',
        shortCircuit: true,
        source: wrapperSource,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCOPED_URL) {
      const resolved = nextResolve(specifier, context)
      if (WRAPPER_SOURCES.has(`${resolved.url}${MOCK_QUERY}`)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
})

const {
  buildScopedPackageUpdateSteps,
  buildScopedToolUpdateSteps,
  runScopedToolUpdate,
} = (await import(SCOPED_URL)) as typeof ScopedModule

function makeTempRepo(
  t: test.TestContext,
  options: {
    hasCanonical?: boolean
    hasDogfoodScript?: boolean
    hasScriptsObject?: boolean
  } = {},
): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-scoped-update-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  if (options.hasCanonical) {
    const canonicalPath = path.join(
      dir,
      'template/base/universal/.config/vowen/pnpm-workspace.vowen.yaml',
    )
    mkdirSync(path.dirname(canonicalPath), { recursive: true })
    writeFileSync(canonicalPath, "catalog:\n  oxlint: '1.0.0'\n", 'utf8')
  }
  if (options.hasScriptsObject ?? options.hasDogfoodScript) {
    writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({
        name: 'temp-repo',
        scripts: options.hasDogfoodScript
          ? { 'dogfood:write': 'echo dogfood' }
          : {},
      }),
      'utf8',
    )
  } else {
    writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'temp-repo' }),
      'utf8',
    )
  }
  mockState.setRepoRoot?.(dir)
  return dir
}

test.beforeEach(() => {
  mockState.advanceAdminTsrsPin = undefined
  mockState.applyVowenPinLockstepPass = undefined
  mockState.failLogs.length = 0
  mockState.isWin32 = false
  mockState.recordAdminSoakExclusions = undefined
  mockState.recordCategorySoakExclusions = undefined
  mockState.runPatchMaintenancePass = undefined
  mockState.runTelemetryScanPass = undefined
  mockState.setRepoRoot?.(INITIAL_ROOT)
  mockState.spawn = undefined
  mockState.spawnCalls.length = 0
  mockState.stderr.length = 0
  mockState.stdout.length = 0
  mockState.writeLogs.length = 0
  process.exitCode = undefined
})

test('buildScopedToolUpdateSteps validates names, deduplicates, and builds all step types', t => {
  const root = makeTempRepo(t)
  assert.throws(
    () =>
      buildScopedToolUpdateSteps({
        externalTools: [],
        packages: ['bad name'],
      }),
    /Invalid scoped tool name/,
  )
  assert.throws(
    () =>
      buildScopedToolUpdateSteps({
        externalTools: ['../evil'],
        packages: [],
      }),
    /Invalid scoped tool name/,
  )

  const steps = buildScopedToolUpdateSteps({
    actions: true,
    allExternalTools: true,
    dryRun: true,
    externalTools: ['gh', 'gh'],
    forceSoak: true,
    packages: ['oxlint', 'oxlint'],
  })

  assert.equal(steps[0]?.id, 'packages:update:0d')
  assert.equal(
    steps[0]?.command,
    path.join(root, 'node_modules', '.bin', 'taze'),
  )
  assert.deepEqual(steps[0]?.packages, ['oxlint'])
  assert.equal(steps[1]?.id, 'external:gh')
  assert.deepEqual(steps[1]?.args, [
    '.vowen/scripts/external-tools/update.mts',
    '--tool',
    'gh',
    '--apply',
  ])
  assert.equal(steps[2]?.id, 'external:all')
  assert.deepEqual(steps[2]?.args, [
    '.vowen/scripts/update/external-tools.mts',
    '--soak-days',
    String(SOAK_DAYS),
    '--dry-run',
    '--force-soak',
  ])
  assert.equal(steps[3]?.id, 'actions:compile')
  assert.equal(steps[4]?.id, 'actions:verify')

  const minimalSteps = buildScopedToolUpdateSteps({
    allExternalTools: true,
    externalTools: [],
    packages: [],
    root,
  })
  assert.equal(minimalSteps.length, 1)
  assert.deepEqual(minimalSteps[0]?.args, [
    '.vowen/scripts/update/external-tools.mts',
    '--soak-days',
    String(SOAK_DAYS),
  ])
})

test('buildScopedPackageUpdateSteps groups packages by soak window and omits --exclude', t => {
  const root = makeTempRepo(t)
  const steps = buildScopedPackageUpdateSteps(
    ['socket', '@stuie/cli', 'oxlint', 'oxfmt', 'lodash'],
    { externalTools: [], packages: [] },
    root,
  )

  assert.equal(steps.length, 3)
  assert.deepEqual(
    steps.map(step => ({
      id: step.id,
      packages: step.packages,
      soakDays: step.soakDays,
    })),
    [
      {
        id: 'packages:update:0d',
        packages: ['socket', '@stuie/cli'],
        soakDays: 0,
      },
      { id: 'packages:update:1d', packages: ['oxlint', 'oxfmt'], soakDays: 1 },
      {
        id: `packages:update:${SOAK_DAYS}d`,
        packages: ['lodash'],
        soakDays: SOAK_DAYS,
      },
    ],
  )
  for (const step of steps) {
    assert.equal(step.args.includes('--exclude'), false)
    const maturityIndex = step.args.indexOf('--maturity-period')
    assert.notEqual(maturityIndex, -1)
    assert.equal(step.args[maturityIndex + 1], String(step.soakDays))
    assert.equal(
      step.args[step.args.indexOf('--include') + 1],
      step.packages?.join(','),
    )
  }
})

test('runScopedToolUpdate supports dryRun output and validates root mismatch', async t => {
  const root = makeTempRepo(t)

  const dryCode = await runScopedToolUpdate({
    dryRun: true,
    externalTools: ['gh'],
    packages: ['oxlint'],
    root,
  })
  assert.equal(dryCode, 0)
  assert.equal(mockState.writeLogs.length, 1)
  const parsed = JSON.parse(mockState.writeLogs[0]!) as {
    reconcileLockfile: boolean
    steps: Array<{ id: string }>
  }
  assert.equal(parsed.reconcileLockfile, true)
  assert.deepEqual(
    parsed.steps.map(step => step.id),
    ['packages:update:1d', 'external:gh'],
  )

  const dryNoPkgCode = await runScopedToolUpdate({
    dryRun: true,
    externalTools: [],
    packages: [],
    root,
  })
  assert.equal(dryNoPkgCode, 0)
  const parsedNoPkg = JSON.parse(mockState.writeLogs[1]!) as {
    reconcileLockfile: boolean
  }
  assert.equal(parsedNoPkg.reconcileLockfile, false)

  await assert.rejects(
    runScopedToolUpdate({
      externalTools: [],
      packages: ['oxlint'],
      root: path.join(root, 'other-checkout'),
    }),
    /Scoped update cannot reconcile another checkout/,
  )
})

test('invokeScopedUpdate spawns commands with platform shell flag and streams output', async t => {
  const root = makeTempRepo(t)
  mockState.isWin32 = true
  mockState.spawn = async cmd => {
    if (cmd.endsWith('taze')) {
      return { code: 0, stderr: 'warn-out', stdout: 'taze-out' }
    }
    return { code: undefined, stderr: undefined, stdout: undefined }
  }

  let telemetryCalled = false
  mockState.runPatchMaintenancePass = async () => ({ patchGateBlocked: false })
  mockState.runTelemetryScanPass = () => {
    telemetryCalled = true
  }

  const okCode = await runScopedToolUpdate({
    externalTools: [],
    packages: ['lodash'],
    root,
  })
  assert.equal(okCode, 0)
  assert.equal(telemetryCalled, true)
  assert.equal(mockState.spawnCalls.length, 1)
  assert.equal(mockState.spawnCalls[0]?.options?.shell, true)
  assert.deepEqual(mockState.stdout, ['taze-out'])
  assert.deepEqual(mockState.stderr, ['warn-out'])

  const nullCode = await runScopedToolUpdate({
    externalTools: ['gh'],
    packages: [],
    root,
  })
  assert.equal(nullCode, 1)
  assert.equal(mockState.spawnCalls[1]?.options?.shell, false)
  assert.deepEqual(mockState.stdout, ['taze-out', ''])
  assert.deepEqual(mockState.stderr, ['warn-out', ''])
})

test('reconcileScopedToolUpdate skips telemetry when blocked or non-zero and restores exitCode', async t => {
  const root = makeTempRepo(t)
  process.exitCode = 7

  let telemetryCount = 0
  mockState.runTelemetryScanPass = () => {
    telemetryCount += 1
  }
  mockState.runPatchMaintenancePass = async () => ({ patchGateBlocked: true })

  const blockedCode = await runScopedToolUpdate(
    {
      externalTools: [],
      packages: ['lodash'],
      root,
      // use default reconcile via deps.run only
    },
    {
      run: async () => 0,
    },
  )
  assert.equal(blockedCode, 0)
  assert.equal(telemetryCount, 0)
  assert.equal(process.exitCode, 7)

  mockState.runPatchMaintenancePass = async () => {
    process.exitCode = 3
    return { patchGateBlocked: false }
  }
  const failingReconcile = await runScopedToolUpdate(
    { externalTools: [], packages: ['lodash'], root },
    { run: async () => 0 },
  )
  assert.equal(failingReconcile, 3)
  assert.equal(telemetryCount, 0)
  assert.equal(process.exitCode, 7)

  mockState.runPatchMaintenancePass = async () => {
    process.exitCode = undefined
    return { patchGateBlocked: false }
  }
  const nonNumberReconcile = await runScopedToolUpdate(
    { externalTools: [], packages: ['lodash'], root },
    { run: async () => 0 },
  )
  assert.equal(nonNumberReconcile, 1)
  assert.equal(telemetryCount, 1)
  assert.equal(process.exitCode, 7)
})

test('runScopedSteps handles step failures, soak recording, and error-path reconciliation', async t => {
  const root = makeTempRepo(t)

  const stepFailCode = await runScopedToolUpdate(
    { externalTools: ['gh'], packages: ['lodash'] },
    {
      reconcile: async () => 0,
      run: async step => (step.id.startsWith('packages:') ? 4 : 0),
    },
  )
  assert.equal(stepFailCode, 4)

  const recordedByDep: string[][] = []
  const soakDepFail = await runScopedToolUpdate(
    { externalTools: [], packages: ['oxlint'] },
    {
      reconcile: async () => 0,
      recordSoakExclusions: async pkgs => {
        recordedByDep.push([...pkgs])
        return 6
      },
      run: async () => 0,
    },
  )
  assert.equal(soakDepFail, 6)
  assert.deepEqual(recordedByDep, [['oxlint']])

  const categoryCalls: Array<{ packages: readonly string[]; root: string }> = []
  mockState.recordCategorySoakExclusions = async (packages, passedRoot) => {
    categoryCalls.push({ packages, root: passedRoot })
    return 0
  }
  const reconcileSuccess = await runScopedToolUpdate(
    { externalTools: [], packages: ['oxlint'] },
    {
      reconcile: async () => 9,
      run: async () => 0,
    },
  )
  assert.equal(reconcileSuccess, 9)
  assert.deepEqual(categoryCalls, [{ packages: ['oxlint'], root }])

  let reconciledOnThrow = false
  await assert.rejects(
    runScopedToolUpdate(
      { externalTools: [], packages: ['lodash'] },
      {
        reconcile: async () => {
          reconciledOnThrow = true
          return 0
        },
        run: async () => {
          throw new Error('boom')
        },
      },
    ),
    /boom/,
  )
  assert.equal(reconciledOnThrow, true)
})

test('forceSoak runs pin advancement, soak exclusions, vowen sync, dogfood, and reconciliation fallbacks', async t => {
  makeTempRepo(t, { hasCanonical: false, hasDogfoodScript: false })

  // 1. Canonical missing, default advanceAdminTsrsPin (non-tsrs), default recordAdminSoakExclusions failing.
  mockState.recordAdminSoakExclusions = async () => 5
  const soakFail = await runScopedToolUpdate(
    { externalTools: [], forceSoak: true, packages: ['oxlint'] },
    {
      reconcile: async () => 0,
      run: async () => 0,
    },
  )
  assert.equal(soakFail, 5)

  // 2. Canonical present, tsrs advances via default advanceAdminTsrsPin, syncVowenPins via default import,
  //    dogfood absent (no dogfood:write script), reconcilePackages wins over reconcile.
  const root = makeTempRepo(t, { hasCanonical: true, hasScriptsObject: true })
  const events: string[] = []
  mockState.advanceAdminTsrsPin = async passedRoot => {
    events.push(`tsrs:${passedRoot}`)
  }
  mockState.recordAdminSoakExclusions = async pkgs => {
    events.push(`admin-soak:${pkgs.join(',')}`)
    return 0
  }
  mockState.applyVowenPinLockstepPass = () => {
    events.push('vowen-lockstep')
  }
  const pkgReconcileCode = await runScopedToolUpdate(
    { externalTools: [], forceSoak: true, packages: ['tsrs'], root },
    {
      reconcile: async () => 99,
      reconcilePackages: async () => 2,
      run: async () => 0,
    },
  )
  assert.equal(pkgReconcileCode, 2)
  assert.deepEqual(events, [
    `tsrs:${root}`,
    'admin-soak:tsrs',
    'vowen-lockstep',
  ])

  // 3. No canonical and no scripts object hits hasDogfoodWriter false + fallback to deps.reconcile.
  const noScriptsRoot = makeTempRepo(t, {
    hasCanonical: false,
    hasScriptsObject: false,
  })
  const fallbackReconcileCode = await runScopedToolUpdate(
    {
      externalTools: [],
      forceSoak: true,
      packages: ['oxlint'],
      root: noScriptsRoot,
    },
    {
      reconcile: async () => 8,
      run: async () => 0,
    },
  )
  assert.equal(fallbackReconcileCode, 8)

  // 4. With dogfood:write script, dogfood failure short-circuits forced updates and finally runs reconcile.
  const dogfoodRoot = makeTempRepo(t, {
    hasCanonical: true,
    hasDogfoodScript: true,
  })
  const customEvents: string[] = []
  const dogfoodFailCode = await runScopedToolUpdate(
    {
      externalTools: [],
      forceSoak: true,
      packages: ['oxlint'],
      root: dogfoodRoot,
    },
    {
      advancePrereleasePins: async pkgs => {
        customEvents.push(`advance:${pkgs.join(',')}`)
      },
      reconcile: async () => {
        customEvents.push('finally-reconcile')
        return 0
      },
      recordSoakExclusions: async pkgs => {
        customEvents.push(`soak:${pkgs.join(',')}`)
        return 0
      },
      run: async step => {
        customEvents.push(`run:${step.id}`)
        return step.id === 'packages:dogfood' ? 7 : 0
      },
      syncVowenPins: async () => {
        customEvents.push('sync')
      },
    },
  )
  assert.equal(dogfoodFailCode, 7)
  assert.deepEqual(customEvents, [
    'run:packages:update:0d',
    'advance:oxlint',
    'soak:oxlint',
    'sync',
    'run:packages:dogfood',
    'finally-reconcile',
  ])

  // 5. Default reconcile fallback when neither reconcilePackages nor reconcile is provided.
  mockState.runPatchMaintenancePass = async () => ({ patchGateBlocked: false })
  const defaultReconcileCode = await runScopedToolUpdate(
    {
      externalTools: [],
      forceSoak: true,
      packages: ['oxlint'],
      root: dogfoodRoot,
    },
    {
      advancePrereleasePins: async () => {},
      recordSoakExclusions: async () => 0,
      run: async () => 0,
      syncVowenPins: () => {},
    },
  )
  assert.equal(defaultReconcileCode, 0)
})

test('dogfoodExternalUpdates runs when external:all starts and handles no-writer, pass, fail, and throw', async t => {
  // 1. No dogfood writer -> preserves priorCode.
  makeTempRepo(t, { hasCanonical: false, hasDogfoodScript: false })
  const noWriterCode = await runScopedToolUpdate(
    { allExternalTools: true, externalTools: [], packages: [] },
    { run: async () => 3 },
  )
  assert.equal(noWriterCode, 3)

  // 2. Dogfood writer present, external:all succeeds, dogfood returns 4 -> returns 4.
  const root = makeTempRepo(t, { hasCanonical: true, hasDogfoodScript: true })
  const seenSteps: string[] = []
  const dogfoodFailed = await runScopedToolUpdate(
    { allExternalTools: true, externalTools: [], packages: [], root },
    {
      run: async step => {
        seenSteps.push(step.id)
        return step.id === 'external:dogfood' ? 4 : 0
      },
    },
  )
  assert.equal(dogfoodFailed, 4)
  assert.deepEqual(seenSteps, ['external:all', 'external:dogfood'])

  // 3. external:all fails (code 2), dogfood succeeds (0) -> preserves priorCode 2.
  const priorFailPreserved = await runScopedToolUpdate(
    { allExternalTools: true, externalTools: [], packages: [], root },
    {
      run: async step => (step.id === 'external:all' ? 2 : 0),
    },
  )
  assert.equal(priorFailPreserved, 2)

  // 4. external:all succeeds, dogfood throws -> returns 1.
  const dogfoodThrewOnOk = await runScopedToolUpdate(
    { allExternalTools: true, externalTools: [], packages: [], root },
    {
      run: async step => {
        if (step.id === 'external:dogfood') {
          throw new Error('dogfood failed')
        }
        return 0
      },
    },
  )
  assert.equal(dogfoodThrewOnOk, 1)

  // 5. external:all throws (priorCode becomes 1) AND dogfood throws -> returns 1.
  await assert.rejects(
    runScopedToolUpdate(
      { allExternalTools: true, externalTools: [], packages: [], root },
      {
        run: async () => {
          throw new Error('sweep failed')
        },
      },
    ),
    /sweep failed/,
  )
})
