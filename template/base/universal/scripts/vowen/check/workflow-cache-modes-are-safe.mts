#!/usr/bin/env node

import { readFileSync } from 'node:fs'
import path from 'node:path'

import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { parse } from 'yaml'

import { collectTrackedFiles } from '../fs/tracked-globs.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { getScriptLogger } from '../process/script-output.mts'

import {
  jobUsesReleaseAdvice,
  odaiSetupOrderFindings,
  odaiSetupSteps,
  releaseReadinessCondition,
} from './workflow-cache-modes-are-safe/util.mts'
import { publishedReleaseCacheFindings } from './workflow-cache-modes-are-safe/release.mts'

import type { ScriptMeta } from '../process/main/run.mts'

type CacheMode = 'read' | 'write' | 'write-only' | 'none'

const CACHE_ACCESS: Record<CacheMode, readonly string[]> = {
  none: [],
  read: ['restore'],
  write: ['restore', 'save'],
  'write-only': ['save'],
}
const TRUSTED_WRITE_TRIGGERS = new Set([
  'delete',
  'page_build',
  'push',
  'registry_package',
  'repository_dispatch',
  'schedule',
  'workflow_dispatch',
])

type CacheRole = 'control' | 'ai-repair' | 'odai-consumer'

interface CacheRoleRule {
  role: CacheRole
  optional?: boolean | undefined
}

const CACHE_ROLE_MODES: Record<CacheRole, CacheMode> = {
  'ai-repair': 'none',
  control: 'none',
  'odai-consumer': 'read',
}
const PROTECTED_CACHE_ROLES = new Map<
  string,
  ReadonlyMap<string, CacheRoleRule>
>([
  [
    'ci-fix.yml',
    new Map<string, CacheRoleRule>([
      ['*', { role: 'ai-repair', optional: true }],
      ['repair', { role: 'ai-repair' }],
    ]),
  ],
  [
    'cron-weekly-update.yml',
    new Map<string, CacheRoleRule>([
      ['check-updates', { role: 'control' }],
      ['update', { role: 'odai-consumer' }],
    ]),
  ],
  [
    'cron-weekly-odai-cache.yml',
    new Map<string, CacheRoleRule>([['verify', { role: 'odai-consumer' }]]),
  ],
  [
    'scan-codeql.yml',
    new Map<string, CacheRoleRule>([['plan', { role: 'control' }]]),
  ],
  [
    'cron-weekly-fuzz.yml',
    new Map<string, CacheRoleRule>([['discover', { role: 'control' }]]),
  ],
  [
    'ci-gates.yml',
    new Map<string, CacheRoleRule>([
      ['validate', { role: 'control', optional: true }],
    ]),
  ],
  [
    'publish-npm.yml',
    new Map<string, CacheRoleRule>([
      ['npm-publish', { role: 'odai-consumer', optional: true }],
    ]),
  ],
])

export interface WorkflowCacheAnalysis {
  findings: string[]
  externalCalls: string[]
}

function parseCacheMode(value: unknown): CacheMode | undefined {
  return typeof value === 'string' && Object.hasOwn(CACHE_ACCESS, value)
    ? (value as CacheMode)
    : undefined
}

function workflowTriggerNames(value: unknown): string[] {
  if (typeof value === 'string') {
    return [value]
  }
  if (Array.isArray(value)) {
    return value.filter(item => typeof item === 'string')
  }
  return isPlainObject(value) ? Object.keys(value) : []
}

interface WorkflowCacheOptions {
  workflowFile?: string | undefined
  resolveLocal?: ((reference: string) => string | undefined) | undefined
  callerMode?: CacheMode | undefined
  lowTrust?: boolean | undefined
  visiting?: ReadonlySet<string> | undefined
}

function analyzeCacheJob(
  job: Record<string, unknown>,
  config: WorkflowCacheOptions & { mode?: CacheMode | undefined },
): WorkflowCacheAnalysis {
  const opts = { __proto__: null, ...config } as typeof config
  const findings: string[] = []
  const externalCalls: string[] = []
  const jobMode = parseCacheMode(job['cache-mode'])
  if ('cache-mode' in job && !jobMode) {
    findings.push('cache-mode must be a supported literal')
  }
  const effective = jobMode ?? opts.mode
  if (opts.lowTrust && effective && CACHE_ACCESS[effective].includes('save')) {
    findings.push('low-trust triggers must not grant cache saves')
  }
  const cap = opts.callerMode
  if (
    effective &&
    cap &&
    CACHE_ACCESS[effective].some(
      operation => !CACHE_ACCESS[cap].includes(operation),
    )
  ) {
    findings.push('cache-mode exceeds the reusable caller cap')
  }
  const nested = analyzeCacheCall(job['uses'], {
    ...config,
    callerMode: effective ?? cap,
  })
  findings.push(...nested.findings)
  externalCalls.push(...nested.externalCalls)
  return { findings, externalCalls }
}

function analyzeCacheCall(
  reference: unknown,
  config: WorkflowCacheOptions,
): WorkflowCacheAnalysis {
  const opts = { __proto__: null, ...config } as typeof config
  if (typeof reference !== 'string') {
    return { findings: [], externalCalls: [] }
  }
  if (!reference.startsWith('./.github/workflows/')) {
    return { findings: [], externalCalls: [reference] }
  }
  if (opts.visiting?.has(reference)) {
    return {
      findings: [`reusable workflow cycle at ${reference}`],
      externalCalls: [],
    }
  }
  const called = opts.resolveLocal?.(reference)
  if (called === undefined) {
    return {
      findings: [`local reusable workflow is unresolved: ${reference}`],
      externalCalls: [],
    }
  }
  return analyzeWorkflowCacheModes(called, {
    ...config,
    visiting: new Set([...(opts.visiting ?? []), reference]),
    workflowFile: reference,
  })
}

function odaiReadinessFindings(
  step: Record<string, unknown>,
  config: { releaseAdvice: boolean },
): string[] {
  const findings: string[] = []
  const inputs = isPlainObject(step['with']) ? step['with'] : {}
  if (
    Object.keys(inputs).some(
      name => name !== 'optional' && name !== 'prebaked-image',
    )
  ) {
    findings.push('ODAI setup accepts only the immutable prebaked-image input')
  }
  if (
    'optional' in inputs &&
    (!config.releaseAdvice || inputs['optional'] !== true)
  ) {
    findings.push('optional ODAI setup is only allowed for release advice')
  }
  const releaseCondition =
    config.releaseAdvice && releaseReadinessCondition(step['if'])
  if (
    ('if' in step && !releaseCondition) ||
    (step['continue-on-error'] !== undefined &&
      step['continue-on-error'] !== false)
  ) {
    findings.push('required ODAI setup must not be skipped or allowed to fail')
  }
  return findings
}

function odaiJobFailureFindings(
  job: Record<string, unknown>,
  config: { hasSetup: boolean },
): string[] {
  if (
    config.hasSetup &&
    job['continue-on-error'] !== undefined &&
    job['continue-on-error'] !== false
  ) {
    return ['required ODAI job must not be allowed to fail']
  }
  return []
}

function publishPathCachingFindings(
  job: Record<string, unknown>,
  options: { releaseAdvice?: boolean | undefined } = {},
): string[] {
  const config = { __proto__: null, ...options }
  if (!config.releaseAdvice || !Array.isArray(job['steps'])) {
    return []
  }
  const installSteps = job['steps'].filter(
    step =>
      isPlainObject(step) &&
      step['uses'] === './.github/actions/vowen/setup-and-install',
  )
  return installSteps.flatMap(step => {
    const inputs = isPlainObject(step['with']) ? step['with'] : {}
    return inputs['cache'] === 'false'
      ? []
      : ['publish path requires setup-and-install cache: false']
  })
}

function cacheRoleFindings(
  job: Record<string, unknown>,
  config: { rule: CacheRoleRule | undefined; mode: CacheMode | undefined },
): string[] {
  const findings: string[] = []
  findings.push(...odaiSetupOrderFindings(job))
  const setupSteps = Array.isArray(job['steps'])
    ? job['steps'].filter(
        step =>
          isPlainObject(step) &&
          step['uses'] === './.github/actions/vowen/setup-and-install',
      )
    : []
  const cacheDisabled =
    setupSteps.length > 0 &&
    setupSteps.every(
      step => isPlainObject(step['with']) && step['with']['cache'] === 'false',
    ) &&
    (job['steps'] as unknown[]).every(step => {
      if (!isPlainObject(step)) return false
      if (typeof step['uses'] === 'string') {
        return [
          './.github/actions/vowen/setup-and-install',
          './.github/actions/vowen/checkout',
          './.github/actions/vowen/github-ci-fix-app-token',
          './.github/actions/vowen/github-pr-branch-app-token',
          './.github/actions/vowen/github-pr-app-token',
          './.github/actions/vowen/upload-artifact',
          './.github/actions/vowen/download-artifact',
        ].includes(step['uses'])
      }
      return (
        typeof step['run'] !== 'string' ||
        !/scripts\/vowen\/cache\//u.test(step['run'])
      )
    })
  const mode =
    parseCacheMode(job['cache-mode']) ?? (cacheDisabled ? 'none' : config.mode)
  const releaseAdvice = jobUsesReleaseAdvice(job)
  const rule =
    config.rule ??
    (releaseAdvice ? ({ role: 'odai-consumer' } as const) : undefined)
  const role = rule?.role
  findings.push(...publishPathCachingFindings(job, { releaseAdvice }))
  if (role && mode !== CACHE_ROLE_MODES[role]) {
    findings.push(
      `protected ${role} role requires cache-mode: ${CACHE_ROLE_MODES[role]}`,
    )
  }
  const steps = odaiSetupSteps(job)
  if ((releaseAdvice || role === 'odai-consumer') && steps.length === 0) {
    findings.push('protected ODAI role requires its setup step')
  }
  if (steps.length && mode !== 'read') {
    findings.push('ODAI consumers require explicit read-only cache access')
  }
  findings.push(...odaiJobFailureFindings(job, { hasSetup: steps.length > 0 }))
  for (const step of steps) {
    findings.push(...odaiReadinessFindings(step, { releaseAdvice }))
  }
  return findings
}

function protectedCacheRoleFindings(
  jobs: Record<string, unknown>,
  config: { workflowFile: string | undefined; mode: CacheMode | undefined },
): string[] {
  const filename = path.posix.basename(normalizePath(config.workflowFile ?? ''))
  const roles =
    PROTECTED_CACHE_ROLES.get(filename) ?? new Map<string, CacheRoleRule>()
  const findings: string[] = []
  for (const [name, rule] of roles) {
    if (!rule.optional && !isPlainObject(jobs[name])) {
      findings.push(`${name}: protected cache role job is missing`)
    }
  }
  for (const [name, job] of Object.entries(jobs)) {
    if (!isPlainObject(job)) {
      continue
    }
    const rule = roles.get(name) ?? roles.get('*')
    const jobFindings = cacheRoleFindings(job, { rule, mode: config.mode })
    findings.push(...jobFindings.map(finding => `${name}: ${finding}`))
  }
  return findings
}

export function analyzeWorkflowCacheModes(
  source: string,
  options: WorkflowCacheOptions = {},
): WorkflowCacheAnalysis {
  const findings: string[] = []
  const externalCalls: string[] = []
  let workflow: unknown
  try {
    workflow = parse(source)
  } catch {
    return { findings: ['invalid workflow YAML'], externalCalls }
  }
  if (!isPlainObject(workflow) || !isPlainObject(workflow['jobs'])) {
    return { findings: ['workflow must contain a jobs mapping'], externalCalls }
  }
  const mode = parseCacheMode(workflow['cache-mode'])
  findings.push(
    ...protectedCacheRoleFindings(workflow['jobs'], {
      workflowFile: options.workflowFile,
      mode,
    }),
  )
  findings.push(
    ...publishedReleaseCacheFindings(workflow, options.workflowFile),
  )
  if ('cache-mode' in workflow && !mode) {
    findings.push(
      'workflow cache-mode must be read, write, write-only, or none',
    )
  }
  const triggers = workflowTriggerNames(workflow['on'])
  const lowTrust =
    options.lowTrust ||
    triggers.length === 0 ||
    triggers.some(
      trigger =>
        trigger !== 'workflow_call' && !TRUSTED_WRITE_TRIGGERS.has(trigger),
    )
  for (const [name, job] of Object.entries(workflow['jobs'])) {
    if (!isPlainObject(job)) {
      continue
    }
    const analysis = analyzeCacheJob(job, { ...options, mode, lowTrust })
    findings.push(...analysis.findings.map(finding => `${name}: ${finding}`))
    externalCalls.push(...analysis.externalCalls)
  }
  return { findings, externalCalls }
}

export function resolveWorkflowCacheSource(
  reference: string,
  config: { workflowFile: string; sources: ReadonlyMap<string, string> },
): string | undefined {
  const opts = { __proto__: null, ...config } as typeof config
  const normalizedFile = normalizePath(opts.workflowFile)
  const workflowRoot = normalizedFile.slice(
    0,
    normalizedFile.lastIndexOf('.github/workflows/'),
  )
  return opts.sources.get(`${workflowRoot}${reference.slice(2)}`)
}

export async function main(): Promise<number> {
  const files = await collectTrackedFiles(
    [
      '.github/workflows/*.{yml,yaml}',
      'template/**/.github/workflows/*.{yml,yaml}',
    ],
    { cwd: REPO_ROOT, dot: true },
  )
  const sources = new Map(
    files.map(file => [
      file,
      readFileSync(path.resolve(REPO_ROOT, file), 'utf8'),
    ]),
  )
  const logger = getScriptLogger()
  let count = 0
  for (const [file, source] of sources) {
    const analysis = analyzeWorkflowCacheModes(source, {
      workflowFile: file,
      resolveLocal(reference) {
        return resolveWorkflowCacheSource(reference, {
          workflowFile: file,
          sources,
        })
      },
    })
    for (const finding of analysis.findings) {
      logger.error(`${file}: ${finding}. Fix the workflow cache-mode policy.`)
      count += 1
    }
    for (const reference of new Set(analysis.externalCalls)) {
      logger.info(
        `${file}: external callee ${reference} requires separate cache-mode review.`,
      )
    }
  }
  return count ? 1 : 0
}

const SCRIPT_META: ScriptMeta = {
  describe: 'checks workflow cache modes and local reusable workflow caps',
  help: 'Usage: node scripts/vowen/check/workflow-cache-modes-are-safe.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
