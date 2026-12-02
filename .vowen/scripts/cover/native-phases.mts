import { readCoverageBudgets } from './budget-allowances.mts'
import type { CoverageBudgetPolicy } from './budget-allowances.mts'
/**
 * Instrumented native compilation and conversion never spend test-execution
 * budgets.
 */
import { performance } from 'node:perf_hooks'
import type {
  LaneCommandResult,
  LaneRunContext,
  NativeTiming,
} from './lane-contract.mts'

export function nativeTestCounts(
  output: string,
): { passed: number; failed: number; total: number } | undefined {
  // Libtest summary: passed count followed by failed count.
  const rust = /test result: .*? (\d+) passed; (\d+) failed/.exec(output)
  // CTest summary: failed count followed by total count.
  const cpp = /(\d+) tests failed out of (\d+)/.exec(output)
  let passed = 0
  let failed = 0
  if (rust) {
    passed = Number(rust[1])
    failed = Number(rust[2])
  } else if (cpp) {
    failed = Number(cpp[1])
    passed = Number(cpp[2]) - failed
  } else {
    passed = [...output.matchAll(/^--- PASS: /gm)].length
    failed = [...output.matchAll(/^--- FAIL: /gm)].length
  }
  return rust !== null || cpp !== null || passed + failed > 0
    ? { passed, failed, total: passed + failed }
    : undefined
}

export type NativeSpeed = 'fast' | 'mid' | 'slow'
export class NativePhases {
  readonly timing: NativeTiming = {
    preparationWallMs: 0,
    reportWallMs: 0,
    executions: [],
    roots: [],
  }
  readonly spentMs: Partial<Record<NativeSpeed, number>>
  readonly policy: CoverageBudgetPolicy
  readonly ctx: LaneRunContext
  constructor(ctx: LaneRunContext) {
    this.ctx = ctx
    this.policy = ctx.budgetPolicy ?? readCoverageBudgets(ctx.repoRoot)
    this.spentMs = ctx.spentMs ?? {}
  }
  requireExecutionBudget(lanes: readonly NativeSpeed[]): boolean {
    if (
      lanes.some(
        lane => this.policy.effectiveMs[lane] > (this.spentMs[lane] ?? 0),
      )
    ) {
      return true
    }
    for (let index = 0, { length } = lanes; index < length; index += 1) {
      const lane = lanes[index]!
      let row = this.timing.executions.find(entry => entry.lane === lane)
      if (!row) {
        row = {
          lane,
          budgetMs: this.policy.effectiveMs[lane],
          wallMs: 0,
          executors: 0,
          timedOut: true,
        }
        this.timing.executions.push(row)
      }
      row.timedOut = true
    }
    this.ctx.logger.error(
      'Native execution budget exhausted before preparation',
    )
    return false
  }
  executedCount(): number {
    return this.timing.executions.reduce(
      (total, row) => total + row.executors,
      0,
    )
  }
  snapshotTests(): Partial<Record<NativeSpeed, number>> {
    const totals: Partial<Record<NativeSpeed, number>> = {}
    for (const row of this.timing.executions) {
      totals[row.lane] = row.tests?.total ?? 0
    }
    return totals
  }
  requireTestsSince(
    before: Partial<Record<NativeSpeed, number>>,
    lanes: readonly NativeSpeed[],
  ): number {
    const totals = this.snapshotTests()
    for (const lane of new Set(lanes)) {
      if ((totals[lane] ?? 0) <= (before[lane] ?? 0)) {
        this.ctx.logger.error(
          'Declared native root has no executed tests in selected lane: ' +
            lane,
        )
        return 1
      }
    }
    return 0
  }
  private now(): number {
    return (this.ctx.now ?? (() => performance.now()))()
  }
  async run(
    phase: 'prepare' | 'report' | NativeSpeed,
    cmd: string,
    args: string[],
    cwd: string,
    env?: NodeJS.ProcessEnv | undefined,
  ): Promise<LaneCommandResult> {
    const execution = phase !== 'prepare' && phase !== 'report'
    let row = execution
      ? this.timing.executions.find(x => x.lane === phase)
      : undefined
    if (execution && !row) {
      row = {
        lane: phase as NativeSpeed,
        budgetMs: this.policy.effectiveMs[phase as NativeSpeed],
        wallMs: 0,
        executors: 0,
        timedOut: false,
      }
      this.timing.executions.push(row)
    }
    const remaining = remainingBudget(row, this.spentMs)
    if (remaining <= 0) {
      row!.timedOut = true
      return {
        exitCode: 124,
        timedOut: true,
        stdout: '',
        stderr: 'Native execution budget exhausted',
      }
    }
    const started = this.now()
    let result: LaneCommandResult
    try {
      result = await this.ctx.runner(cmd, args, {
        cwd,
        env,
        timeoutMs: Math.max(1, Math.ceil(remaining)),
      })
    } catch (error) {
      result = { exitCode: 1, stdout: '', stderr: String(error) }
    }
    const elapsed = Math.max(0, this.now() - started)
    if (row) {
      const spent = (this.spentMs[row.lane] ?? 0) + elapsed
      this.spentMs[row.lane] = spent
      result = accountExecution(row, result, elapsed, spent)
      if (row.timedOut) {
        this.spentMs[row.lane] = Math.max(spent, row.budgetMs)
      }
    } else if (phase === 'prepare') {
      this.timing.preparationWallMs += elapsed
    } else {
      this.timing.reportWallMs += elapsed
    }
    if (result.exitCode !== 0) {
      this.ctx.logger.error(
        result.stderr || result.stdout || 'Native command failed: ' + cmd,
      )
    }
    return result
  }
}

/**
 * Parse assignment-only show-env output without executing shell text.
 */
export function parseCoverageEnv(output: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  const lines = output.trim().split(/\r?\n/)
  for (let index = 0, { length } = lines; index < length; index++) {
    const line = lines[index]!
    if (!line) {
      continue
    }
    // Assignment name and optionally quoted value; optional export and semicolon.
    const match = /^(?:export )?([A-Za-z_][A-Za-z0-9_]*)=(.*?);?$/.exec(line)
    if (!match) {
      throw new Error('Unsupported cargo llvm-cov show-env assignment')
    }
    let value = match[2]!
    if (value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1)
      // Reject unescaped shell interpolation; escaped markers remain literal data.
      if (/(^|[^\\])[$\x60]/.test(value)) {
        throw new Error('Unresolved expansion in coverage environment')
      }
      value = value.replace(/\\(["\\$\x60])/g, '$1')
    } else if (value.startsWith("'") && value.endsWith("'")) {
      value = value.slice(1, -1)
      if (value.includes("'")) {
        throw new Error('Unsupported coverage environment quoting')
      }
    } else if (!/^[A-Za-z0-9_.,/:@%=+-]*$/.test(value)) {
      throw new Error('Unsupported coverage environment value')
    }
    env[match[1]!] = value
  }
  if (
    !(env['RUSTFLAGS'] || env['__CARGO_LLVM_COV_RUSTC_WRAPPER_RUSTFLAGS']) ||
    !env['LLVM_PROFILE_FILE']
  ) {
    throw new Error('Coverage environment is incomplete')
  }
  return env
}

export function jsonLines(output: string): unknown[] {
  return output
    .split(/\r?\n/)
    .filter(Boolean)
    .map(line => JSON.parse(line) as unknown)
}

function accountExecution(
  row: NativeTiming['executions'][number],
  result: LaneCommandResult,
  elapsed: number,
  spent: number,
): LaneCommandResult {
  row.wallMs += elapsed
  row.executors++
  const tests = nativeTestCounts(result.stdout)
  if (tests) {
    row.tests ??= { passed: 0, failed: 0, total: 0 }
    row.tests.passed += tests.passed
    row.tests.failed += tests.failed
    row.tests.total += tests.total
  } else if (result.exitCode === 0) {
    result = {
      ...result,
      exitCode: 1,
      stderr:
        result.stderr + '\nNative executor returned no test-count evidence',
    }
  }
  if (result.timedOut || spent > row.budgetMs) {
    row.timedOut = true
    result = { ...result, exitCode: 124, timedOut: true }
  }

  return result
}

function remainingBudget(
  row: NativeTiming['executions'][number] | undefined,
  spent: Partial<Record<NativeSpeed, number>>,
): number {
  if (!row) {
    return 30 * 60 * 1000
  }
  if (row.timedOut) {
    return 0
  }
  return row.budgetMs - (spent[row.lane] ?? 0)
}
