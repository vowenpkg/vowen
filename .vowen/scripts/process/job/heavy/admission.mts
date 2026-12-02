import { AsyncLocalStorage } from 'node:async_hooks'
import crypto from 'node:crypto'
import {
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import {
  readLiveActiveRunPids,
  registerActiveRun,
  unregisterActiveRun,
} from '../../active-run-marker.mts'
import {
  evaluateHostMemory,
  hostMemoryStatus,
  sampleHostMemory,
} from '../../memory/host.mts'
import { ScriptExit } from '../../script-result.mts'
import { assertDeletableTarget } from '../../../fs/strict.mts'
import { REPO_ROOT } from '../../../paths.mts'
import {
  isHeavyJobAncestor,
  isHeavyJobProcessAlive,
  parseHeavyJobOwner,
  readHeavyJobProcesses,
} from './owner.mts'
import type { HeavyJobOwner, HeavyJobProcess } from './owner.mts'
import type {
  HostMemoryEvaluation,
  HostMemorySnapshot,
} from '../../memory/host.mts'

export const HEAVY_JOB_OWNER_ENV = 'VOWEN_HEAVY_JOB_OWNER'
export const HEAVY_JOB_BUSY_EXIT_CODE = 75
const MAX_OWNER_BYTES = 16 * 1024
const MAX_PARTICIPANTS = 1024
interface HeavyJobScope {
  readonly pending: Set<Promise<unknown>>
}

let heavyJobContext: AsyncLocalStorage<HeavyJobScope> | undefined
let activeScope: HeavyJobScope | undefined
let runtimeActive = false
const abortController = new AbortController()

function isCI(): boolean {
  return process.env.CI === 'true' || process.env.CI === '1'
}

export function hasHeavyJobAdmission(): boolean {
  return (
    runtimeActive &&
    activeScope !== undefined &&
    heavyJobContext?.getStore() === activeScope
  )
}

export class HeavyJobBusy extends ScriptExit {
  constructor(owner: HeavyJobOwner) {
    super(HEAVY_JOB_BUSY_EXIT_CODE)
    this.message = `Heavy job admission is occupied by ${owner.job} (pid ${owner.pid}) at ${owner.root}. Wanted an available host. Retry when that job finishes.`
  }
}

export class HeavyJobHostMemory extends ScriptExit {
  constructor(evaluation: HostMemoryEvaluation, snapshot: HostMemorySnapshot) {
    super(HEAVY_JOB_BUSY_EXIT_CODE)
    this.message = `Heavy job admission cannot start ${hostMemoryReason(evaluation)}. Saw: ${hostMemoryStatus(snapshot)}. Fix: run pnpm run sweep --resources --json.`
  }
}

export interface HeavyJobConfig {
  readonly job: string
  readonly root?: string | undefined
  readonly directory?: string | undefined
  readonly pid?: number | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly ci?: boolean | undefined
  readonly alive?: ((pid: number) => boolean) | undefined
  readonly processes?: (() => Promise<HeavyJobProcess[]>) | undefined
  readonly activePids?: (() => ReadonlySet<number>) | undefined
  readonly hostSample?: (() => HostMemorySnapshot) | undefined
  readonly resourceWatch?:
    | Pick<
        HostMemoryWatchOptions,
        | 'intervalMs'
        | 'onBlocked'
        | 'onSample'
        | 'setInterval'
        | 'clearInterval'
      >
    | undefined
}

export interface HeavyJobLease {
  readonly owned: boolean
  release(): void
}

export interface HostMemoryWatchOptions {
  readonly initialSnapshot: HostMemorySnapshot
  readonly sample: () => HostMemorySnapshot
  readonly intervalMs?: number | undefined
  readonly onBlocked?:
    | ((evaluation: HostMemoryEvaluation, snapshot: HostMemorySnapshot) => void)
    | undefined
  readonly onSample?:
    | ((evaluation: HostMemoryEvaluation, snapshot: HostMemorySnapshot) => void)
    | undefined
  readonly setInterval?:
    | ((callback: () => void, intervalMs: number) => unknown)
    | undefined
  readonly clearInterval?: ((timer: unknown) => void) | undefined
}

export interface HostMemoryWatch {
  stop(): void
}

interface OwnerRecord {
  readonly owner: HeavyJobOwner
  readonly file: string
}

export function heavyJobDirectory(): string {
  return path.join(os.homedir(), '.vowen', '_runtime', 'heavy-job')
}

function readOwner(directory: string, token: string): OwnerRecord {
  const file = path.join(directory, token)
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.size > MAX_OWNER_BYTES) {
    throw new Error(
      'Heavy job owner is not a bounded regular file. Inspect the per-user admission state.',
    )
  }
  const owner = parseHeavyJobOwner(JSON.parse(readFileSync(file, 'utf8')))
  if (!owner || token !== owner.token) {
    throw new Error(
      'Heavy job ownership is invalid. Inspect the per-user admission state before retrying.',
    )
  }
  return { owner, file }
}

function readOwners(directory: string): OwnerRecord[] {
  if (!lstatSync(directory).isDirectory()) {
    throw new Error(
      'Heavy job admission path is not a directory. Inspect the per-user admission state.',
    )
  }
  const files = readdirSync(directory)
  if (!files.length || files.length > MAX_PARTICIPANTS) {
    throw new Error(
      'Heavy job ownership is unverified. Inspect the per-user admission state before retrying.',
    )
  }
  return files.map(token => readOwner(directory, token))
}

function removeOwner(directory: string, file: string): void {
  assertDeletableTarget(file, { base: directory })
  try {
    // oxlint-disable-next-line vowen/prefer-safe-delete -- retain ENOENT
    unlinkSync(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error
    }
  }
  assertDeletableTarget(directory, { base: path.dirname(directory) })
  try {
    // oxlint-disable-next-line vowen/prefer-safe-delete -- nonrecursive
    rmdirSync(directory)
  } catch (error) {
    if (
      !['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(
        (error as NodeJS.ErrnoException).code ?? '',
      )
    ) {
      throw error
    }
  }
}

function publishOwner(staging: string, directory: string): boolean {
  try {
    renameSync(staging, directory)
    return true
  } catch (error) {
    if (
      !['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(
        (error as NodeJS.ErrnoException).code ?? '',
      )
    ) {
      throw error
    }
    return false
  }
}

function ownerLease(config: {
  directory: string
  token: string
  env: NodeJS.ProcessEnv
  previous: string | undefined
  owned: boolean
}): HeavyJobLease {
  const { directory, token, env, previous, owned } = config
  env[HEAVY_JOB_OWNER_ENV] = token
  let released = false
  return {
    owned,
    release() {
      if (released) {
        return
      }
      released = true
      if (env[HEAVY_JOB_OWNER_ENV] === token) {
        if (previous === undefined) {
          delete env[HEAVY_JOB_OWNER_ENV]
        } else {
          env[HEAVY_JOB_OWNER_ENV] = previous
        }
      }
      removeOwner(directory, path.join(directory, token))
    },
  }
}

async function assertExistingRuns(
  config: HeavyJobConfig,
  pid: number,
): Promise<void> {
  const active = [...(config.activePids ?? readLiveActiveRunPids)()].filter(
    activePid => activePid !== pid,
  )
  if (!active.length) {
    return
  }
  const rows = await (config.processes ?? readHeavyJobProcesses)()
  const peer = active.find(
    activePid => !isHeavyJobAncestor(activePid, pid, rows),
  )
  if (peer !== undefined) {
    throw new HeavyJobBusy({
      pid: peer,
      token: '',
      job: 'coverage or build',
      root: 'the shared active-run registry',
    })
  }
}

async function joinOwner(config: {
  records: OwnerRecord[]
  admissionConfig: HeavyJobConfig
  previous: string | undefined
  pid: number
  directory: string
  stagedOwner: string
  token: string
}): Promise<boolean> {
  const {
    records,
    admissionConfig,
    previous,
    pid,
    directory,
    stagedOwner,
    token,
  } = config
  const parent = records.find(record => record.owner.token === previous)
  if (!parent) {
    return false
  }
  const identity = lstatSync(directory, { bigint: true })
  const rows = await (admissionConfig.processes ?? readHeavyJobProcesses)()
  if (!isHeavyJobAncestor(parent.owner.pid, pid, rows)) {
    return false
  }
  const file = path.join(directory, token)
  linkSync(stagedOwner, file)
  const current = lstatSync(directory, { bigint: true })
  if (identity.dev !== current.dev || identity.ino !== current.ino) {
    removeOwner(directory, file)
    throw new Error(
      'Heavy job ownership changed during nested admission. Retry after the current job finishes.',
    )
  }
  return true
}

export async function acquireHeavyJob(
  config: HeavyJobConfig,
): Promise<HeavyJobLease> {
  if (config.ci ?? isCI()) {
    return { owned: false, release() {} }
  }
  const directory = config.directory ?? heavyJobDirectory()
  const parent = path.dirname(directory)
  mkdirSync(parent, { recursive: true, mode: 0o700 })
  const pid = config.pid ?? process.pid
  const env = config.env ?? process.env
  const previous = env[HEAVY_JOB_OWNER_ENV]
  const alive = config.alive ?? isHeavyJobProcessAlive
  const token = crypto.randomBytes(16).toString('hex')
  const owner: HeavyJobOwner = {
    pid,
    token,
    job: config.job,
    root: config.root ?? REPO_ROOT,
  }
  const staging = mkdtempSync(path.join(parent, '.heavy-job-'))
  const stagedOwner = path.join(staging, token)
  try {
    writeFileSync(stagedOwner, JSON.stringify(owner), {
      mode: 0o600,
      flag: 'wx',
    })
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (publishOwner(staging, directory)) {
        try {
          await assertExistingRuns(config, pid)
        } catch (error) {
          removeOwner(directory, path.join(directory, token))
          throw error
        }
        return ownerLease({ directory, token, env, previous, owned: true })
      }
      const records = readOwners(directory)
      const living = records.filter(record => alive(record.owner.pid))
      if (!living.length) {
        for (const record of records) {
          removeOwner(directory, record.file)
        }
        continue
      }
      if (
        await joinOwner({
          records: living,
          admissionConfig: config,
          previous,
          pid,
          directory,
          stagedOwner,
          token,
        })
      ) {
        return ownerLease({ directory, token, env, previous, owned: false })
      }
      throw new HeavyJobBusy(living[0]!.owner)
    }
    throw new Error(
      'Heavy job admission changed during acquisition. Retry after the current job finishes.',
    )
  } finally {
    removeOwner(staging, stagedOwner)
  }
}

export interface HeavyJobRunConfig<T> extends HeavyJobConfig {
  readonly run: () => Promise<T>
  readonly register?: typeof registerActiveRun | undefined
  readonly unregister?: typeof unregisterActiveRun | undefined
}

export async function withHeavyJob<T>(
  config: HeavyJobRunConfig<T>,
): Promise<T> {
  if (config.ci ?? isCI()) {
    return await config.run()
  }
  if (hasHeavyJobAdmission()) {
    const scope = activeScope!
    const pending = Promise.resolve().then(config.run)
    scope.pending.add(pending)
    try {
      return await pending
    } finally {
      scope.pending.delete(pending)
    }
  }
  if (runtimeActive) {
    throw new HeavyJobBusy({
      pid: process.pid,
      token: '',
      job: 'another invocation in this process',
      root: REPO_ROOT,
    })
  }
  runtimeActive = true
  try {
    const lease = await acquireHeavyJob(config)
    return await runAdmittedJob(config, lease)
  } finally {
    activeScope = undefined
    runtimeActive = false
  }
}

async function runAdmittedJob<T>(
  config: HeavyJobRunConfig<T>,
  lease: HeavyJobLease,
): Promise<T> {
  let signal: NodeJS.Signals | undefined
  function stop(next: NodeJS.Signals): void {
    signal = next
    abortController.abort()
  }
  function cleanup(): void {
    try {
      ;(config.unregister ?? unregisterActiveRun)()
    } finally {
      lease.release()
    }
  }
  function interrupt(): void {
    stop('SIGINT')
  }
  function terminate(): void {
    stop('SIGTERM')
  }
  process.once('exit', cleanup)
  process.on('SIGINT', interrupt)
  process.on('SIGTERM', terminate)
  try {
    const initialMemory = assertHostMemory(config)
    ;(config.register ?? registerActiveRun)()
    const memoryWatch = startHeavyJobMemoryWatch(config, initialMemory)
    heavyJobContext ??= new AsyncLocalStorage<HeavyJobScope>()
    const scope: HeavyJobScope = { pending: new Set() }
    activeScope = scope
    try {
      return await heavyJobContext.run(scope, config.run)
    } finally {
      memoryWatch?.stop()
      while (scope.pending.size) {
        await Promise.allSettled(scope.pending)
      }
    }
  } finally {
    process.removeListener('exit', cleanup)
    process.removeListener('SIGINT', interrupt)
    process.removeListener('SIGTERM', terminate)
    try {
      cleanup()
    } finally {
      if (signal) {
        process.kill(process.pid, signal)
      }
    }
  }
}

export function assertHostMemory(config: HeavyJobConfig): HostMemorySnapshot {
  const snapshot = (config.hostSample ?? sampleHostMemory)()
  const evaluation = evaluateHostMemory(snapshot)
  if (evaluation.state !== 'safe') {
    throw new HeavyJobHostMemory(evaluation, snapshot)
  }
  return snapshot
}

export function startHostMemoryWatch(
  options: HostMemoryWatchOptions,
): HostMemoryWatch {
  const intervalMs = options.intervalMs ?? 10_000
  const setTimer =
    options.setInterval ??
    ((callback, milliseconds) => setInterval(callback, milliseconds))
  const clearTimer =
    options.clearInterval ??
    (timer => clearInterval(timer as ReturnType<typeof setInterval>))
  const onSample = options.onSample ?? (() => undefined)
  const onBlocked =
    options.onBlocked ??
    ((_evaluation, snapshot) => {
      console.error(
        `Coverage stopped under host pressure. Saw: ${hostMemoryStatus(snapshot)}.`,
      )
      process.kill(process.pid, 'SIGTERM')
    })
  let stopped = false
  let previousStatus = `${evaluateHostMemory(options.initialSnapshot).state}/${hostMemoryStatus(options.initialSnapshot)}`

  const inspect = (): void => {
    if (stopped) {
      return
    }
    let snapshot: HostMemorySnapshot
    try {
      snapshot = options.sample()
    } catch {
      snapshot = {
        platform: options.initialSnapshot.platform,
        pressure: 'unknown',
        sampledAt: Date.now(),
        sensors: [],
      }
    }
    const evaluation = evaluateHostMemory(snapshot)
    const status = `${evaluation.state}/${hostMemoryStatus(snapshot)}`
    if (status !== previousStatus) {
      onSample(evaluation, snapshot)
    }
    previousStatus = status
    if (evaluation.state !== 'safe') {
      stopped = true
      clearTimer(timer)
      onBlocked(evaluation, snapshot)
    }
  }

  const timer = setTimer(inspect, Math.max(1000, intervalMs))
  onSample(evaluateHostMemory(options.initialSnapshot), options.initialSnapshot)
  if (
    timer &&
    typeof timer === 'object' &&
    'unref' in timer &&
    typeof timer.unref === 'function'
  ) {
    timer.unref()
  }
  return {
    stop() {
      if (stopped) {
        return
      }
      stopped = true
      clearTimer(timer)
    },
  }
}

export function startHeavyJobMemoryWatch(
  config: HeavyJobConfig,
  initialSnapshot: HostMemorySnapshot,
): HostMemoryWatch | undefined {
  if (config.job !== 'coverage') {
    return undefined
  }
  return startHostMemoryWatch({
    initialSnapshot,
    sample: config.hostSample ?? sampleHostMemory,
    ...config.resourceWatch,
  })
}

function hostMemoryReason(evaluation: HostMemoryEvaluation): string {
  if (evaluation.metric === 'pressure') {
    return 'during host pressure'
  }
  if (evaluation.metric === 'headroom') {
    return 'with insufficient host headroom'
  }
  return 'without valid host telemetry'
}
