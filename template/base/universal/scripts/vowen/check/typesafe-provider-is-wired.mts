#!/usr/bin/env node
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from '@fleet/lib-stable/debug/output'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { LOGIN_PROVIDERS } from '../ai/balancer/login.mts'
import {
  TYPESAFE_API_ORIGIN,
  TYPESAFE_DEFAULT_MODEL,
  TYPESAFE_JUDGMENT_PREFIX,
  TYPESAFE_LOCAL_PREFIX,
  TYPESAFE_PROVIDER,
} from '../ai/balancer/typesafe-dispatch.mts'
import {
  JUDGMENT_MODEL,
  JUDGMENT_PROFILES,
} from '../ai/typed-judgment/policy.mts'
import { TYPESAFE_LOOPBACK_CAPABILITY_BYTES } from '../ai/balancer/loopback-auth.mts'
import { CREDENTIAL_SLOTS } from '../ai/provider-credentials.mts'
import { credentialDefinition } from '../auth/catalog.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { getScriptLogger } from '../process/script-output.mts'
import { AI_SOURCE_DIR } from '../paths/ai.mts'
import { REPO_ROOT } from '../paths/runtime.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

export interface TypeSafeSourceFile {
  readonly path: string
  readonly source: string
}

function sourceFiles(directory: string): TypeSafeSourceFile[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      return sourceFiles(file)
    }
    return entry.isFile() && entry.name.endsWith('.mts')
      ? [
          {
            path: path.relative(REPO_ROOT, file),
            source: readFileSync(file, 'utf8'),
          },
        ]
      : []
  })
}

export function typeSafeSourceFiles(): TypeSafeSourceFile[] {
  return [
    AI_SOURCE_DIR,
    path.join(REPO_ROOT, 'scripts', 'keel', 'comment-review'),
    path.join(REPO_ROOT, 'scripts', 'keel', 'prose', 'tone'),
  ].flatMap(sourceFiles)
}

function typeSafeSourcePathEndsWith(
  filePath: string | undefined,
  suffix: string,
): boolean {
  return filePath !== undefined && normalizePath(filePath).endsWith(suffix)
}

export function typeSafeTransportSourceFindings(
  sources: readonly TypeSafeSourceFile[],
): string[] {
  const findings: string[] = []
  const inferenceOwners = sources.filter(
    file =>
      file.source.includes('api.typesafe.ai/v1/systemone') ||
      (file.source.includes('TYPESAFE_API_ORIGIN') &&
        file.source.includes('/v1/systemone')),
  )
  if (
    inferenceOwners.some(file => {
      return (
        !typeSafeSourcePathEndsWith(
          file.path,
          '/ai/balancer/typesafe-dispatch.mts',
        ) &&
        !typeSafeSourcePathEndsWith(
          file.path,
          '/ai/balancer/typesafe-protocol.mts',
        )
      )
    })
  ) {
    findings.push(
      'TypeSafe inference bypasses the canonical dispatch transport',
    )
  }
  const modelPins = sources.filter(file =>
    /['"]jev-\d+\.\d+\.\d+['"]/u.test(file.source),
  )
  if (
    modelPins.length !== 1 ||
    !typeSafeSourcePathEndsWith(
      modelPins[0]?.path,
      '/ai/typed-judgment/policy.mts',
    )
  ) {
    findings.push('TypeSafe model pins have more than one source owner')
  }
  const transportOwners = sources.filter(file =>
    /function createTypeSafeJudgmentTransport\s*\(/u.test(file.source),
  )
  if (
    transportOwners.length !== 1 ||
    !typeSafeSourcePathEndsWith(
      transportOwners[0]?.path,
      '/ai/balancer/typesafe-dispatch.mts',
    )
  ) {
    findings.push('TypeSafe judgment transport has more than one source owner')
  }
  return findings
}

function judgmentProfilesMatchLimits(): boolean {
  return (
    JUDGMENT_PROFILES['compaction-v1'].maxStateBytes === 320 * 1024 &&
    JUDGMENT_PROFILES['hook-v1'].maxStateBytes === 16 * 1024 &&
    JUDGMENT_PROFILES['routing-v1'].maxStateBytes === 16 * 1024 &&
    JUDGMENT_PROFILES['explicit-v1'].maxStateBytes === 64 * 1024
  )
}

function typeSafeCredentialMatches(): boolean {
  const slot = CREDENTIAL_SLOTS.typesafeApiKey
  const definition = credentialDefinition(slot.definitionId)
  if (
    slot.envVar !== 'TYPESAFE_API_KEY' ||
    definition?.purpose !== 'api-key' ||
    definition?.provider !== TYPESAFE_PROVIDER
  ) {
    return false
  }
  return true
}

export function typeSafeProviderWiringFindings(): string[] {
  const findings: string[] = []
  if (!typeSafeCredentialMatches()) {
    findings.push('the TypeSafe credential slot does not match its contract')
  }
  const login = LOGIN_PROVIDERS.find(
    provider => provider.id === TYPESAFE_PROVIDER,
  )
  if (
    login?.slot !== 'typesafeApiKey' ||
    login.methods.length !== 1 ||
    login.methods[0] !== 'key'
  ) {
    findings.push('the TypeSafe key login is absent or ambiguous')
  }
  if (
    TYPESAFE_API_ORIGIN !== 'https://api.typesafe.ai' ||
    TYPESAFE_LOCAL_PREFIX !== '/typesafe' ||
    TYPESAFE_JUDGMENT_PREFIX !== '/v1/judgments' ||
    TYPESAFE_DEFAULT_MODEL !== JUDGMENT_MODEL
  ) {
    findings.push('the TypeSafe endpoint or model default drifted')
  }
  if (!judgmentProfilesMatchLimits()) {
    findings.push('the typed judgment profiles drifted from their byte limits')
  }
  if (TYPESAFE_LOOPBACK_CAPABILITY_BYTES !== 32) {
    findings.push('the TypeSafe loopback capability is not 256-bit')
  }
  findings.push(...typeSafeTransportSourceFindings(typeSafeSourceFiles()))
  return findings
}

export function main(): number {
  const findings = typeSafeProviderWiringFindings()
  if (findings.length === 0) {
    if (!process.argv.includes('--quiet')) {
      debugNs('keel:check', '[typesafe-provider-is-wired] provider wired.')
    }
    return 0
  }
  for (const finding of findings) {
    logger.fail(`[typesafe-provider-is-wired] ${finding}`)
  }
  return 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks the TypeSafe credential, canonical transport, fixed endpoint, and single model pin',
  help: `Usage: node scripts/vowen/check/typesafe-provider-is-wired.mts [--quiet]

  --quiet  print nothing on success`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
