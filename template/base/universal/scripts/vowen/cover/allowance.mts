import { getScriptArgs } from '../process/script-output.mts'
import {
  closeSync,
  fchmodSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import process from 'node:process'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn } from '@fleet/lib-stable/process/spawn/child'
import { isDeepStrictEqual, parseArgs } from 'node:util'

import type { TestLane } from '../constants/test-budget.mts'
import {
  COVERAGE_EXPIRY_VALUES,
  normalizeCoverageExpiry,
} from '../constants/test-budget.mts'
import type { CoverageBudgetExpiry } from '../constants/test-budget.mts'
import {
  createCoverageBudgetAllowance,
  resolveCoverageBudgets,
} from './budget-allowances.mts'
import { coverConfigPath } from './discovery.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { strictDeleteSync } from '../fs/strict.mts'
import { sharedScriptsKeelFormatMtsPath } from '../paths/util.mts'

export interface CoverageAllowanceUpdate {
  expires?: CoverageBudgetExpiry | undefined
  lane: TestLane
  remove?: boolean | undefined
  maxMs?: number | undefined
  reason?: string | undefined
  today?: string | undefined
  measuredMs?: number | undefined
  node?: string | undefined
  platform?: string | undefined
  runId?: string | undefined
}

function coverageAllowanceInputError(
  where: string,
  saw: string,
  wanted: string,
): Error {
  return new Error(
    `Coverage allowance input is invalid.\nWhere: ${where}.\nSaw: ${saw}; wanted ${wanted}.\n` +
      'Fix: run pnpm run cover:allowance --help, then correct the arguments or existing member configuration.',
  )
}

function coverageConfigObject(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function updateCoverageAllowanceConfig(
  settings: unknown,
  config: CoverageAllowanceUpdate,
): Record<string, unknown> {
  const opts = { __proto__: null, ...config } as typeof config
  if (!coverageConfigObject(settings)) {
    throw coverageAllowanceInputError(
      'repository configuration',
      'a non-object value',
      'an object',
    )
  }
  const cover = settings['cover'] ?? {}
  if (!coverageConfigObject(cover)) {
    throw coverageAllowanceInputError(
      'cover configuration',
      'a non-object value',
      'an object',
    )
  }
  const existing = cover['budgetAllowances'] ?? {}
  if (!coverageConfigObject(existing)) {
    throw coverageAllowanceInputError(
      'cover.budgetAllowances',
      'a non-object value',
      'an object',
    )
  }
  const allowances: Record<string, unknown> = { __proto__: null, ...existing }
  if (opts.remove) {
    delete allowances[opts.lane]
  } else {
    if (opts.maxMs === undefined || opts.reason === undefined) {
      throw coverageAllowanceInputError(
        'command arguments',
        'missing maximum or reason',
        '--max-ms and --reason',
      )
    }
    allowances[opts.lane] = createCoverageBudgetAllowance(
      opts.maxMs,
      opts.reason,
      {
        today: opts.today,
        expires: opts.expires,
        measuredMs: opts.measuredMs,
        node: opts.node,
        platform: opts.platform,
        runId: opts.runId,
      },
    )
  }
  if (!opts.remove) {
    const vitest = settings['vitest']
    const configuredFast = coverageConfigObject(vitest)
      ? vitest['testBudgetMs']
      : undefined
    resolveCoverageBudgets({
      allowances: { [opts.lane]: allowances[opts.lane] },
      configuredFast:
        typeof configuredFast === 'number' ? configuredFast : undefined,
      today: opts.today,
    })
  }
  return {
    __proto__: null,
    ...settings,
    cover: { __proto__: null, ...cover, budgetAllowances: allowances },
  }
}

export async function writeCoverageAllowance(
  update: CoverageAllowanceUpdate,
  options: { beforeWrite?: (() => void) | undefined } = {},
): Promise<void> {
  const filename = coverConfigPath(REPO_ROOT)
  if (filename === undefined) {
    throw new Error(
      'Coverage allowance configuration is missing. Where: repository root. Saw: no existing member configuration; wanted an existing config. Fix: configure the member before setting an allowance.',
    )
  }
  const before = readFileSync(filename, 'utf8')
  const stat = lstatSync(filename)
  if (!stat.isFile()) {
    throw coverageAllowanceInputError(
      filename,
      'a non-regular configuration file',
      'a regular configuration file',
    )
  }
  const config = JSON.parse(before) as unknown
  const updated = updateCoverageAllowanceConfig(config, update)
  const source = `${JSON.stringify(updated, null, 2)}\n`
  const formatter = spawn(
    process.execPath,
    [
      sharedScriptsKeelFormatMtsPath(REPO_ROOT),
      `--stdin-filepath=${filename}`,
    ],
    { cwd: REPO_ROOT, stdio: ['pipe', 'pipe', 'inherit'], stdioString: true },
  )
  formatter.process?.stdin?.end(source)
  const { stdout } = await formatter
  if (!isDeepStrictEqual(JSON.parse(stdout), JSON.parse(source))) {
    throw coverageAllowanceInputError(
      filename,
      'formatter output changed configuration values',
      'formatting that preserves configuration values',
    )
  }
  const formatted = stdout.endsWith('\n') ? stdout : `${stdout}\n`
  replaceCoverageAllowance({
    filename,
    before,
    mode: stat.mode,
    formatted,
    beforeWrite: options.beforeWrite,
  })
}

function replaceCoverageAllowance(config: {
  filename: string
  before: string
  mode: number
  formatted: string
  beforeWrite?: (() => void) | undefined
}): void {
  const { filename, before, mode, formatted, beforeWrite } = config
  const candidate = `${filename}.${crypto.randomUUID()}.tmp`
  let descriptor: number | undefined = openSync(candidate, 'wx', mode & 0o777)
  let committed = false
  try {
    writeFileSync(descriptor, formatted, 'utf8')
    fchmodSync(descriptor, mode & 0o777)
    closeSync(descriptor)
    descriptor = undefined
    const current = lstatSync(filename)
    if (
      !current.isFile() ||
      current.mode !== mode ||
      readFileSync(filename, 'utf8') !== before
    ) {
      throw coverageAllowanceInputError(
        filename,
        'configuration changed during formatting',
        'unchanged configuration before replacement',
      )
    }
    beforeWrite?.()
    renameSync(candidate, filename)
    committed = true
  } finally {
    if (descriptor !== undefined) {
      closeSync(descriptor)
    }
    if (!committed) {
      strictDeleteSync(candidate, { base: path.dirname(filename) })
    }
  }
}

export async function main(
  options?: { argv?: string[] | undefined } | undefined,
): Promise<void> {
  const opts = { __proto__: null, ...options } as typeof options
  const { values, positionals } = parseArgs({
    args: opts?.argv ?? getScriptArgs(),
    allowPositionals: true,
    strict: true,
    options: {
      'max-ms': { type: 'string' },
      expires: { type: 'string' },
      reason: { type: 'string' },
      remove: { type: 'boolean' },
    },
  })
  const { 0: lane } = positionals
  if (
    positionals.length !== 1 ||
    (lane !== 'fast' && lane !== 'mid' && lane !== 'slow')
  ) {
    throw coverageAllowanceInputError(
      'command arguments',
      JSON.stringify(positionals),
      'exactly one lane: fast, mid, or slow',
    )
  }
  if (
    values.remove &&
    (values['max-ms'] !== undefined ||
      values.reason !== undefined ||
      values.expires !== undefined)
  ) {
    throw coverageAllowanceInputError(
      'command arguments',
      '--remove with maximum or reason',
      '--remove alone after the lane',
    )
  }
  await writeCoverageAllowance({
    expires: normalizeCoverageExpiry(values.expires),
    lane,
    remove: values.remove,
    maxMs:
      values['max-ms'] === undefined ? undefined : Number(values['max-ms']),
    reason: values.reason,
  })
}

const SCRIPT_META = {
  describe:
    'sets or removes a measured coverage budget allowance in the existing member configuration',
  help: `Usage: pnpm run cover:allowance <fast|mid|slow> --max-ms <integer> --reason <text>
       pnpm run cover:allowance <fast|mid|slow> --remove

Use --expires ${COVERAGE_EXPIRY_VALUES.join('|')}. auto, yes, and default select one calendar month; never, infinity, and no select no expiry. Values ignore case.
The command validates the selected new allowance before writing.
It does not stage or commit the configuration.`,
  json: 'result' as const,
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
