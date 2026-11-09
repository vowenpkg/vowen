import { Buffer } from 'node:buffer'
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readSync,
  statfsSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import { getScriptArgs } from '../../process/script-output.mts'
import type { ScriptResult } from '../../process/script-result.mts'

function isObject(value: unknown): value is { [key: PropertyKey]: unknown } {
  return value !== null && typeof value === 'object'
}

const MAX_STATE_BYTES = 4_194_304
const MIN_CPU_COUNT = 4
const MIB_BYTES = 1_048_576
const MIN_CPU_MEMORY_MIB = 15_000
const MODEL_COUNTERS = [
  'performance_class',
  'model_crash_count',
  'timeout_count',
] as const
const MODEL_FLAGS = new Set([
  'gemma4-for-built-in-ai@1',
  'optimization-guide-on-device-model@1',
  'optimization-guide-on-device-model@2',
  'prompt-api-for-gemini-nano@1',
])

export function selectOdaiModelState(value: unknown) {
  const root = isObject(value) ? value : {}
  const guide = isObject(root['optimization_guide'])
    ? root['optimization_guide']
    : {}
  const model = isObject(guide['on_device']) ? guide['on_device'] : {}
  const browser = isObject(root['browser']) ? root['browser'] : {}
  const flags = browser['enabled_labs_experiments']
  const counters: Partial<Record<(typeof MODEL_COUNTERS)[number], number>> = {}
  for (const key of MODEL_COUNTERS) {
    const count = model[key]
    if (typeof count === 'number' && Number.isSafeInteger(count)) {
      counters[key] = count
    }
  }
  const policy = guide['gen_ai_local_foundational_model_settings']
  return {
    __proto__: null,
    counters,
    flags: Array.isArray(flags)
      ? [...MODEL_FLAGS].filter(flag => flags.includes(flag))
      : [],
    enterprisePolicy:
      typeof policy === 'number' && Number.isSafeInteger(policy)
        ? policy
        : 'unknown',
  }
}

function readModelState(profileDir: string) {
  let descriptor: number | undefined
  try {
    descriptor = openSync(
      path.join(profileDir, 'Local State'),
      constants.O_RDONLY | constants.O_NONBLOCK,
    )
    if (!fstatSync(descriptor).isFile()) {
      return { __proto__: null, status: 'unreadable' as const }
    }
    const buffer = Buffer.alloc(MAX_STATE_BYTES + 1)
    let size = 0
    while (size < buffer.length) {
      const count = readSync(
        descriptor,
        buffer,
        size,
        buffer.length - size,
        size,
      )
      if (count === 0) {
        break
      }
      size += count
    }
    if (size > MAX_STATE_BYTES) {
      return { __proto__: null, status: 'oversized' as const }
    }
    const value: unknown = JSON.parse(buffer.subarray(0, size).toString('utf8'))
    if (!isObject(value) || Array.isArray(value)) {
      return { __proto__: null, status: 'invalid' as const }
    }
    return {
      __proto__: null,
      status: 'read' as const,
      model: selectOdaiModelState(value),
    }
  } catch {
    return { __proto__: null, status: 'unreadable' as const }
  } finally {
    if (descriptor !== undefined) {
      closeSync(descriptor)
    }
  }
}

export function collectOdaiDiagnostics(profileDir: string) {
  let freeDiskBytes: number | null = null
  try {
    const disk = statfsSync(profileDir)
    freeDiskBytes = disk.bavail * disk.bsize
  } catch {}
  return {
    __proto__: null,
    cpuCount: os.cpus().length,
    availableParallelism: os.availableParallelism(),
    totalMemoryBytes: os.totalmem(),
    freeMemoryBytes: os.freemem(),
    freeDiskBytes,
    state: readModelState(profileDir),
  }
}

export function main(argv: string[]): ScriptResult {
  const { values } = parseArgs({
    args: argv,
    options: {
      'check-capacity': { type: 'boolean' },
      json: { type: 'boolean' },
      profile: { type: 'string' },
    },
    strict: true,
  })
  const profileDir = values.profile ?? getEnvValue('ODAI_CHROME_USER_DATA_DIR')
  if (!profileDir) {
    throw new Error(
      'Odai diagnostics require the model profile. Set ODAI_CHROME_USER_DATA_DIR or pass --profile <directory>.',
    )
  }
  const data = collectOdaiDiagnostics(profileDir)
  if (
    values['check-capacity'] &&
    (data.cpuCount < MIN_CPU_COUNT ||
      data.totalMemoryBytes < MIN_CPU_MEMORY_MIB * MIB_BYTES)
  ) {
    return {
      exitCode: 1,
      data,
      error:
        'Odai CPU capacity is insufficient on the model cache runner. ' +
        `Saw ${data.cpuCount} CPU cores and ${Math.floor(data.totalMemoryBytes / MIB_BYTES)} MiB RAM; ` +
        `need ${MIN_CPU_COUNT} CPU cores and a 16 GB runner (at least ${MIN_CPU_MEMORY_MIB} MiB OS-visible RAM). ` +
        'Configure the fill and verify jobs with an eligible runner label in cron-weekly-odai-cache.yml.',
    }
  }
  return { exitCode: 0, data }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'reports machine capacity and selected odai model settings; --check-capacity rejects runners below Chrome CPU requirements',
  help: 'Usage: node scripts/vowen/ai/odai/diagnostics.mts [--profile <directory>] [--check-capacity] --json',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(getScriptArgs()), SCRIPT_META)
}
