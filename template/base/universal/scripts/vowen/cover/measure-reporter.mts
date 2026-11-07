import { appendFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import process from 'node:process'
import type { Reporter, TestModule } from 'vitest/node'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'

export interface MeasureReporterOptions {
  output?: string | undefined
  now?: (() => number) | undefined
  append?: ((file: string, text: string) => void) | undefined
}

type MeasuredModule = Pick<TestModule, 'relativeModuleId' | 'state'> & {
  diagnostic(): Pick<
    ReturnType<TestModule['diagnostic']>,
    | 'environmentSetupDuration'
    | 'prepareDuration'
    | 'collectDuration'
    | 'setupDuration'
    | 'duration'
  >
}

export default class CoverageMeasureReporter implements Reporter {
  private readonly output: string | undefined
  private readonly now: () => number
  private readonly append: (file: string, text: string) => void
  private readonly started: number

  constructor(options: MeasureReporterOptions = {}) {
    this.output = options.output ?? getEnvValue('KEEL_COVER_MEASURE_EVENTS')
    this.now = options.now ?? (() => performance.now())
    this.append = options.append ?? appendFileSync
    this.started = this.now()
  }

  private record(event: string, details: Record<string, unknown> = {}): void {
    if (!this.output) {
      return
    }
    const time = this.now()
    this.append(
      this.output,
      `${JSON.stringify({ event, pid: process.pid, lane: getEnvValue('KEEL_LANE'), suite: getEnvValue('KEEL_COVER_SHARD_SUITE'), time, elapsedMs: time - this.started, ...details })}\n`,
    )
  }

  onInit(): void {
    this.record('init')
  }

  onTestRunStart(specifications: readonly unknown[]): void {
    this.record('test-run-start', { modules: specifications.length })
  }

  onTestModuleStart(module: Pick<TestModule, 'relativeModuleId'>): void {
    this.record('test-module-start', { module: module.relativeModuleId })
  }

  onTestModuleEnd(module: MeasuredModule): void {
    const diagnostic = module.diagnostic()
    this.record('test-module-end', {
      module: module.relativeModuleId,
      state: module.state(),
      diagnostic: {
        environmentSetupDuration: diagnostic.environmentSetupDuration,
        prepareDuration: diagnostic.prepareDuration,
        collectDuration: diagnostic.collectDuration,
        setupDuration: diagnostic.setupDuration,
        duration: diagnostic.duration,
      },
    })
  }

  onCoverage(): void {
    this.record('coverage')
  }

  onTestRunEnd(
    modules: readonly unknown[],
    errors: readonly unknown[],
    reason: 'passed' | 'interrupted' | 'failed',
  ): void {
    this.record('test-run-end', {
      modules: modules.length,
      errors: errors.length,
      reason,
    })
  }
}
