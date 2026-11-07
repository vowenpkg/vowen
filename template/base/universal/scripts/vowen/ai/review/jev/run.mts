#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import process from 'node:process'

import { getDefaultLogger } from '@fleet/lib-stable/logger/default'
import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import { explicitJudgmentEgressAccepted } from '../../typed-judgment/egress.mts'
import { verifyTypeSafeLocalModels } from '../../balancer/typesafe-client.mts'
import { isMainModule } from '../../../process/is-main-module.mts'
import { isJsonRequested, runMain } from '../../../process/main/run.mts'
import { getScriptArgs } from '../../../process/script-output.mts'
import { formatReviewReport } from './reporting.mts'
import { evaluateReviewGate } from './workflow.mts'
import { runReviewMain } from '../run.mts'

import type { EvaluateJudgment } from '../../typed-judgment/service.mts'
import type { ReviewReport } from './reporting.mts'
import type { ScriptMeta } from '../../../process/main/run.mts'

const logger = getDefaultLogger()

export interface ReviewGateMainOptions {
  readonly argv?: readonly string[] | undefined
  readonly evaluate?: EvaluateJudgment | undefined
  readonly git?: ((args: readonly string[]) => string) | undefined
  readonly readFile?: ((file: string) => string) | undefined
  readonly signal?: AbortSignal | undefined
  readonly verifyProvider?: (() => Promise<void>) | undefined
}

interface ReviewCliScope {
  readonly args: readonly string[]
  readonly label: string
}

export async function reviewGateMain(
  options: ReviewGateMainOptions = {},
): Promise<number> {
  const args = options.argv ?? getScriptArgs()
  if (args[0] === 'doctor') {
    if (args.length !== 1) {
      throw new Error(
        'PR review doctor failed. Where: command input. Saw: unsupported options. Wanted: doctor only. Fix: remove the options.',
      )
    }
    const report = await reviewProviderReadiness(
      options.verifyProvider ?? verifyTypeSafeLocalModels,
    )
    logger.log(
      JSON.stringify(report, undefined, isJsonRequested(process.argv) ? 0 : 2),
    )
    return 0
  }
  const sendAccepted = explicitJudgmentEgressAccepted(args)
  const scope = parseReviewScope(args)
  const git = options.git ?? runGit
  const files = collectReviewFiles(scope, git)
  const description = reviewDescription(
    args,
    options.readFile ?? (file => readFileSync(file, 'utf8')),
  )
  const report = !sendAccepted
    ? consentRequiredReport()
    : await evaluateReviewGate(
        { corroboration: {}, description, files, signal: options.signal },
        { evaluateJudgment: options.evaluate },
      )
  logger.log(
    isJsonRequested(process.argv)
      ? formatReviewReport(report)
      : reviewSummary(report),
  )
  return 0
}

export function collectReviewFiles(
  scope: ReviewCliScope,
  git: (args: readonly string[]) => string,
): ReadonlyArray<{ readonly patch: string; readonly path: string }> {
  return lines(git([...scope.args, '--name-only', '--diff-filter=ACMR'])).map(
    path => ({
      __proto__: null,
      patch: git([...scope.args, '--', path]),
      path,
    }),
  )
}

function parseReviewScope(args: readonly string[]): ReviewCliScope {
  const staged = args.includes('--staged')
  const base = optionValue(args, '--base')
  const head = optionValue(args, '--head')
  const allowed = new Set([
    '--base',
    '--description-file',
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
        `PR review failed. Where: command input. Saw: unsupported option ${JSON.stringify(arg)}. Wanted: a documented option. Fix: run with --help.`,
      )
    }
    assertUniqueReviewOption(seen, arg)
    seen.add(arg)
    if (['--base', '--description-file', '--head'].includes(arg)) {
      index += 1
    }
  }
  if (staged && (base !== undefined || head !== undefined)) {
    throw new Error(
      'PR review failed. Where: scope. Saw: staged and revision options together. Wanted: one scope. Fix: choose --staged or --base with --head.',
    )
  }
  if ((base === undefined) !== (head === undefined)) {
    throw new Error(
      'PR review failed. Where: scope. Saw: one revision endpoint. Wanted: --base and --head together. Fix: supply both revisions.',
    )
  }
  if (
    (base !== undefined && !validReviewRevision(base)) ||
    (head !== undefined && !validReviewRevision(head))
  ) {
    throw new Error(
      'PR review failed. Where: revision scope. Saw: an unsafe revision. Wanted: a plain branch, tag, or commit identifier. Fix: remove option prefixes and revision operators.',
    )
  }
  return base === undefined
    ? {
        args: staged
          ? ['diff', '--cached', '--no-color', '--no-ext-diff']
          : ['diff', 'HEAD', '--no-color', '--no-ext-diff'],
        label: staged ? 'staged' : 'modified',
      }
    : {
        args: ['diff', base, head!, '--no-color', '--no-ext-diff'],
        label: `${base}..${head!}`,
      }
}

function assertUniqueReviewOption(
  seen: ReadonlySet<string>,
  arg: string,
): void {
  if (seen.has(arg)) {
    throw new Error(
      `PR review failed. Where: command input. Saw: repeated option ${JSON.stringify(arg)}. Wanted: each option once. Fix: remove the duplicate option.`,
    )
  }
}

function optionValue(
  args: readonly string[],
  name: string,
): string | undefined {
  const indexes = args.flatMap((value, index) =>
    value === name ? [index] : [],
  )
  if (indexes.length === 0) {
    return undefined
  }
  if (
    indexes.length !== 1 ||
    args[indexes[0]! + 1] === undefined ||
    args[indexes[0]! + 1]!.startsWith('-')
  ) {
    throw new Error(
      `PR review failed. Where: ${name}. Saw: a missing or repeated value. Wanted: one value. Fix: supply the option once.`,
    )
  }
  return args[indexes[0]! + 1]
}

export function validReviewRevision(value: string): boolean {
  return (
    value.length <= 128 &&
    /^[A-Za-z0-9][A-Za-z0-9._/-]*$/u.test(value) &&
    !value.includes('..') &&
    !value.includes('@{')
  )
}

function reviewDescription(
  args: readonly string[],
  readFile: (file: string) => string,
): string {
  const file = optionValue(args, '--description-file')
  return file === undefined
    ? 'Review the bounded local change.'
    : readFile(file)
}

async function reviewProviderReadiness(
  verify: () => Promise<void>,
): Promise<{ readonly providerReady: boolean; readonly status: string }> {
  try {
    await verify()
    return { providerReady: true, status: 'ready' }
  } catch {
    return { providerReady: false, status: 'unavailable' }
  }
}

function consentRequiredReport(): ReviewReport {
  return {
    available: false,
    catalogVersion: '1',
    reason: 'not-opted-in',
    rejected: [],
    schemaVersion: '1',
  }
}

function reviewSummary(report: ReviewReport): string {
  return report.available
    ? `PR review report: ${report.decision?.verdict ?? 'needs-review'}.`
    : `PR review unavailable: ${report.reason ?? 'unknown'}.`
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
    throw new Error(
      `PR review failed. Where: Git input. Saw: exit ${String(result.status)}. Wanted: readable local revisions. Fix: verify the scope revisions.`,
    )
  }
  return result.stdout
}

export const SCRIPT_META: ScriptMeta = {
  describe: 'runs the canonical frozen-scope review workflow',
  help: 'Usage: pnpm run review:pr [options]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(() => runReviewMain(getScriptArgs()), SCRIPT_META)
}
