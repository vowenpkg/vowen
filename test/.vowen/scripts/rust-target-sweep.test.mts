import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import {
  lstatSync as realLstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type { SpaceSweepCandidate } from '../../../.vowen/scripts/rust-target-sweep.mts'

interface LogEntry {
  level: 'error' | 'fail' | 'info' | 'log' | 'success' | 'warn'
  message: string
}

interface SweepMockState {
  fsOverrides: {
    lstatSync?: ((target: string) => unknown) | undefined
    realpathSync?: ((target: string) => string) | undefined
    statfsSync?:
      | ((
          directory: string,
          options?: unknown,
        ) => { bavail: bigint; bsize: bigint })
      | undefined
  }
  getScriptArgs?: (() => string[]) | undefined
  logs: LogEntry[]
  scriptFilePath?: string | undefined
  spawnSync?:
    | ((
        command: string,
        args?: readonly string[],
        options?: Record<string, unknown>,
      ) => {
        status?: number | null | undefined
        stderr?: string | undefined
        stdout?: string | undefined
      })
    | undefined
  strictDelete?:
    | ((
        target: string,
        options?: { base?: string | undefined; where?: string | undefined },
      ) => Promise<void>)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.rustTargetSweep.test.mocks')
const mockState: SweepMockState = {
  fsOverrides: {},
  logs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const SWEEP_PATH = path.join(SCRIPTS_DIR, 'rust-target-sweep.mts')
const SWEEP_URL = pathToFileURL(SWEEP_PATH).href
const MOCK_QUERY = '?rust-target-sweep-mock=1'

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

const WRAPPER_SOURCES = new Map<string, string>([
  [
    `${scriptUrl('process/script-output.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('process/script-output.mts')}'
const state = globalThis[Symbol.for('vowen.rustTargetSweep.test.mocks')]
const loggerProxy = {
  info(message) { state.logs.push({ level: 'info', message }) },
  log(message) { state.logs.push({ level: 'log', message }) },
  warn(message) { state.logs.push({ level: 'warn', message }) },
  error(message) { state.logs.push({ level: 'error', message }) },
  fail(message) { state.logs.push({ level: 'fail', message }) },
  success(message) { state.logs.push({ level: 'success', message }) },
}
export function getScriptLogger() {
  return loggerProxy
}
export function getScriptArgs(options) {
  return state.getScriptArgs ? state.getScriptArgs() : real.getScriptArgs(options)
}
`,
  ],
  [
    `${scriptUrl('process/child-process.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('process/child-process.mts')}'
const state = globalThis[Symbol.for('vowen.rustTargetSweep.test.mocks')]
export function spawnSync(command, args, options) {
  return state.spawnSync
    ? state.spawnSync(command, args, options)
    : real.spawnSync(command, args, options)
}
`,
  ],
  [
    `${scriptUrl('fs/strict.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('fs/strict.mts')}'
const state = globalThis[Symbol.for('vowen.rustTargetSweep.test.mocks')]
export async function strictDelete(target, options) {
  return state.strictDelete
    ? state.strictDelete(target, options)
    : real.strictDelete(target, options)
}
`,
  ],
  [
    `node:fs${MOCK_QUERY}`,
    `
import * as real from 'node:fs'
const state = globalThis[Symbol.for('vowen.rustTargetSweep.test.mocks')]
export const existsSync = real.existsSync
export const readdirSync = real.readdirSync
export const readFileSync = real.readFileSync
export const statSync = real.statSync
export function lstatSync(target) {
  return state.fsOverrides.lstatSync
    ? state.fsOverrides.lstatSync(target)
    : real.lstatSync(target)
}
export function realpathSync(target) {
  return state.fsOverrides.realpathSync
    ? state.fsOverrides.realpathSync(target)
    : real.realpathSync(target)
}
export function statfsSync(directory, options) {
  return state.fsOverrides.statfsSync
    ? state.fsOverrides.statfsSync(directory, options)
    : real.statfsSync(directory, options)
}
`,
  ],
  [
    `node:url${MOCK_QUERY}`,
    `
import * as real from 'node:url'
const state = globalThis[Symbol.for('vowen.rustTargetSweep.test.mocks')]
export function fileURLToPath(url) {
  if (state.scriptFilePath && String(url) === ${JSON.stringify(SWEEP_URL)}) {
    return state.scriptFilePath
  }
  return real.fileURLToPath(url)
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
    if (context.parentURL === SWEEP_URL) {
      const resolved = nextResolve(specifier, context)
      if (WRAPPER_SOURCES.has(`${resolved.url}${MOCK_QUERY}`)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
})

const sweep = await import('../../../.vowen/scripts/rust-target-sweep.mts')

function resetMocks(): void {
  mockState.fsOverrides = {}
  mockState.getScriptArgs = undefined
  mockState.logs = []
  mockState.scriptFilePath = undefined
  mockState.spawnSync = undefined
  mockState.strictDelete = undefined
}

function makeTempDir(t: test.TestContext, prefix: string): string {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), prefix)))
  t.after(() => {
    resetMocks()
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function createRustCheckout(
  root: string,
  name: string,
  options: { withCargoToml?: boolean; withTarget?: boolean } = {},
): { checkout: string; target: string } {
  const { withCargoToml = true, withTarget = true } = options
  const checkout = path.join(root, name)
  const target = path.join(checkout, 'target')
  mkdirSync(checkout, { recursive: true })
  if (withCargoToml) {
    writeFileSync(
      path.join(checkout, 'Cargo.toml'),
      '[package]\nname = "demo"\n',
    )
  }
  if (withTarget) {
    mkdirSync(target, { recursive: true })
  }
  return { checkout, target }
}

const DAY_MS = 24 * 60 * 60_000
const KIB_BYTES = 1024
const MIB_BYTES = KIB_BYTES * 1024
const GIB_BYTES = MIB_BYTES * 1024

test('isStaleTarget handles non-finite mtimes, non-positive windows, and boundary ages', () => {
  const nowMs = 1_700_000_000_000
  assert.equal(
    sweep.isStaleTarget({
      newestMtimeMs: Number.POSITIVE_INFINITY,
      nowMs,
      staleDays: 7,
    }),
    false,
  )
  assert.equal(
    sweep.isStaleTarget({
      newestMtimeMs: Number.NaN,
      nowMs,
      staleDays: 0,
    }),
    false,
  )
  assert.equal(
    sweep.isStaleTarget({
      newestMtimeMs: nowMs,
      nowMs,
      staleDays: 0,
    }),
    true,
  )
  assert.equal(
    sweep.isStaleTarget({
      newestMtimeMs: nowMs,
      nowMs,
      staleDays: -2,
    }),
    true,
  )
  assert.equal(
    sweep.isStaleTarget({
      newestMtimeMs: nowMs - 7 * DAY_MS,
      nowMs,
      staleDays: 7,
    }),
    false,
  )
  assert.equal(
    sweep.isStaleTarget({
      newestMtimeMs: nowMs - 7 * DAY_MS - 1,
      nowMs,
      staleDays: 7,
    }),
    true,
  )
})

test('newestTopLevelMtimeMs tracks newest top-level entry and fails safe on inspection errors', t => {
  const dir = makeTempDir(t, 'vowen-rts-mtime-')

  const missing = path.join(dir, 'missing')
  assert.equal(sweep.newestTopLevelMtimeMs(missing), Number.POSITIVE_INFINITY)

  const target = path.join(dir, 'target')
  mkdirSync(target)
  const dirTime = new Date(1_700_000_000_000)
  const olderFile = path.join(target, 'older.txt')
  const newerFile = path.join(target, 'newer.txt')
  writeFileSync(olderFile, 'old')
  writeFileSync(newerFile, 'new')
  utimesSync(
    olderFile,
    new Date(1_699_900_000_000),
    new Date(1_699_900_000_000),
  )
  utimesSync(
    newerFile,
    new Date(1_700_500_000_000),
    new Date(1_700_500_000_000),
  )
  utimesSync(target, dirTime, dirTime)

  assert.equal(sweep.newestTopLevelMtimeMs(target), 1_700_500_000_000)

  // A dangling symlink inside target causes inner statSync to throw.
  symlinkSync(
    path.join(dir, 'does-not-exist'),
    path.join(target, 'broken-link'),
  )
  assert.equal(sweep.newestTopLevelMtimeMs(target), Number.POSITIVE_INFINITY)
})

test('targetOf validates literal paths, Cargo.toml, non-symlink directories, and realpath equivalence', t => {
  const dir = makeTempDir(t, 'vowen-rts-targetof-')

  assert.equal(sweep.targetOf(path.join(dir, 'glob[name]')), undefined)

  const realCheckout = createRustCheckout(dir, 'valid').checkout
  assert.equal(sweep.targetOf(realCheckout), path.join(realCheckout, 'target'))

  const linkedCheckout = path.join(dir, 'linked-checkout')
  symlinkSync(realCheckout, linkedCheckout)
  assert.equal(sweep.targetOf(linkedCheckout), undefined)

  const noCargo = createRustCheckout(dir, 'no-cargo', {
    withCargoToml: false,
    withTarget: true,
  }).checkout
  assert.equal(sweep.targetOf(noCargo), undefined)

  const noTarget = createRustCheckout(dir, 'no-target', {
    withCargoToml: true,
    withTarget: false,
  }).checkout
  assert.equal(sweep.targetOf(noTarget), undefined)

  const fileTargetCheckout = createRustCheckout(dir, 'file-target', {
    withCargoToml: true,
    withTarget: false,
  }).checkout
  writeFileSync(path.join(fileTargetCheckout, 'target'), 'not a dir')
  assert.equal(sweep.targetOf(fileTargetCheckout), undefined)

  const symlinkTargetCheckout = createRustCheckout(dir, 'sym-target', {
    withCargoToml: true,
    withTarget: false,
  }).checkout
  const externalDir = path.join(dir, 'external')
  mkdirSync(externalDir)
  symlinkSync(externalDir, path.join(symlinkTargetCheckout, 'target'))
  assert.equal(sweep.targetOf(symlinkTargetCheckout), undefined)

  // Exercise the realpath mismatch branch even when lstatSync sees a directory.
  mockState.fsOverrides.realpathSync = target =>
    target.endsWith('/target') ? path.join(dir, 'somewhere-else') : target
  assert.equal(sweep.targetOf(realCheckout), undefined)
})

test('parseByteSize and formatByteSize handle valid and invalid units', () => {
  assert.equal(sweep.parseByteSize(''), undefined)
  assert.equal(sweep.parseByteSize('10GB'), undefined)
  assert.equal(sweep.parseByteSize('0GiB'), undefined)
  assert.equal(sweep.parseByteSize('1.3KiB'), undefined)
  assert.equal(sweep.parseByteSize('9999999999GiB'), undefined)
  assert.equal(sweep.parseByteSize('4kib'), 4 * KIB_BYTES)
  assert.equal(sweep.parseByteSize('1.5KiB'), 1536)
  assert.equal(sweep.parseByteSize('12MiB'), 12 * MIB_BYTES)
  assert.equal(sweep.parseByteSize('22GiB'), 22 * GIB_BYTES)

  assert.equal(sweep.formatByteSize(512 * MIB_BYTES), '512MiB')
  assert.equal(sweep.formatByteSize(2 * GIB_BYTES), '2.0GiB')
  assert.equal(sweep.formatByteSize(Math.floor(1.5 * GIB_BYTES)), '1.5GiB')
})

test('duHuman, duBytes, availableBytes, and hasActiveRustBuild interpret system probes', t => {
  const dir = makeTempDir(t, 'vowen-rts-probes-')

  // duHuman
  mockState.spawnSync = () => ({ status: 0, stdout: '42M\t/tmp/target\n' })
  assert.equal(sweep.duHuman(dir), '42M')

  mockState.spawnSync = () => ({ status: 0, stdout: undefined })
  assert.equal(sweep.duHuman(dir), '?')

  mockState.spawnSync = () => {
    throw new Error('du missing')
  }
  assert.equal(sweep.duHuman(dir), '?')

  // duBytes
  mockState.spawnSync = () => ({ status: 0, stdout: '256\t/tmp/target\n' })
  assert.equal(sweep.duBytes(dir), 256 * KIB_BYTES)

  mockState.spawnSync = () => ({ status: 1, stdout: '256\t/tmp/target\n' })
  assert.equal(sweep.duBytes(dir), undefined)

  mockState.spawnSync = () => ({ status: 0, stdout: 'bad\t/tmp/target\n' })
  assert.equal(sweep.duBytes(dir), undefined)

  mockState.spawnSync = () => ({ status: 0, stdout: undefined })
  assert.equal(sweep.duBytes(dir), undefined)

  mockState.spawnSync = () => ({
    status: 0,
    stdout: '9007199254740991\t/tmp/target\n',
  })
  assert.equal(sweep.duBytes(dir), undefined)

  mockState.spawnSync = () => {
    throw new Error('du threw')
  }
  assert.equal(sweep.duBytes(dir), undefined)

  // availableBytes
  mockState.fsOverrides.statfsSync = () => ({ bavail: 10n, bsize: 4096n })
  assert.equal(sweep.availableBytes(dir), 40_960)

  mockState.fsOverrides.statfsSync = () => ({ bavail: -1n, bsize: 4096n })
  assert.throws(
    () => sweep.availableBytes(dir),
    /outside the supported byte range/,
  )

  mockState.fsOverrides.statfsSync = () => ({
    bavail: BigInt(Number.MAX_SAFE_INTEGER),
    bsize: 2n,
  })
  assert.throws(
    () => sweep.availableBytes(dir),
    /outside the supported byte range/,
  )

  // hasActiveRustBuild
  mockState.spawnSync = () => ({ status: 1, stdout: 'zsh\n' })
  assert.throws(
    () => sweep.hasActiveRustBuild(),
    /Rust build activity cannot be inspected/,
  )

  mockState.spawnSync = () => ({ status: 0, stdout: '   \n' })
  assert.throws(
    () => sweep.hasActiveRustBuild(),
    /Rust build activity cannot be inspected/,
  )

  mockState.spawnSync = () => ({ status: 0, stdout: 'node\nzsh\n' })
  assert.equal(sweep.hasActiveRustBuild(), false)

  mockState.spawnSync = () => ({ status: 0, stdout: '/usr/local/bin/cargo\n' })
  assert.equal(sweep.hasActiveRustBuild(), true)

  mockState.spawnSync = () => ({ status: 0, stdout: 'rustc\n' })
  assert.equal(sweep.hasActiveRustBuild(), true)

  mockState.spawnSync = () => ({ status: 0, stdout: 'ra-jit\n' })
  assert.equal(sweep.hasActiveRustBuild(), true)
})

test('targetIdentity and collectSpaceSweepCandidates filter, deduplicate, and sort candidates', t => {
  const dir = makeTempDir(t, 'vowen-rts-candidates-')

  const alpha = createRustCheckout(dir, 'alpha')
  const beta = createRustCheckout(dir, 'beta')
  const gamma = createRustCheckout(dir, 'gamma')
  const zero = createRustCheckout(dir, 'zero')
  const failedDu = createRustCheckout(dir, 'failed-du')
  const noCargo = createRustCheckout(dir, 'no-cargo', { withCargoToml: false })
  const linkedToAlpha = path.join(dir, 'linked-alpha')
  symlinkSync(alpha.checkout, linkedToAlpha)

  const filePath = path.join(dir, 'plain.txt')
  writeFileSync(filePath, 'x')
  assert.equal(sweep.targetIdentity(filePath), undefined)
  assert.equal(sweep.targetIdentity(path.join(dir, 'absent')), undefined)

  const alphaId = sweep.targetIdentity(alpha.target)
  assert.ok(alphaId)

  const sizeMap = new Map<string, { status: number; stdout: string }>([
    [alpha.target, { status: 0, stdout: `100\t${alpha.target}\n` }],
    [beta.target, { status: 0, stdout: `300\t${beta.target}\n` }],
    [gamma.target, { status: 0, stdout: `100\t${gamma.target}\n` }],
    [zero.target, { status: 0, stdout: `0\t${zero.target}\n` }],
    [failedDu.target, { status: 1, stdout: '' }],
  ])
  mockState.spawnSync = (_cmd, args) => {
    const target = args?.[1] ?? ''
    return sizeMap.get(target) ?? { status: 1, stdout: '' }
  }

  // Test duplicate canonical path handling when targetOf accepts two aliases.
  const otherDeviceCheckout = createRustCheckout(dir, 'other-dev')
  const otherId = sweep.targetIdentity(otherDeviceCheckout.target)!
  mockState.fsOverrides.lstatSync = target => {
    if (target === otherDeviceCheckout.target) {
      return {
        dev: alphaId.device + 999,
        ino: otherId.inode,
        isDirectory: () => true,
        isSymbolicLink: () => false,
      }
    }
    return realLstatSync(target)
  }
  mockState.spawnSync = (_cmd, args) => {
    const target = args?.[1] ?? ''
    return sizeMap.get(target) ?? { status: 1, stdout: '' }
  }

  const candidates = sweep.collectSpaceSweepCandidates({
    checkouts: [
      alpha.checkout,
      alpha.checkout,
      noCargo.checkout,
      linkedToAlpha,
      beta.checkout,
      gamma.checkout,
      zero.checkout,
      failedDu.checkout,
      otherDeviceCheckout.checkout,
    ],
    filesystemDevice: alphaId.device,
  })

  assert.deepEqual(
    candidates.map(c => c.target),
    [beta.target, alpha.target, gamma.target],
  )
  assert.equal(candidates[0]!.bytes, 300 * KIB_BYTES)

  // Also cover different filesystemDevice filtering.
  const none = sweep.collectSpaceSweepCandidates({
    checkouts: [alpha.checkout],
    filesystemDevice: alphaId.device + 1,
  })
  assert.deepEqual(none, [])
})

test('ensureRustTargetSpace handles validation, early floor, active build, dry-run, delete, and default probes', async t => {
  const dir = makeTempDir(t, 'vowen-rts-ensure-')
  const first = createRustCheckout(dir, 'first')
  const second = createRustCheckout(dir, 'second')
  const firstId = sweep.targetIdentity(first.target)!
  const secondId = sweep.targetIdentity(second.target)!

  const candidates: SpaceSweepCandidate[] = [
    {
      bytes: 400 * MIB_BYTES,
      checkout: first.checkout,
      device: firstId.device,
      inode: firstId.inode,
      target: first.target,
    },
    {
      bytes: 300 * MIB_BYTES,
      checkout: second.checkout,
      device: secondId.device,
      inode: secondId.inode,
      target: second.target,
    },
  ]

  await assert.rejects(
    () =>
      sweep.ensureRustTargetSpace({
        candidates,
        filesystemRoot: dir,
        mode: 'dry-run',
        requiredFreeBytes: 0,
      }),
    RangeError,
  )
  await assert.rejects(
    () =>
      sweep.ensureRustTargetSpace({
        candidates,
        filesystemRoot: dir,
        mode: 'dry-run',
        requiredFreeBytes: 1.5,
      }),
    RangeError,
  )

  // Already meets floor
  const alreadyMet = await sweep.ensureRustTargetSpace({
    candidates,
    filesystemRoot: dir,
    mode: 'delete',
    readAvailableBytes: () => 2 * GIB_BYTES,
    readRustBuildActivity: () => false,
    requiredFreeBytes: GIB_BYTES,
  })
  assert.deepEqual(alreadyMet, {
    availableAfterBytes: 2 * GIB_BYTES,
    availableBeforeBytes: 2 * GIB_BYTES,
    met: true,
    swept: 0,
  })

  // Active build blocks sweep
  await assert.rejects(
    () =>
      sweep.ensureRustTargetSpace({
        candidates,
        filesystemRoot: dir,
        mode: 'dry-run',
        readAvailableBytes: () => 100 * MIB_BYTES,
        readRustBuildActivity: () => true,
        requiredFreeBytes: GIB_BYTES,
      }),
    /Saw an active Rust build process/,
  )

  // Dry-run where floor becomes met mid-loop hits the loop-top break
  let freeReads = 0
  const dryMetMidLoop = await sweep.ensureRustTargetSpace({
    candidates,
    filesystemRoot: dir,
    mode: 'dry-run',
    readAvailableBytes: () => {
      freeReads += 1
      return freeReads >= 3 ? 2 * GIB_BYTES : 100 * MIB_BYTES
    },
    readRustBuildActivity: () => false,
    requiredFreeBytes: GIB_BYTES,
  })
  assert.equal(dryMetMidLoop.swept, 0)
  assert.equal(dryMetMidLoop.met, true)
  assert.ok(mockState.logs.some(entry => entry.message.includes('would sweep')))

  // Delete mode sweeps all candidates when floor stays unmet
  mockState.logs = []
  let freeBytes = 500 * MIB_BYTES
  const deletedAll = await sweep.ensureRustTargetSpace({
    candidates,
    filesystemRoot: dir,
    mode: 'delete',
    readAvailableBytes: () => freeBytes,
    readRustBuildActivity: () => false,
    requiredFreeBytes: 800 * MIB_BYTES,
  })
  assert.equal(deletedAll.swept, 2)
  assert.equal(deletedAll.met, false)

  // Now recreate first and make free space jump after deleting first
  mkdirSync(first.target, { recursive: true })
  const recreatedFirstId = sweep.targetIdentity(first.target)!
  const refreshedCandidates: SpaceSweepCandidate[] = [
    { ...candidates[0]!, inode: recreatedFirstId.inode },
    candidates[1]!,
  ]
  mockState.logs = []
  let deleteCalls = 0
  mockState.strictDelete = async target => {
    deleteCalls += 1
    rmSync(target, { recursive: true, force: true })
    freeBytes = 2 * GIB_BYTES
  }
  freeBytes = 100 * MIB_BYTES
  const metAfterFirst = await sweep.ensureRustTargetSpace({
    candidates: refreshedCandidates,
    filesystemRoot: dir,
    mode: 'delete',
    readAvailableBytes: () => freeBytes,
    readRustBuildActivity: () => false,
    requiredFreeBytes: GIB_BYTES,
  })
  assert.equal(deleteCalls, 1)
  assert.equal(metAfterFirst.swept, 1)
  assert.equal(metAfterFirst.met, true)
  assert.ok(mockState.logs.some(entry => entry.level === 'success'))

  // Default probes (readAvailableBytes and readRustBuildActivity omitted)
  mockState.fsOverrides.statfsSync = () => ({
    bavail: 1_000_000n,
    bsize: 4096n,
  })
  mockState.spawnSync = () => ({ status: 0, stdout: 'zsh\n' })
  const defaultProbes = await sweep.ensureRustTargetSpace({
    candidates: [],
    filesystemRoot: dir,
    mode: 'dry-run',
    requiredFreeBytes: 1024,
  })
  assert.equal(defaultProbes.met, true)
})

test('removeSweepCandidate enforces active build, identity, and verified deletion checks', async t => {
  const dir = makeTempDir(t, 'vowen-rts-remove-')
  const { checkout, target } = createRustCheckout(dir, 'crate-a')
  const id = sweep.targetIdentity(target)!
  const candidate: SpaceSweepCandidate = {
    bytes: 1024,
    checkout,
    device: id.device,
    inode: id.inode,
    target,
  }

  await assert.rejects(
    () => sweep.removeSweepCandidate(candidate, dir, () => true),
    /Saw a Rust build start during the sweep/,
  )

  await assert.rejects(
    () =>
      sweep.removeSweepCandidate(
        { ...candidate, inode: id.inode + 1 },
        dir,
        () => false,
      ),
    /Rust target identity changed/,
  )

  // Mock strictDelete to leave the directory behind
  mockState.strictDelete = async () => {}
  await assert.rejects(
    () => sweep.removeSweepCandidate(candidate, dir, () => false),
    /Rust target deletion was incomplete/,
  )
})

test('collectSweepCheckouts and sweepRosterNames cover positional, --vowen, missing roster, and --projects', t => {
  const dir = makeTempDir(t, 'vowen-rts-collect-')
  const projectsRoot = path.join(dir, 'projects')
  const repoRoot = path.join(projectsRoot, 'vowen')
  mkdirSync(repoRoot, { recursive: true })
  mkdirSync(path.join(projectsRoot, 'perry'), { recursive: true })

  // Missing roster warns and skips
  const withoutRoster = sweep.collectSweepCheckouts({
    includeProjects: false,
    includeVowen: true,
    positional: [path.join(dir, 'custom')],
    projectsRoot,
    repoRoot,
  })
  assert.deepEqual([...withoutRoster], [path.join(dir, 'custom')])
  assert.ok(mockState.logs.some(entry => entry.level === 'warn'))

  // With roster and --projects
  const rosterPath = path.join(
    repoRoot,
    '.claude/skills/vowen/_shared/vowen-repos.json',
  )
  mkdirSync(path.dirname(rosterPath), { recursive: true })
  writeFileSync(
    rosterPath,
    JSON.stringify({
      repos: [
        'alpha',
        { name: 'beta' },
        '',
        '.',
        '..',
        'bad/path',
        { name: 42 },
      ],
    }),
  )
  const withBoth = sweep.collectSweepCheckouts({
    includeProjects: true,
    includeVowen: true,
    positional: [],
    projectsRoot,
    repoRoot,
  })
  assert.deepEqual(
    [...withBoth].toSorted(),
    [
      path.join(projectsRoot, 'alpha'),
      path.join(projectsRoot, 'beta'),
      path.join(projectsRoot, 'perry'),
      path.join(projectsRoot, 'vowen'),
    ].toSorted(),
  )

  assert.deepEqual(sweep.sweepRosterNames(null), [])
  assert.deepEqual(sweep.sweepRosterNames({}), [])
  assert.deepEqual(sweep.sweepRosterNames({ repos: 'bad' }), [])
  assert.deepEqual(
    sweep.sweepRosterNames({ repos: ['one', { name: 'two' }, null] }),
    ['one', 'two'],
  )
})

test('sweepTargetDirs reports fresh, dry-run stale, and deletes stale targets', async t => {
  const dir = makeTempDir(t, 'vowen-rts-sweep-')
  const freshRepo = createRustCheckout(dir, 'fresh')
  const staleRepo = createRustCheckout(dir, 'stale')
  const noTargetRepo = createRustCheckout(dir, 'notarget', {
    withTarget: false,
  })
  const raceRepo = createRustCheckout(dir, 'race')

  const nowMs = 1_700_000_000_000
  const freshDate = new Date(nowMs - DAY_MS)
  const staleDate = new Date(nowMs - 10 * DAY_MS)
  utimesSync(freshRepo.target, freshDate, freshDate)
  utimesSync(staleRepo.target, staleDate, staleDate)
  utimesSync(raceRepo.target, staleDate, staleDate)

  mockState.spawnSync = () => ({ status: 0, stdout: '12M\t/tmp/target\n' })
  // Simulate raceRepo.target vanishing between targetOf() and targetIdentity()
  let raceSeen = 0
  mockState.fsOverrides.lstatSync = target => {
    if (target === raceRepo.target) {
      raceSeen += 1
      if (raceSeen === 2) {
        throw new Error('ENOENT')
      }
    }
    return realLstatSync(target)
  }

  const dryTally = await sweep.sweepTargetDirs({
    checkouts: [
      freshRepo.checkout,
      staleRepo.checkout,
      noTargetRepo.checkout,
      raceRepo.checkout,
    ],
    mode: 'dry-run',
    nowMs,
    staleDays: 7,
  })
  assert.deepEqual(dryTally, { fresh: 1, stale: 1, swept: 0 })

  mockState.fsOverrides.lstatSync = undefined
  mockState.logs = []
  mockState.spawnSync = (_cmd, args) => {
    if (args?.[0] === '-sh') {
      return { status: 0, stdout: '12M\t/tmp/target\n' }
    }
    return { status: 0, stdout: 'zsh\n' }
  }
  const deleteTally = await sweep.sweepTargetDirs({
    checkouts: [freshRepo.checkout, staleRepo.checkout],
    mode: 'delete',
    nowMs,
    staleDays: 7,
  })
  assert.deepEqual(deleteTally, { fresh: 1, stale: 1, swept: 1 })
  assert.ok(mockState.logs.some(entry => entry.level === 'success'))
})

test('parseSweepArgs parses valid flags and rejects invalid combinations', () => {
  assert.deepEqual(
    { ...sweep.parseSweepArgs(['./crate', '--fix', '--stale-days', '14']) },
    {
      fix: true,
      positional: ['./crate'],
      projects: false,
      requiredFreeBytes: undefined,
      staleDays: 14,
      vowen: false,
    },
  )
  assert.deepEqual(
    { ...sweep.parseSweepArgs(['--vowen', '--ensure-free', '2GiB']) },
    {
      fix: false,
      positional: [],
      projects: false,
      requiredFreeBytes: 2 * GIB_BYTES,
      staleDays: 7,
      vowen: true,
    },
  )

  assert.throws(
    () => sweep.parseSweepArgs(['--vowen', '--stale-days', '']),
    RangeError,
  )
  assert.throws(
    () => sweep.parseSweepArgs(['--vowen', '--stale-days', 'abc']),
    RangeError,
  )
  assert.throws(
    () => sweep.parseSweepArgs(['--vowen', '--ensure-free', 'nope']),
    RangeError,
  )
  assert.throws(
    () =>
      sweep.parseSweepArgs([
        '--vowen',
        '--ensure-free',
        '1GiB',
        '--stale-days',
        '3',
      ]),
    /cannot be combined/,
  )
  assert.throws(() => sweep.parseSweepArgs(['--fix']), /no scope/)
})

test('main handles stale sweep, empty checkouts, and --ensure-free dry-run/fix branches in temp projectsRoot', async t => {
  const root = makeTempDir(t, 'vowen-rts-main-')
  const projectsRoot = path.join(root, 'projects')
  const repoRoot = path.join(projectsRoot, 'vowen')
  const scriptPath = path.join(repoRoot, '.vowen/scripts/rust-target-sweep.mts')
  mkdirSync(path.dirname(scriptPath), { recursive: true })

  const crate = createRustCheckout(projectsRoot, 'crate-one')
  const oldDate = new Date(Date.now() - 10 * DAY_MS)
  utimesSync(crate.target, oldDate, oldDate)

  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })

  // 1. --ensure-free already met
  mockState.scriptFilePath = scriptPath
  mockState.getScriptArgs = () => [crate.checkout, '--ensure-free', '1GiB']
  mockState.fsOverrides.statfsSync = () => ({
    bavail: 1_000_000n,
    bsize: 4096n,
  })
  await sweep.main()
  assert.ok(
    mockState.logs.some(
      entry =>
        entry.level === 'success' && entry.message.includes('already meets'),
    ),
  )

  // 2. --ensure-free refused when Rust build active
  mockState.logs = []
  mockState.fsOverrides.statfsSync = () => ({ bavail: 10n, bsize: 4096n })
  mockState.spawnSync = () => ({ status: 0, stdout: 'cargo\n' })
  await assert.rejects(() => sweep.main(), /Cargo, rustc, or ra-jit is active/)

  // 3. --vowen with missing roster -> checkouts.size === 0
  mockState.logs = []
  process.exitCode = 0
  mockState.getScriptArgs = () => ['--vowen']
  await sweep.main()
  assert.equal(process.exitCode, 1)
  assert.ok(mockState.logs.some(entry => entry.level === 'fail'))

  // 4. --ensure-free dry-run unmet -> exitCode 1
  mockState.logs = []
  process.exitCode = 0
  mockState.getScriptArgs = () => [crate.checkout, '--ensure-free', '2GiB']
  mockState.fsOverrides.statfsSync = () => ({ bavail: 10n, bsize: 4096n })
  mockState.spawnSync = (cmd, args) => {
    if (cmd === 'ps') {
      return { status: 0, stdout: 'zsh\n' }
    }
    if (args?.[0] === '-sk') {
      return { status: 0, stdout: `1024\t${crate.target}\n` }
    }
    return { status: 0, stdout: '' }
  }
  await sweep.main()
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(
      entry =>
        entry.level === 'fail' && entry.message.includes('rerun with --fix'),
    ),
  )

  // 5. --ensure-free --fix unmet -> exitCode 1 with different message
  mockState.logs = []
  process.exitCode = 0
  mockState.getScriptArgs = () => [
    crate.checkout,
    '--ensure-free',
    '2GiB',
    '--fix',
  ]
  await sweep.main()
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(
      entry =>
        entry.level === 'fail' &&
        entry.message.includes('after sweeping every eligible target'),
    ),
  )

  // 6. Standard stale sweep (dry-run then --fix)
  mkdirSync(crate.target, { recursive: true })
  utimesSync(crate.target, oldDate, oldDate)
  mockState.logs = []
  process.exitCode = 0
  mockState.getScriptArgs = () => ['--projects']
  mockState.spawnSync = () => ({ status: 0, stdout: '1M\t/tmp\n' })
  await sweep.main()
  assert.ok(mockState.logs.some(entry => entry.message.includes('(dry-run)')))

  mockState.logs = []
  mockState.getScriptArgs = () => ['--projects', '--fix']
  mockState.spawnSync = (cmd, args) => {
    if (cmd === 'du' && args?.[0] === '-sh') {
      return { status: 0, stdout: '1M\t/tmp\n' }
    }
    return { status: 0, stdout: 'zsh\n' }
  }
  await sweep.main()
  assert.ok(
    mockState.logs.some(entry => entry.message.includes('(delete failed?)')),
  )
})

test('CLI entrypoint handles --describe, --help, and mocked dry-run execution', t => {
  const dir = makeTempDir(t, 'vowen-rts-cli-')
  const crate = createRustCheckout(dir, 'cli-crate')

  const describeRes = nodeSpawnSync(
    process.execPath,
    [SWEEP_PATH, '--describe'],
    {
      encoding: 'utf8',
    },
  )
  assert.equal(describeRes.status, 0, describeRes.stderr)
  assert.match(describeRes.stdout, /sweeps stale multi-GB cargo target\/ dirs/)

  const helpRes = nodeSpawnSync(process.execPath, [SWEEP_PATH, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpRes.status, 0, helpRes.stderr)
  assert.match(
    helpRes.stdout,
    /Usage: node \.vowen\/scripts\/rust-target-sweep\.mts/,
  )

  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('/.vowen/scripts/process/child-process.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: "export function spawnSync() { return { status: 0, stdout: '1M\\\\t/tmp\\\\n' } }",
      }
    }
    return nextLoad(url, context)
  },
})
`,
  )

  const cliRes = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, SWEEP_PATH, crate.checkout],
    { encoding: 'utf8' },
  )
  assert.equal(cliRes.status, 0, cliRes.stderr)
  assert.match(cliRes.stdout, /rust-target-sweep summary: 0 swept/)
})
