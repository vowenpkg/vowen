#!/usr/bin/env node
import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import process from 'node:process'

import { normalizePath } from './_shared/paths.mts'

import { getScriptLogger } from '../process/script-output.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { VOWEN_WRITING_POLICY } from '../prose/policy/util.mts'
import { REPO_ROOT } from '../paths.mts'

import type { ScriptMeta } from '../process/main/run.mts'
import type { WritingPolicy } from '../prose/policy/types.mts'

const logger = getScriptLogger()
const EVALUATOR_REFERENCE_RE = /[A-Za-z0-9/-]+\.mts/gu

export type ProseEnforcerStatus = 'fail' | 'not-checked' | 'pass'

export interface ProseEnforcerFinding {
  readonly code: string
  readonly message: string
  readonly ruleId: string
}

export interface ProseEnforcerResult {
  readonly declaredModules: readonly string[]
  readonly implementation: WritingPolicy['rules'][number]['implementation']
  readonly reachableModules: readonly string[]
  readonly ruleId: string
  readonly status: ProseEnforcerStatus
}

export interface ProseEnforcerWiringReport {
  readonly findings: readonly ProseEnforcerFinding[]
  readonly passed: boolean
  readonly results: readonly ProseEnforcerResult[]
}

export interface ProseEnforcerWiringOptions {
  readonly policy?: WritingPolicy | undefined
  readonly repoRoot?: string | undefined
}

export function evaluatorModuleReferences(
  evaluator: string,
): readonly string[] {
  return Object.freeze(
    [...new Set(evaluator.match(EVALUATOR_REFERENCE_RE) ?? [])].toSorted(),
  )
}

function proseSourceRoot(repoRoot: string): string {
  const candidates = [
    path.join(
      repoRoot,
      'template',
      'base',
      'universal',
      'scripts',
      'vowen',
      'prose',
    ),
    path.join(repoRoot, '.vowen', 'scripts', 'prose'),
    path.join(repoRoot, 'scripts', 'vowen', 'prose'),
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate
    }
  }
  return candidates[candidates.length - 1]!
}

function proseModules(root: string): readonly string[] {
  if (!existsSync(root)) {
    return []
  }
  const modules: string[] = []
  const pending = [root]
  while (pending.length > 0) {
    const directory = pending.pop()!
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        pending.push(absolute)
      } else if (entry.isFile() && entry.name.endsWith('.mts')) {
        modules.push(absolute)
      }
    }
  }
  return modules.toSorted()
}

export function resolveEvaluatorModule(
  proseRoot: string,
  modules: readonly string[],
  reference: string,
): string | undefined {
  const exact = path.join(proseRoot, reference)
  if (modules.includes(exact)) {
    return exact
  }
  const normalizedSuffix = `/${reference}`
  const matches = modules.filter(modulePath =>
    normalizePath(modulePath).endsWith(normalizedSuffix),
  )
  return matches.length === 1 ? matches[0] : undefined
}

async function moduleLoads(modulePath: string): Promise<boolean> {
  try {
    await import(pathToFileURL(modulePath).href)
    return true
  } catch {
    return false
  }
}

async function evaluateRuleWiring(
  rule: WritingPolicy['rules'][number],
  proseRoot: string,
  modules: readonly string[],
): Promise<{
  findings: ProseEnforcerFinding[]
  result: ProseEnforcerResult
}> {
  const declaredModules = evaluatorModuleReferences(rule.evaluator)
  if (rule.implementation === 'planned') {
    return {
      findings: [],
      result: {
        declaredModules,
        implementation: rule.implementation,
        reachableModules: [],
        ruleId: rule.id,
        status: 'not-checked',
      },
    }
  }

  const reachableModules: string[] = []
  const missingModules: string[] = []
  const unloadableModules: string[] = []
  for (const reference of declaredModules) {
    const resolved = resolveEvaluatorModule(proseRoot, modules, reference)
    if (!resolved) {
      missingModules.push(reference)
    } else if (await moduleLoads(resolved)) {
      reachableModules.push(reference)
    } else {
      unloadableModules.push(reference)
    }
  }

  const findings: ProseEnforcerFinding[] = []
  if (declaredModules.length === 0) {
    findings.push({
      code: 'missing-evaluator-module',
      message: `${rule.id} claims ${rule.implementation} without an evaluator module`,
      ruleId: rule.id,
    })
  }
  if (rule.fixtures.state !== 'implemented') {
    findings.push({
      code: 'unproved-enforcer-claim',
      message: `${rule.id} claims ${rule.implementation} while its fixtures remain planned`,
      ruleId: rule.id,
    })
  }
  if (rule.implementation === 'partial' && reachableModules.length === 0) {
    findings.push({
      code: 'unreachable-partial-enforcer',
      message: `${rule.id} claims partial enforcement without a reachable evaluator`,
      ruleId: rule.id,
    })
  }
  if (rule.implementation === 'implemented') {
    for (
      let index = 0, { length } = missingModules;
      index < length;
      index += 1
    ) {
      const reference = missingModules[index]!
      findings.push({
        code: 'missing-implemented-enforcer',
        message: `${rule.id} claims implementation but ${reference} is absent`,
        ruleId: rule.id,
      })
    }
    for (
      let index = 0, { length } = unloadableModules;
      index < length;
      index += 1
    ) {
      const reference = unloadableModules[index]!
      findings.push({
        code: 'unloadable-implemented-enforcer',
        message: `${rule.id} claims implementation but ${reference} does not load`,
        ruleId: rule.id,
      })
    }
  }
  return {
    findings,
    result: {
      declaredModules,
      implementation: rule.implementation,
      reachableModules: Object.freeze(reachableModules.toSorted()),
      ruleId: rule.id,
      status:
        findings.length > 0
          ? 'fail'
          : rule.implementation === 'implemented'
            ? 'pass'
            : 'not-checked',
    },
  }
}

export async function proseEnforcerWiring(
  options: ProseEnforcerWiringOptions = {},
): Promise<ProseEnforcerWiringReport> {
  const { policy = VOWEN_WRITING_POLICY, repoRoot = REPO_ROOT } = options
  const proseRoot = proseSourceRoot(repoRoot)
  const modules = proseModules(proseRoot)
  const findings: ProseEnforcerFinding[] = []
  const results: ProseEnforcerResult[] = []
  for (const rule of policy.rules) {
    const evaluated = await evaluateRuleWiring(rule, proseRoot, modules)
    findings.push(...evaluated.findings)
    results.push(evaluated.result)
  }
  return Object.freeze({
    findings: Object.freeze(findings),
    passed: findings.length === 0,
    results: Object.freeze(results),
  })
}

export async function main(): Promise<number> {
  const quiet = process.argv.includes('--quiet')
  const report = await proseEnforcerWiring()
  if (!report.passed) {
    for (const finding of report.findings) {
      logger.error(`${finding.code}: ${finding.message}`)
    }
    return 1
  }
  if (!quiet) {
    const planned = report.results.filter(
      result => result.status === 'not-checked',
    ).length
    const implemented = report.results.filter(
      result => result.status === 'pass',
    ).length
    logger.info(
      `Prose enforcer wiring is truthful: ${implemented} implemented; ${planned} planned or partial and not checked.`,
    )
  }
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'verifies prose implementation claims resolve to loadable evaluator modules',
  help: `Usage: node .vowen/scripts/check/prose-enforcers-are-wired.mts [--quiet]

  --quiet  print only failures

Planned rules remain not checked. Partial rules require one reachable evaluator.
Implemented rules require every declared evaluator and implemented fixtures.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
