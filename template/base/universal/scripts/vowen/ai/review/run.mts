#!/usr/bin/env node
import { promises as fs } from 'node:fs'
import crypto from 'node:crypto'
import path from 'node:path'
import process from 'node:process'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { spawn } from '@fleet/lib-stable/process/spawn/child'
import { getDefaultLogger } from '@fleet/lib-stable/logger/default'

import {
  applyFindingVerifications,
  attachRebuttalNotes,
  mergeFindingCandidates,
  parseFindingCandidates,
  parseFindingVerifications,
  renderFindingReport,
  validateFindingSuggestions,
} from './findings.mts'
import {
  buildFinderPrompt,
  buildRebuttalPrompt,
  buildVerifierPrompt,
} from './prompts.mts'
import { readReviewPullRequest } from './pull-request.mts'
import { freezeReviewScope, riskDimensions } from './scope.mts'
import { collectReviewSourceContext } from './source-context.mts'
import { searchReviewVariants } from './variants.mts'

import type { ReviewFinding } from './findings.mts'
import type { ReviewPromptScope } from './prompts.mts'
import type { ReviewPullRequest } from './pull-request.mts'

import { extractReviewSlices, sanitizeReviewText } from './jev/extraction.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'

import type { ScriptMeta } from '../../process/main/run.mts'

const logger = getDefaultLogger()
const TIMEOUT_REVIEW_MS = 20 * 60 * 1000
export const REVIEW_PIPELINE_STAGES = [
  'jev',
  'finder',
  'verifier',
  'rebuttal',
] as const

import type {
  ReviewArgs,
  ReviewScope,
  ReviewScopeBase,
  ReviewResult,
  ReviewModel,
  ReviewRuntime,
  ReviewBackend,
} from './scope.mts'

export async function completeReview(input: {
  readonly backend: ReviewBackend
  readonly gate: ReviewRuntime['gate']
  readonly description: string
  readonly extracted: ReturnType<typeof extractReviewSlices>
  readonly files: ReadonlyArray<{
    readonly path: string
    readonly patch: string
  }>
  readonly gaps: string[]
  readonly outputPath: string
  readonly repoRoot: string
  readonly scope: ReviewScope
}): Promise<ReviewResult> {
  const controller = new AbortController()
  const startedAt = Date.now()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_REVIEW_MS)
  timer.unref?.()
  const deadlineRemaining = () =>
    Math.max(0, TIMEOUT_REVIEW_MS - (Date.now() - startedAt))
  const models: ReviewModel[] = []
  try {
    const gate = await input.gate?.({
      description: input.description,
      files: input.files,
      signal: controller.signal,
    })
    if (gate?.reason === 'privacy-rejected') {
      input.gaps.push(
        'JEV privacy screening rejected the request; no review provider received the raw content.',
      )
      return unavailableResult(input.scope, input.gaps, input.outputPath)
    }
    if (gate && !gate.available) {
      input.gaps.push(
        `JEV review gate was unavailable (${gate.reason ?? 'unknown reason'}).`,
      )
    }
    const sourceContext = await collectReviewSourceContext(
      input.scope.headSha,
      input.extracted.slices.map(slice => slice.path),
      input.repoRoot,
    )
    input.gaps.push(...sourceContext.gaps)
    const promptScope = buildPromptScope(input, sourceContext.files)
    const context = {
      changedLocations: collectChangedLocations(input.files),
      deadlineRemaining,
      deadlineAtMs: startedAt + TIMEOUT_REVIEW_MS,
      gaps: input.gaps,
      backend: input.backend,
      models,
      promptScope,
      repoRoot: input.repoRoot,
      sourceContext,
    }
    const discovered = await discoverReviewFindings(input, context)
    if (!discovered.finderSucceeded) {
      input.gaps.push(
        'No finder completed with valid output; review status is unavailable.',
      )
      return {
        ...unavailableResult(input.scope, input.gaps, input.outputPath),
        gate,
        models,
      }
    }
    const verified = await verifyReviewFindings(
      discovered.findings,
      input.files,
      context,
    )
    const endedEarly = controller.signal.aborted || deadlineRemaining() <= 0
    return {
      status: endedEarly
        ? 'unavailable'
        : verified.variants.some(variant => !variant.coverageComplete)
          ? 'complete-with-gaps'
          : 'complete',
      scope: input.scope,
      gate,
      findings: verified.findings,
      gaps: input.gaps,
      reportPath: input.outputPath,
      models,
      variants: verified.variants,
    }
  } finally {
    clearTimeout(timer)
  }
}

type ReviewExecutionContext = {
  readonly changedLocations: ReadonlySet<string>
  readonly deadlineAtMs: number
  readonly deadlineRemaining: () => number
  readonly gaps: string[]
  readonly backend: ReviewBackend
  readonly models: ReviewModel[]
  readonly promptScope: ReviewPromptScope
  readonly repoRoot: string
  readonly sourceContext: Awaited<ReturnType<typeof collectReviewSourceContext>>
}

type ReviewDiscovery = {
  readonly findings: ReviewFinding[]
  readonly finderSucceeded: boolean
}

export function buildPromptScope(
  input: Pick<
    Parameters<typeof completeReview>[0],
    'scope' | 'description' | 'extracted'
  >,
  sourceContext: ReviewPromptScope['sourceContext'],
): ReviewPromptScope {
  return {
    repository: input.scope.repository,
    pullRequest: input.scope.pr?.url,
    baseSha: input.scope.baseSha,
    headSha: input.scope.headSha,
    mergeBase: input.scope.mergeBase,
    description: input.description,
    slices: input.extracted.slices.map(slice => ({
      __proto__: null,
      path: slice.path,
      text: slice.text,
    })),
    sourceContext,
  }
}

export async function discoverReviewFindings(
  input: Parameters<typeof completeReview>[0],
  context: ReviewExecutionContext,
): Promise<ReviewDiscovery> {
  const paths = input.extracted.slices.map(slice => slice.path)
  const finderRuns = [
    {
      name: 'finder',
      focus: 'general behavior, data integrity, security, and error handling',
    },
    ...riskDimensions(paths).map(dimension => ({
      __proto__: null,
      name: `risk-${dimension}`,
      focus: `${dimension} risk`,
    })),
  ]
  const candidates: ReviewFinding[] = []
  let finderSucceeded = false
  for (let index = 0, { length } = finderRuns; index < length; index += 1) {
    const finder = finderRuns[index]!
    const remaining = context.deadlineRemaining()
    if (remaining <= 0) {
      context.gaps.push(
        'The 20-minute total review deadline expired before all finders completed.',
      )
      break
    }
    const response = await context.backend(
      buildFinderPrompt(context.promptScope, finder.focus),
      { stage: 'finder', timeoutMs: remaining },
    )
    context.models.push({
      requested: response.requestedModel,
      served: response.servedModel,
    })
    const parsed = response.available
      ? parseFindingCandidates(response.output, finder.name)
      : undefined
    if (!parsed || parsed.error) {
      context.gaps.push(
        `${finder.name} did not return valid findings (${parsed?.error ?? response.reason ?? 'unavailable'}).`,
      )
      continue
    }
    finderSucceeded = true
    candidates.push(...parsed.findings)
  }
  return {
    findings: mergeFindingCandidates(candidates),
    finderSucceeded,
  }
}

export async function verifyReviewFindings(
  candidates: readonly ReviewFinding[],
  files: ReadonlyArray<{ readonly path: string; readonly patch: string }>,
  context: ReviewExecutionContext,
): Promise<{
  readonly findings: ReviewFinding[]
  readonly variants: NonNullable<ReviewResult['variants']>
}> {
  if (candidates.length === 0) {
    return { findings: [], variants: [] }
  }
  const findings = await independentlyVerify(candidates, context)
  const rebuttal = await rebutReviewFindings(findings, context)
  const patches = new Map(files.map(file => [file.path, file.patch]))
  const validated = findings.map(finding => {
    const patch = patches.get(finding.file)
    return patch
      ? validateFindingSuggestions([finding], patch)[0]!
      : { ...finding, suggestion: undefined }
  })
  const rebutted = rebuttal.succeeded
    ? validated.map(
        finding =>
          rebuttal.findings.find(candidate => candidate.id === finding.id) ??
          finding,
      )
    : validated
  const variants = await analyzeReviewVariants(rebutted, context)
  return { findings: rebutted, variants }
}

export async function analyzeReviewVariants(
  findings: readonly ReviewFinding[],
  context: ReviewExecutionContext,
): Promise<NonNullable<ReviewResult['variants']>> {
  const variants: Array<NonNullable<ReviewResult['variants']>[number]> = []
  for (let index = 0, { length } = findings; index < length; index += 1) {
    const finding = findings[index]!
    if (
      finding.status !== 'confirmed' ||
      (finding.severity !== 'critical' && finding.severity !== 'high')
    ) {
      continue
    }
    const result = await searchReviewVariants(
      context.promptScope.headSha,
      context.repoRoot,
      finding,
      context.changedLocations,
      context.sourceContext,
      { deadlineAtMs: context.deadlineAtMs },
    )
    context.gaps.push(...result.gaps)
    variants.push({
      findingId: finding.id,
      matches: result.matches,
      gaps: result.gaps,
      coverageComplete: result.coverageComplete,
    })
  }
  return variants
}

export async function independentlyVerify(
  findings: readonly ReviewFinding[],
  context: ReviewExecutionContext,
): Promise<ReviewFinding[]> {
  const remaining = context.deadlineRemaining()
  if (remaining <= 0) {
    context.gaps.push(
      'The total review deadline expired before independent verification; findings remain unresolved.',
    )
    return applyFindingVerifications(findings, [])
  }
  const response = await context.backend(
    buildVerifierPrompt(context.promptScope, findings),
    { stage: 'verifier', timeoutMs: remaining },
  )
  context.models.push({
    requested: response.requestedModel,
    served: response.servedModel,
  })
  const parsed = response.available
    ? parseFindingVerifications(response.output)
    : undefined
  if (!parsed || parsed.error) {
    context.gaps.push(
      `Independent verifier unavailable (${parsed?.error ?? response.reason ?? 'unknown'}); findings remain unresolved.`,
    )
    return applyFindingVerifications(findings, [])
  }
  return applyFindingVerifications(findings, parsed.verifications)
}

export async function rebutReviewFindings(
  findings: readonly ReviewFinding[],
  context: ReviewExecutionContext,
): Promise<{
  readonly findings: readonly ReviewFinding[]
  readonly succeeded: boolean
}> {
  const needed = findings.some(finding =>
    ['refuted', 'unresolved'].includes(finding.status),
  )
  if (!needed) {
    return { findings, succeeded: true }
  }
  const remaining = context.deadlineRemaining()
  if (remaining <= 0) {
    context.gaps.push(
      'The total review deadline expired before the bounded rebuttal pass.',
    )
    return { findings, succeeded: false }
  }
  const response = await context.backend(
    buildRebuttalPrompt(context.promptScope, findings),
    { stage: 'rebuttal', timeoutMs: remaining },
  )
  context.models.push({
    requested: response.requestedModel,
    served: response.servedModel,
  })
  if (!response.available) {
    context.gaps.push(
      `Bounded rebuttal pass unavailable (${response.reason ?? 'unknown reason'}).`,
    )
    return { findings, succeeded: false }
  }
  const parsed = attachRebuttalNotes(findings, response.output)
  return { findings: parsed, succeeded: true }
}

export async function runReviewMain(
  argv: readonly string[],
  runtime: ReviewRuntime = {},
): Promise<number> {
  if (argv[0] === 'doctor') {
    return reviewDoctor(argv.slice(1))
  }
  const args = parseReviewArgs(argv)
  const repoRoot = await gitText(['rev-parse', '--show-toplevel'])
  const pr =
    args.pr === undefined ? undefined : await readReviewPullRequest(args.pr)
  const baseScope = await resolveReviewScope(args, repoRoot, pr)
  const files = await collectReviewFiles(baseScope, repoRoot)
  const rawDescription = await resolveDescription(args, pr)
  const description = sanitizeReviewText(rawDescription)
  const extracted = extractReviewSlices(files)
  const diffDigest = crypto
    .createHash('sha256')
    .update(
      extracted.slices
        .map(slice => `${slice.path}\0${slice.digest}`)
        .join('\0'),
    )
    .digest('hex')
  const scope: ReviewScope = {
    ...baseScope,
    diffDigest,
    privacyPolicyVersion: 'jev-review-v1',
  }
  const outputPath = resolveReportPath(args, scope, repoRoot)
  const gaps: string[] = []
  if (!args.descriptionFile) {
    gaps.push(
      'No explicit requirements and symptom description was supplied; the PR title or branch name is the only intent signal.',
    )
  }
  const omittedSlices = Math.max(
    0,
    files.length - extracted.slices.length - extracted.rejected.length,
  )

  if (extracted.slices.some(slice => slice.truncated)) {
    gaps.push('The JEV input limit truncated one or more diff slices.')
  }
  if (omittedSlices > 0) {
    gaps.push(`The JEV input limit omitted ${omittedSlices} changed files.`)
  }
  if (
    await finishReviewPreflight({
      args,
      argv,
      description,
      extracted,
      gaps,
      outputPath,
      scope,
    })
  ) {
    return 0
  }
  if (!runtime.backend) {
    const sourceContext = await collectReviewSourceContext(
      scope.headSha,
      extracted.slices.map(slice => slice.path),
      repoRoot,
    )
    gaps.push(...sourceContext.gaps)
    const promptScope = buildPromptScope(
      { description: description.text, extracted, scope },
      sourceContext.files,
    )
    const packetPath = outputPath + '.packet.json'
    const packet = {
      schemaVersion: 1,
      executor: 'current-agent',
      scope,
      instructions:
        'Use the current session agent and its native delegation. Do not launch another provider CLI. Read committed source only; do not run candidate code. Independently verify candidates, deduplicate them, and write one report. Preparation is not a completed review.',
      promptScope,
      finderPrompts: [
        buildFinderPrompt(
          promptScope,
          'general behavior, data integrity, security, and error handling',
        ),
        ...riskDimensions(extracted.slices.map(slice => slice.path)).map(
          dimension => buildFinderPrompt(promptScope, dimension + ' risk'),
        ),
      ],
      gaps,
    }
    await fs.mkdir(path.dirname(packetPath), { recursive: true })
    await fs.writeFile(packetPath, JSON.stringify(packet, undefined, 2), {
      mode: 0o600,
    })
    const result: ReviewResult = {
      status: 'prepared',
      scope,
      gate: undefined,
      findings: [],
      gaps,
      reportPath: undefined,
      packetPath,
    }
    printReviewResult(result, args.json)
    return 0
  }
  if (!args.send) {
    const result: ReviewResult = {
      status: 'consent-required',
      scope,
      gate: undefined,
      findings: [],
      gaps: [
        ...gaps,
        'Explicit --send consent is required for an injected review adapter.',
      ],
      reportPath: undefined,
    }
    printReviewResult(result, args.json)
    return 0
  }

  const result = await completeReview({
    backend: runtime.backend,
    gate: runtime.gate,
    description: description.text,
    extracted,
    files,
    gaps,
    outputPath,
    repoRoot,
    scope,
  })
  await writeReviewResult(result)
  printReviewResult(result, args.json)
  return 0
}

export async function finishReviewPreflight(input: {
  readonly args: ReviewArgs
  readonly argv: readonly string[]
  readonly description: ReturnType<typeof sanitizeReviewText>
  readonly extracted: ReturnType<typeof extractReviewSlices>
  readonly gaps: string[]
  readonly outputPath: string
  readonly scope: ReviewScope
}): Promise<boolean> {
  if (!input.description.accepted || input.extracted.rejected.length > 0) {
    input.gaps.push(
      `Privacy screening rejected ${input.extracted.rejected.length + Number(!input.description.accepted)} review inputs. No provider received the raw content.`,
    )
    await printPreflightResult(input, 'unavailable', input.args.dryRun)
    return true
  }
  if (input.extracted.slices.length === 0) {
    input.gaps.push('Privacy screening produced no eligible diff slices.')
    await printPreflightResult(input, 'unavailable', input.args.dryRun)
    return true
  }
  if (input.args.dryRun) {
    await printPreflightResult(input, 'dry-run', true)
    return true
  }
  return false
}

export async function printPreflightResult(
  input: Parameters<typeof finishReviewPreflight>[0],
  status: ReviewResult['status'],
  suppressReport: boolean,
): Promise<void> {
  const result: ReviewResult = {
    status,
    scope: input.scope,
    gate: undefined,
    findings: [],
    gaps: input.gaps,
    reportPath: suppressReport ? undefined : input.outputPath,
  }
  if (!suppressReport) {
    await writeReviewResult(result)
  }
  printReviewResult(result, input.args.json)
}

export function parseReviewArgs(argv: readonly string[]): ReviewArgs {
  let base: string | undefined
  let descriptionFile: string | undefined
  let dryRun = false
  let head: string | undefined
  let json = false
  let output: string | undefined
  let pr: number | undefined
  const seen = new Set<string>()
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!
    if (arg === '--dry-run' || arg === '--json' || arg === '--send') {
      if (seen.has(arg)) {
        throw new Error(
          `Review arguments failed. Where: ${arg}. Saw: repeated option. Wanted: one option. Fix: remove the duplicate.`,
        )
      }
      seen.add(arg)
      if (arg === '--send') {
        continue
      }
      if (arg === '--dry-run') {
        dryRun = true
      } else {
        json = true
      }
      continue
    }
    if (
      ['--base', '--head', '--pr', '--description-file', '--output'].includes(
        arg,
      )
    ) {
      if (seen.has(arg)) {
        throw new Error(
          `Review arguments failed. Where: ${arg}. Saw: repeated option. Wanted: one value. Fix: remove the duplicate.`,
        )
      }
      seen.add(arg)
      const value = argv[++index]
      if (!value || value.startsWith('-')) {
        throw new Error(
          `Review arguments failed. Where: ${arg}. Saw: missing value. Wanted: one value. Fix: provide the option value.`,
        )
      }
      if (arg === '--base') {
        base = value
      } else if (arg === '--head') {
        head = value
      } else if (arg === '--description-file') {
        descriptionFile = value
      } else if (arg === '--output') {
        output = value
      } else {
        const number = Number(value)
        if (!Number.isSafeInteger(number) || number < 1) {
          throw new Error(
            'Review arguments failed. Where: --pr. Saw: invalid number. Wanted: positive PR number. Fix: supply a valid PR number.',
          )
        }
        pr = number
      }
      continue
    }
    if (arg === '--post' || arg === '--staged') {
      throw new Error(
        `Review arguments failed. Where: ${arg}. Saw: unsupported mode. Wanted: frozen local or PR scope with local report output. Fix: use --base/--head or --pr.`,
      )
    }
    if (arg === '--help' || arg === '-h') {
      printReviewHelp()
      process.exit(0)
    }
    throw new Error(
      `Review arguments failed. Where: command line. Saw: unsupported option ${arg}. Wanted: documented options. Fix: run with --help.`,
    )
  }
  if (pr !== undefined && (base !== undefined || head !== undefined)) {
    throw new Error(
      'Review scope failed. Where: --pr. Saw: PR and local revisions together. Wanted: one scope. Fix: choose --pr or --base/--head.',
    )
  }
  if ((base === undefined) !== (head === undefined)) {
    throw new Error(
      'Review scope failed. Where: local revisions. Saw: one endpoint. Wanted: --base and --head together. Fix: supply both revisions.',
    )
  }
  return {
    base,
    descriptionFile,
    dryRun,
    head,
    json,
    output,
    pr,
    send: seen.has('--send'),
  }
}

export async function resolveReviewScope(
  args: ReviewArgs,
  repoRoot: string,
  pr: ReviewPullRequest | undefined,
): Promise<ReviewScopeBase> {
  const baseRef = pr?.baseSha ?? args.base ?? (await defaultBaseRef(repoRoot))
  const headRef = pr?.headSha ?? args.head ?? 'HEAD'
  const headSha = await gitText(['rev-parse', `${headRef}^{commit}`], repoRoot)
  const frozen = await freezeReviewScope(baseRef, headSha, gitText, repoRoot)
  const branch =
    pr?.headRef ?? (await gitText(['branch', '--show-current'], repoRoot))
  const repository =
    pr?.repository ??
    (await gitText(['rev-parse', '--show-toplevel'], repoRoot))
  if (!(await hasCommit(frozen.baseSha, repoRoot))) {
    throw new Error(
      `PR base commit is unavailable locally (${frozen.baseSha}); fetch it before review.`,
    )
  }
  if (!(await hasCommit(frozen.headSha, repoRoot))) {
    throw new Error(
      `PR head commit is unavailable locally (${frozen.headSha}); fetch it before review.`,
    )
  }
  return {
    ...frozen,
    branch: branch || `detached-${headSha.slice(0, 12)}`,
    checks: pr?.checks ?? [],
    headRef,
    pr: pr ? { number: pr.number, url: pr.url } : undefined,
    repository,
  }
}

export async function collectReviewFiles(
  scope: ReviewScopeBase,
  repoRoot: string,
): Promise<ReadonlyArray<{ readonly path: string; readonly patch: string }>> {
  const names = await gitRaw(
    [
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--no-color',
      '--diff-filter=ACDMR',
      '--name-only',
      '-z',
      scope.range,
    ],
    repoRoot,
  )
  const files: Array<{ path: string; patch: string }> = []
  for (const file of names.toString('utf8').split('\0').filter(Boolean)) {
    const safePath = normalizePath(file)
    const patch = await gitText(
      [
        'diff',
        '--no-ext-diff',
        '--no-textconv',
        '--no-color',
        scope.range,
        '--',
        `:(literal)${safePath}`,
      ],
      repoRoot,
    )
    files.push({ path: safePath, patch })
  }
  return files
}

export function collectChangedLocations(
  files: ReadonlyArray<{ readonly path: string; readonly patch: string }>,
): Set<string> {
  const locations = new Set<string>()
  for (
    let fileIndex = 0, { length } = files;
    fileIndex < length;
    fileIndex += 1
  ) {
    const file = files[fileIndex]!
    let lineNumber = 0
    const patchLines = file.patch.split(/\r?\n/u)
    for (
      let patchIndex = 0, { length: patchLength } = patchLines;
      patchIndex < patchLength;
      patchIndex += 1
    ) {
      const patchLine = patchLines[patchIndex]!
      if (patchLine.startsWith('+++')) {
        continue
      }
      if (patchLine.startsWith('@@')) {
        const match = /\+(\d+)/u.exec(patchLine)
        lineNumber = match ? Number(match[1]) : 0
        continue
      }
      if (patchLine.startsWith('+')) {
        locations.add(`${file.path}:${lineNumber}`)
        lineNumber += 1
      } else if (patchLine.startsWith(' ')) {
        lineNumber += 1
      }
    }
  }
  return locations
}

export async function resolveDescription(
  args: ReviewArgs,
  pr: ReviewPullRequest | undefined,
): Promise<string> {
  const provided = args.descriptionFile
    ? await fs.readFile(args.descriptionFile, 'utf8')
    : ''
  return (
    [pr?.title, provided].filter(Boolean).join('\n\n') ||
    'No explicit requirements or symptom description was supplied.'
  )
}

export function resolveReportPath(
  args: ReviewArgs,
  scope: ReviewScope,
  repoRoot: string,
): string {
  const name = scope.pr
    ? `pr-${scope.pr.number}-review.md`
    : `${slugify(scope.branch)}-review.md`
  return path.resolve(
    repoRoot,
    args.output ?? path.join('.claude', 'reports', name),
  )
}

export function unavailableResult(
  scope: ReviewScope,
  gaps: readonly string[],
  reportPath: string,
): ReviewResult {
  return {
    status: 'unavailable',
    scope,
    gate: undefined,
    findings: [],
    gaps,
    reportPath,
  }
}

export async function writeReviewResult(result: ReviewResult): Promise<void> {
  if (!result.reportPath) {
    return
  }
  const report = [
    `# Review ${result.scope.pr ? `of PR #${result.scope.pr.number}` : `for ${result.scope.branch}`}`,
    '',
    '## Scope',
    '',
    `- Repository: \`${result.scope.repository}\``,
    ...(result.scope.pr
      ? [`- PR: [#${result.scope.pr.number}](${result.scope.pr.url})`]
      : []),
    `- Base: \`${result.scope.baseSha}\``,
    `- Merge base: \`${result.scope.mergeBase}\``,
    `- Head: \`${result.scope.headSha}\``,
    `- Range: \`${result.scope.range}\``,
    `- Screened diff SHA-256: \`${result.scope.diffDigest}\``,
    `- Privacy policy: \`${result.scope.privacyPolicyVersion}\``,
    ...(result.models?.length
      ? [
          `- Provider models (requested / served): ${result.models.map(model => `${model.requested ?? 'unknown'} / ${model.served ?? 'unknown'}`).join('; ')}`,
        ]
      : []),
    '',
    '## Existing CI evidence',
    '',
    ...(result.scope.checks.length === 0
      ? ['No PR check results were available.']
      : result.scope.checks.map(check => `- ${check.name}: ${check.state}`)),
    '',
    ...(result.gate
      ? [
          '## JEV review gate',
          '',
          `- Verdict: ${result.gate.decision?.verdict ?? 'unavailable'}`,
          `- Model: ${result.gate.model ?? 'unavailable'}`,
          '',
        ]
      : []),
    renderFindingReport(result.findings),
    ...(result.variants && result.variants.length > 0
      ? [
          '## Variant coverage',
          '',
          ...result.variants.flatMap(variant => [
            `- Finding ${variant.findingId}: ${variant.coverageComplete ? 'complete' : 'incomplete'}; scanned ${variant.matches.length} matching locations.`,
            ...variant.matches.map(
              match =>
                `  - \`${match.path}:${match.line}\` (${match.kind}): ${match.excerpt}`,
            ),
            ...variant.gaps.map(gap => `  - Gap: ${gap}`),
          ]),
          '',
        ]
      : []),
    ...(result.gaps.length > 0
      ? ['## Review gaps', '', ...result.gaps.map(gap => `- ${gap}`), '']
      : []),
  ].join('\n')
  await fs.mkdir(path.dirname(result.reportPath), { recursive: true })
  await fs.writeFile(result.reportPath, report)
}

export function printReviewResult(result: ReviewResult, json: boolean): void {
  if (json) {
    logger.log(JSON.stringify(result, undefined, 2))
    return
  }
  logger.log(`Review ${result.status}.`)
  logger.log(`Scope: ${result.scope.range}`)
  if (result.packetPath) logger.log(`Review packet: ${result.packetPath}`)
  if (result.reportPath) {
    logger.log(`Report: ${result.reportPath}`)
  }
  logger.log(`Findings: ${result.findings.length}`)
  for (const gap of result.gaps) {
    logger.warn(`Review gap: ${gap}`)
  }
}

export async function reviewDoctor(argv: readonly string[]): Promise<number> {
  const json = argv.includes('--json')
  if (argv.some(arg => arg !== '--json')) {
    throw new Error(
      'Review doctor failed. Where: command input. Saw: unsupported option. Wanted: --json only. Fix: remove extra options.',
    )
  }
  const report = {
    backend: 'current-agent',
    providerCalls: false,
    authenticationRequired: false,
    output: 'frozen local review packet',
  }
  logger.log(
    json ? JSON.stringify(report, undefined, 2) : JSON.stringify(report),
  )
  return 0
}

export async function defaultBaseRef(repoRoot: string): Promise<string> {
  try {
    return await gitText(
      ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'],
      repoRoot,
    )
  } catch {
    for (const branch of ['main', 'master']) {
      try {
        await gitText(
          ['show-ref', '--verify', '--quiet', `refs/remotes/origin/${branch}`],
          repoRoot,
        )
        return `origin/${branch}`
      } catch {
        continue
      }
    }
    throw new Error(
      'Review base unavailable. Where: remote refs. Saw: no origin/HEAD, origin/main, or origin/master. Wanted: an explicit --base. Fix: pass the branch base.',
    )
  }
}

export async function hasCommit(
  revision: string,
  repoRoot: string,
): Promise<boolean> {
  try {
    await gitText(['cat-file', '-e', `${revision}^{commit}`], repoRoot)
    return true
  } catch {
    return false
  }
}

export async function gitText(
  args: readonly string[],
  cwd?: string | undefined,
): Promise<string> {
  const result = await spawn('git', [...args], {
    cwd,
    stdio: 'pipe',
    stdioString: true,
  })
  return String(result.stdout ?? '').trim()
}

export async function gitRaw(
  args: readonly string[],
  cwd: string,
): Promise<Buffer> {
  const result = await spawn('git', [...args], {
    cwd,
    stdio: 'pipe',
    stdioString: false,
  })
  return Buffer.from(result.stdout ?? '')
}

export function printReviewHelp(): void {
  logger.info(`Usage: pnpm run review:pr [options]

Options:
  --base <ref>              local base revision (with --head)
  --head <ref>              local head revision (with --base)
  --pr <number>             review a PR using its actual base and head SHAs
  --description-file <path> requirements and symptom context
  --output <path>           local report path (default: .claude/reports/)
  --send                    consent for an explicitly injected native adapter
  --dry-run                 print the frozen scope without provider calls
  --json                    print the result as JSON
  doctor [--json]           describe the current-agent review contract`)
}

export function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-|-$/gu, '')
}

const SCRIPT_META: ScriptMeta = {
  describe: 'prepares a frozen review packet for the current session agent',
  help: 'Usage: pnpm run review:pr [options] | pnpm run review:pr doctor [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(() => runReviewMain(process.argv.slice(2)), SCRIPT_META)
}
