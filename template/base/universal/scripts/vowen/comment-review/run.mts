#!/usr/bin/env node
import { lstatSync, readFileSync } from 'node:fs'
import process from 'node:process'

import { getDefaultLogger } from '@fleet/lib-stable/logger/default'
import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import { verifyTypeSafeLocalModels } from '../ai/balancer/typesafe-client.mts'
import { evaluateJudgment } from '../ai/typed-judgment/client.mts'
import { explicitJudgmentEgressAccepted } from '../ai/typed-judgment/egress.mts'
import { JUDGMENT_MODEL } from '../ai/typed-judgment/policy.mts'
import { extractComments } from './extract.mts'
import { CommentReviewCache } from './cache.mts'
import { formatCommentReviewReport } from './report.mts'
import { commentReviewPathEligible, parseCommentReviewScope } from './scope.mts'
import { reviewCommentsDetailed } from './workflow.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { isJsonRequested, runMain } from '../process/main/run.mts'
import { getScriptArgs } from '../process/script-output.mts'

import type { CommentReviewReport } from './report.mts'
import type { CommentReviewScope } from './scope.mts'
import type { CommentUnit } from './types.mts'
import type { CommentReviewBatch, CommentReviewOutcome } from './workflow.mts'
import type { EvaluateJudgment } from '../ai/typed-judgment/service.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getDefaultLogger()

export { extractComments } from './extract.mts'
export { formatCommentReviewReport } from './report.mts'
export {
  reviewComment,
  reviewComments,
  reviewCommentsDetailed,
} from './workflow.mts'

export function collectCommentUnits(
  scope: CommentReviewScope,
  options: {
    readonly git?: ((args: readonly string[]) => string) | undefined
    readonly readWorkingFile?:
      | ((path: string) => string | undefined)
      | undefined
  } = {},
): readonly CommentUnit[] {
  const git = options.git ?? runGit
  const paths = scopePaths(scope, git)
  const eligiblePaths = paths.filter(item =>
    commentReviewPathEligible(item.path),
  )
  const units: CommentUnit[] = []
  for (let index = 0, { length } = eligiblePaths; index < length; index += 1) {
    const item = eligiblePaths[index]!
    const source = readScopeFile(scope, item.path, git, options.readWorkingFile)
    if (source !== undefined) {
      const extracted = extractComments(item.path, source)
      units.push(
        ...(item.allLines
          ? extracted
          : filterChangedCommentUnits(
              extracted,
              changedCommentLines(scope, item.path, git),
            )),
      )
    }
  }
  return units
}

function scopePaths(
  scope: CommentReviewScope,
  git: (args: readonly string[]) => string,
): Array<{ readonly allLines: boolean; readonly path: string }> {
  if (scope.kind === 'all') {
    return lines(git(['ls-files'])).map(path => ({
      __proto__: null,
      allLines: true,
      path,
    }))
  }
  if (scope.kind === 'staged') {
    return lines(
      git(['diff', '--cached', '--name-only', '--diff-filter=ACMR']),
    ).map(path => ({ __proto__: null, allLines: false, path }))
  }
  if (scope.kind === 'revision') {
    return lines(
      git([
        'diff',
        '--name-only',
        '--diff-filter=ACMR',
        scope.base,
        scope.head,
      ]),
    ).map(path => ({ __proto__: null, allLines: false, path }))
  }
  const tracked = lines(
    git(['diff', '--name-only', '--diff-filter=ACMR', 'HEAD']),
  ).map(path => ({ __proto__: null, allLines: false, path }))
  const untracked = lines(
    git(['ls-files', '--others', '--exclude-standard']),
  ).map(path => ({ __proto__: null, allLines: true, path }))
  return [...tracked, ...untracked].filter(
    (item, index, values) =>
      values.findIndex(candidate => candidate.path === item.path) === index,
  )
}

export function changedCommentLines(
  scope: CommentReviewScope,
  path: string,
  git: (args: readonly string[]) => string,
): ReadonlySet<number> {
  if (scope.kind === 'all') {
    return new Set()
  }
  const args = ['diff']
  if (scope.kind === 'staged') {
    args.push('--cached')
  }
  args.push('--unified=0', '--no-color')
  if (scope.kind === 'revision') {
    args.push(scope.base, scope.head)
  } else if (scope.kind === 'modified') {
    args.push('HEAD')
  }
  args.push('--', path)
  return parseChangedCommentLines(git(args))
}

export function parseChangedCommentLines(diff: string): ReadonlySet<number> {
  const changed = new Set<number>()
  const diffLines = lines(diff)
  for (let index = 0, { length } = diffLines; index < length; index += 1) {
    // Capture the new-file start and optional count from a unified-diff hunk.
    const match = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/u.exec(
      diffLines[index]!,
    )
    if (match === null) {
      continue
    }
    const start = Number(match[1])
    const count = match[2] === undefined ? 1 : Number(match[2])
    for (let line = start, end = start + count; line < end; line += 1) {
      changed.add(line)
    }
  }
  return changed
}

function filterChangedCommentUnits(
  units: readonly CommentUnit[],
  changed: ReadonlySet<number>,
): readonly CommentUnit[] {
  return units.filter(unit => {
    if (changed.has(unit.endLine + 1)) {
      return true
    }
    for (let line = unit.line; line <= unit.endLine; line += 1) {
      if (changed.has(line)) {
        return true
      }
    }
    return false
  })
}

function readScopeFile(
  scope: CommentReviewScope,
  path: string,
  git: (args: readonly string[]) => string,
  readWorkingFile?: ((path: string) => string | undefined) | undefined,
): string | undefined {
  if (scope.kind === 'staged') {
    return git(['show', `:${path}`])
  }
  if (scope.kind === 'revision') {
    return git(['show', `${scope.head}:${path}`])
  }
  if (readWorkingFile !== undefined) {
    return readWorkingFile(path)
  }
  try {
    if (lstatSync(path).isSymbolicLink()) {
      return undefined
    }
    return readFileSync(path, 'utf8')
  } catch {
    return undefined
  }
}

function lines(value: string): string[] {
  return value.split(/\r?\n/u).filter(Boolean)
}

function runGit(args: readonly string[]): string {
  const result = spawnSync('git', args, {
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  })
  if (result.error !== undefined) {
    throw result.error
  }
  if (result.status !== 0) {
    throw new Error(`git exited with status ${String(result.status)}`)
  }
  return result.stdout
}

export interface ReviewCommentsMainOptions {
  readonly argv?: readonly string[] | undefined
  readonly cache?: CommentReviewCache | undefined
  readonly evaluateJudgment?: EvaluateJudgment | undefined
  readonly git?: ((args: readonly string[]) => string) | undefined
  readonly readWorkingFile?: ((path: string) => string | undefined) | undefined
  readonly signal?: AbortSignal | undefined
  readonly verifyProvider?: (() => Promise<void>) | undefined
}

export async function main(
  options: ReviewCommentsMainOptions = {},
): Promise<number> {
  const opts = { __proto__: null, ...options } as ReviewCommentsMainOptions
  const args = opts.argv ?? getScriptArgs()
  if (args[0] === 'doctor') {
    if (args.length !== 1) {
      throw new Error(
        'Comment review doctor failed. Where: command input. Saw: unsupported options. Wanted: doctor only. Fix: remove the options.',
      )
    }
    const report = await commentProviderReadiness(
      opts.verifyProvider ?? verifyTypeSafeLocalModels,
    )
    logger.log(
      JSON.stringify(report, undefined, isJsonRequested(process.argv) ? 0 : 2),
    )
    return 0
  }
  validateCommentReviewArgs(args)
  const sendAccepted = explicitJudgmentEgressAccepted(args)
  const scope = parseCommentReviewScope(args)
  const git = opts.git ?? runGit
  const units = collectCommentUnits(scope, {
    git,
    readWorkingFile: opts.readWorkingFile,
  })
  const maxUnits = numericOption(args, '--budget') ?? 40
  const report = await createCommentReviewReport({
    args,
    consentAccepted: sendAccepted,
    git,
    maxUnits,
    options: opts,
    scope,
    units,
  })
  if (isJsonRequested(process.argv)) {
    logger.log(formatCommentReviewReport(report))
  } else if (report.exitReason === 'provider-unavailable') {
    logger.log(
      `Comment review skipped: provider unavailable; ${units.length} eligible comment unit(s).`,
    )
  } else {
    logger.log(
      `${report.exitReason === 'complete' ? 'Comment review complete' : `Incomplete coverage: ${report.exitReason}`}; evaluated ${report.evaluated}; candidates ${report.candidates.length}; skipped ${report.skipped}.`,
    )
  }
  return 0
}

async function commentProviderReadiness(verify: () => Promise<void>): Promise<{
  readonly adapter: 'authenticated-loopback'
  readonly providerReady: boolean
  readonly status: 'ready' | 'unavailable'
}> {
  try {
    await verify()
    return {
      adapter: 'authenticated-loopback',
      providerReady: true,
      status: 'ready',
    }
  } catch {
    return {
      adapter: 'authenticated-loopback',
      providerReady: false,
      status: 'unavailable',
    }
  }
}

export async function createCommentReviewReport(config: {
  readonly args: readonly string[]
  readonly consentAccepted: boolean
  readonly git: (args: readonly string[]) => string
  readonly maxUnits: number
  readonly options: ReviewCommentsMainOptions
  readonly scope: CommentReviewScope
  readonly units: readonly CommentUnit[]
}): Promise<CommentReviewReport> {
  const batch: CommentReviewBatch = config.consentAccepted
    ? await reviewCommentsDetailed(
        config.units,
        unit =>
          readScopeFile(
            config.scope,
            unit.path,
            config.git,
            config.options.readWorkingFile,
          ) ?? '',
        {
          cache: config.options.cache ?? new CommentReviewCache(),
          evaluateJudgment: config.options.evaluateJudgment,
          maxUnits: config.maxUnits,
          modelId: JUDGMENT_MODEL,
          signal: config.options.signal,
        },
      )
    : { outcomes: [] }
  const candidates = batch.outcomes.flatMap(outcome =>
    outcome.candidate === undefined ? [] : [outcome.candidate],
  )
  const evaluated = batch.outcomes.filter(outcome => outcome.evaluated).length
  return {
    attempted: sumCommentAttempts(batch.outcomes),
    cacheOutcome: config.consentAccepted ? 'enabled' : 'disabled',
    calibrationStatus: 'observation',
    candidates,
    evaluated,
    exitReason: commentExitReason(config, batch),
    model: candidates[0]?.model,
    schemaVersion: '1',
    scope: config.args.join(' ') || 'modified',
    skipped: config.units.length - evaluated,
    skippedReasons: commentSkippedReasons(config, batch.outcomes),
    usage: sumCommentUsage(batch.outcomes),
  }
}

function commentExitReason(
  config: {
    readonly consentAccepted: boolean
    readonly maxUnits: number
    readonly options: ReviewCommentsMainOptions
    readonly units: readonly CommentUnit[]
  },
  batch: CommentReviewBatch,
): CommentReviewReport['exitReason'] {
  if (!config.consentAccepted) {
    return 'not-opted-in'
  }
  if (config.options.evaluateJudgment === undefined) {
    return 'provider-unavailable'
  }
  if (config.options.signal?.aborted === true) {
    return 'cancelled'
  }
  const evaluated = batch.outcomes.some(outcome => outcome.evaluated)
  if (
    !evaluated &&
    batch.outcomes.some(outcome => outcome.reason === 'provider-unavailable')
  ) {
    return 'provider-unavailable'
  }
  if (config.units.length > config.maxUnits) {
    return 'budget'
  }
  if (batch.outcomes.some(outcome => !outcome.evaluated)) {
    return evaluated ? 'partial' : 'unavailable'
  }
  return 'complete'
}

function numericOption(
  args: readonly string[],
  name: string,
): number | undefined {
  const index = args.indexOf(name)
  if (index === -1) {
    return undefined
  }
  const value = Number(args[index + 1])
  if (!Number.isSafeInteger(value) || value < 1 || value > 1000) {
    throw new TypeError(
      `Comment review failed. Where: ${name}. Saw: an invalid positive integer. Wanted: 1 to 1000. Fix: supply a bounded value.`,
    )
  }
  return value
}

function validateCommentReviewArgs(args: readonly string[]): void {
  const valueOptions = new Set(['--base', '--budget', '--head'])
  const allowed = new Set([
    '--all',
    '--base',
    '--budget',
    '--head',
    '--json',
    '--send',
    '--staged',
  ])
  const seen = new Set<string>()
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!
    if (!allowed.has(arg)) {
      throw new Error(
        `Comment review failed. Where: command input. Saw: unsupported option ${JSON.stringify(arg)}. Wanted: a documented option. Fix: run with --help.`,
      )
    }
    if (seen.has(arg)) {
      throw new Error(
        `Comment review failed. Where: command input. Saw: repeated option ${JSON.stringify(arg)}. Wanted: each option once. Fix: remove the duplicate option.`,
      )
    }
    seen.add(arg)
    if (valueOptions.has(arg)) {
      const value = args[index + 1]
      if (value === undefined || value.startsWith('-')) {
        throw new Error(
          `Comment review failed. Where: ${arg}. Saw: a missing value. Wanted: one value. Fix: supply the option value.`,
        )
      }
      index += 1
    }
  }
}

function sumCommentUsage(outcomes: readonly CommentReviewOutcome[]): {
  readonly input: number
  readonly output: number
  readonly unknownBillableAttempts: number
} {
  let input = 0
  let output = 0
  let unknownBillableAttempts = 0
  for (let index = 0, { length } = outcomes; index < length; index += 1) {
    input += outcomes[index]!.usage.input
    output += outcomes[index]!.usage.output
    unknownBillableAttempts += outcomes[index]!.unknownBillableAttempts
  }
  return { input, output, unknownBillableAttempts }
}

function sumCommentAttempts(outcomes: readonly CommentReviewOutcome[]): number {
  return outcomes.reduce((total, outcome) => total + outcome.attempted, 0)
}

function commentSkippedReasons(
  config: {
    readonly consentAccepted: boolean
    readonly options: ReviewCommentsMainOptions
    readonly units: readonly CommentUnit[]
  },
  outcomes: readonly CommentReviewOutcome[],
): Readonly<Record<string, number>> {
  const reasons: Record<string, number> = Object.create(null)
  if (!config.consentAccepted) {
    return config.units.length === 0
      ? reasons
      : { 'not-opted-in': config.units.length }
  }
  for (const outcome of outcomes) {
    if (!outcome.evaluated && outcome.reason !== undefined) {
      reasons[outcome.reason] = (reasons[outcome.reason] ?? 0) + 1
    }
  }
  const budget = config.units.length - outcomes.length
  if (budget > 0) {
    const reason =
      config.options.signal?.aborted === true ? 'cancelled' : 'budget'
    reasons[reason] = (reasons[reason] ?? 0) + budget
  }
  return reasons
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'extracts bounded code comments and optionally evaluates accuracy and usefulness',
  help: `Usage: pnpm run review:comments [scope] [--send] [--json]

  --staged                         read index blobs
  --base <revision> --head <rev>  read Git object snapshots
  --all                            inspect tracked files
  --send                           consent to send eligible comment units
  doctor                           report adapter readiness`,
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(
    () =>
      main({
        evaluateJudgment,
        verifyProvider: verifyTypeSafeLocalModels,
      }),
    SCRIPT_META,
  )
}
