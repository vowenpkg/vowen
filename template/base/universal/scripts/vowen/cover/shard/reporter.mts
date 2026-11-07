import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import type {
  Reporter,
  TestModule,
  TestRunEndReason,
  Vitest,
} from 'vitest/node'

import { shardRelativePath, shardTestIdentity } from './paths.mts'
import type { ShardTestIdentity } from './paths.mts'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'

export interface ShardExecutionReport {
  version: 1
  status: 'passed' | 'failed'
  planned: ShardTestIdentity[]
  executed: ShardTestIdentity[]
}

export interface ShardReporterSpecification {
  moduleId: string
  pool: string
  project: { name: string }
}

export interface ShardReporterModule extends Pick<TestModule, 'state' | 'ok'> {
  toTestSpecification(): ShardReporterSpecification
}

export default class ShardReporter implements Reporter {
  private root = ''
  private outputFile = ''
  private planned: ShardTestIdentity[] = []
  private readonly options: {
    outputFile?: string | undefined
    lane?: string | undefined
    suite?: string | undefined
  }

  constructor(
    options?:
      | {
          outputFile?: string | undefined
          lane?: string | undefined
          suite?: string | undefined
        }
      | undefined,
  ) {
    this.options = options ?? {}
  }

  onInit(context: { config: Pick<Vitest['config'], 'root'> }): void {
    this.root = context.config.root
    const lane = this.options.lane ?? getEnvValue('KEEL_LANE')
    const suite = this.options.suite ?? getEnvValue('KEEL_COVER_SHARD_SUITE')
    if (
      !['fast', 'mid', 'slow'].includes(lane ?? '') ||
      !['main', 'isolated'].includes(suite ?? '')
    ) {
      throw new Error(
        'Invalid coverage shard lane or suite. Set the canonical collection lane and suite before starting Vitest.',
      )
    }
    const directory = getEnvValue('KEEL_COVER_SHARD_REPORT_DIR')
    const outputFile =
      this.options.outputFile ??
      (directory ? path.join(directory, `${lane}-${suite}.json`) : undefined)
    if (
      !outputFile ||
      !shardRelativePath(this.root, outputFile).startsWith('.cache/vowen/')
    ) {
      throw new Error(
        'Coverage shard reporter output must be inside .cache/keel. Set KEEL_COVER_SHARD_REPORT_DIR before collection.',
      )
    }
    this.outputFile = path.resolve(this.root, outputFile)
  }

  private identity(
    specification: ShardReporterSpecification,
  ): ShardTestIdentity {
    const lane = this.options.lane ?? getEnvValue('KEEL_LANE')
    const suite = this.options.suite ?? getEnvValue('KEEL_COVER_SHARD_SUITE')
    if (!lane || !suite) {
      throw new Error(
        'Coverage shard reporter needs lane and suite identities. Set KEEL_LANE and KEEL_COVER_SHARD_SUITE.',
      )
    }
    return shardTestIdentity({
      root: this.root,
      lane,
      suite,
      project: specification.project.name,
      pool: specification.pool,
      file: specification.moduleId,
    })
  }

  onTestRunStart(specifications: readonly ShardReporterSpecification[]): void {
    this.planned = specifications.map(specification =>
      this.identity(specification),
    )
  }

  onTestRunEnd(
    modules: readonly ShardReporterModule[],
    errors: readonly unknown[],
    reason: TestRunEndReason,
  ): void {
    const passed =
      reason === 'passed' &&
      errors.length === 0 &&
      modules.every(
        module =>
          module.state() === 'skipped' ||
          (module.state() === 'passed' && module.ok()),
      )
    const report: ShardExecutionReport = {
      version: 1,
      status: passed ? 'passed' : 'failed',
      planned: this.planned,
      executed: modules.map(module =>
        this.identity(module.toTestSpecification()),
      ),
    }
    mkdirSync(path.dirname(this.outputFile), { recursive: true })
    writeFileSync(this.outputFile, `${JSON.stringify(report)}\n`)
  }
}
