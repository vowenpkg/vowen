#!/usr/bin/env node

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { Value } from '@sinclair/typebox/value'

import { EXTERNAL_JEV_CLAIMS } from '../ai/eval/external-claims.mts'
import { ExternalClassifierClaimSchema } from '../ai/eval/schema.mts'
import { validateExternalClaim } from '../ai/eval/validate.mts'
import { REPO_ROOT } from '../paths.mts'
import { getScriptLogger } from '../process/script-output.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ExternalClassifierClaim } from '../ai/eval/types.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()
const UNSUPPORTED_SUMMARY_CLAIMS = ['4.7x', '98.6 percent', '98.6%'] as const

export function unsupportedBenchmarkClaims(text: string): string[] {
  const normalized = text.toLowerCase()
  return UNSUPPORTED_SUMMARY_CLAIMS.filter(claim => normalized.includes(claim))
}

export function classifierClaimCatalogErrors(
  claims: readonly ExternalClassifierClaim[],
): string[] {
  const errors: string[] = []
  const urls = new Set<string>()
  for (const claim of claims) {
    if (urls.has(claim.url)) {
      errors.push(`duplicate source ${claim.url}`)
    }
    urls.add(claim.url)
    if (!Value.Check(ExternalClassifierClaimSchema, claim)) {
      errors.push(`schema rejected ${claim.url}`)
      continue
    }
    try {
      validateExternalClaim(claim)
    } catch {
      errors.push(`provenance rejected ${claim.url}`)
    }
  }
  return errors
}

function benchmarkDocumentation(): string {
  return [
    path.join(REPO_ROOT, 'docs/vowen/ai-balancer.md'),
    path.join(REPO_ROOT, 'template/base/universal/docs/vowen/ai-balancer.md'),
  ]
    .filter(existsSync)
    .map(file => readFileSync(file, 'utf8'))
    .join('\n')
}

export async function main(): Promise<number> {
  const errors = classifierClaimCatalogErrors(EXTERNAL_JEV_CLAIMS)
  const unsupported = unsupportedBenchmarkClaims(benchmarkDocumentation())
  for (const claim of unsupported) {
    errors.push(`unsupported summary claim ${claim}`)
  }
  if (errors.length === 0) {
    return 0
  }
  logger.error(
    `Classifier benchmark catalog invalid. Saw: ${errors.join('; ')}. Wanted: unique attributed external claims and receipt-backed summaries. Fix: add provenance or remove the unsupported claim.`,
  )
  return 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks classifier benchmark source provenance and blocks unsupported summary claims',
  help: 'Usage: node .vowen/scripts/check/classifier-benchmark-catalog-is-valid.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
