import path from 'node:path'
import { normalizePath } from '../paths/normalize.mts'

import {
  adoptLegacyClaims,
  claimStoreRoot,
  reconcileLegacyClaims,
} from '../../../packages/ai/catalog/hooks/vowen/_shared/claims.mts'
import type { LegacyClaimAdoptionResult } from '../../../packages/ai/catalog/hooks/vowen/_shared/claims.mts'
import type { ClaimContext } from './claim-tools.mts'
import type { LegacyClaimReconciliationResult } from '../../../packages/ai/catalog/hooks/vowen/_shared/claims/legacy-reconciliation.mts'

export function runLegacyClaimRecovery(
  context: ClaimContext,
  verb: string | undefined,
  argv: readonly string[],
): LegacyClaimAdoptionResult | LegacyClaimReconciliationResult | undefined {
  if (verb === 'adopt-legacy') {
    return runLegacyClaimAdoption(context, argv)
  }
  if (verb === 'reconcile-legacy') {
    return runLegacyClaimReconciliation(context, argv)
  }
  return undefined
}

export function runLegacyClaimReconciliation(
  context: ClaimContext,
  argv: readonly string[],
): LegacyClaimReconciliationResult {
  if (!context.actorId || !context.harness || !context.projectDir) {
    throw new Error(
      'Legacy reconciliation requires a native session identity and repository root.',
    )
  }
  const options = parseLegacyClaimAdoptionArguments(argv)
  const fingerprints = options.expectedFingerprint?.split(':')
  return reconcileLegacyClaims(claimStoreRoot(context.projectDir), {
    actorId: context.actorId,
    harness: context.harness,
    actorIds: [options.legacyActorId, ...options.paths],
    apply: options.apply,
    expectedSnapshotFingerprint: fingerprints?.[0],
    expectedLegacyFingerprint:
      fingerprints?.length === 2 ? fingerprints[1] : undefined,
    proof: options.proof,
    writersQuiesced: options.writersQuiesced,
  })
}

export interface LegacyClaimAdoptionArguments {
  readonly apply: boolean
  readonly expectedFingerprint?: string | undefined
  readonly legacyActorId: string
  readonly paths: readonly string[]
  readonly proof: string
  readonly writersQuiesced: boolean
}

export function parseLegacyClaimAdoptionArguments(
  argv: readonly string[],
): LegacyClaimAdoptionArguments {
  const legacyActorId = argv[0]
  if (!legacyActorId || !/^[0-9a-f]{16}$/.test(legacyActorId)) {
    throw new Error(
      'adopt-legacy needs a legacy actor ID followed by exact claimed paths.',
    )
  }
  const flags = new Map<string, string>()
  const paths: string[] = []
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i]!
    if (!arg.startsWith('-')) {
      paths.push(arg)
      continue
    }
    if (flags.has(arg)) {
      throw new Error(`Duplicate adoption option: ${arg}`)
    }
    if (arg === '--apply' || arg === '--json' || arg === '--writers-quiesced') {
      flags.set(arg, 'true')
      continue
    }
    if (
      !['--proof', '--expected-fingerprint', '--harness', '--session'].includes(
        arg,
      )
    ) {
      throw new Error(`Unknown adoption option: ${arg}`)
    }
    const value = argv[++i]
    if (!value || value.startsWith('--')) {
      throw new Error(`Adoption option ${arg} needs a value.`)
    }
    flags.set(arg, value)
  }
  return {
    apply: flags.has('--apply'),
    expectedFingerprint: flags.get('--expected-fingerprint'),
    legacyActorId,
    paths,
    proof: flags.get('--proof') ?? '',
    writersQuiesced: flags.has('--writers-quiesced'),
  }
}

export function runLegacyClaimAdoption(
  context: ClaimContext,
  argv: readonly string[],
): LegacyClaimAdoptionResult {
  if (!context.actorId || !context.harness || !context.projectDir) {
    throw new Error(
      'Legacy adoption requires a native session identity and repository root.',
    )
  }
  const options = parseLegacyClaimAdoptionArguments(argv)
  return adoptLegacyClaims(claimStoreRoot(context.projectDir), {
    ...options,
    actorId: context.actorId,
    harness: context.harness,
    paths: options.paths.map(target =>
      resolveLegacyAdoptionPath(context.projectDir!, target),
    ),
  })
}

function resolveLegacyAdoptionPath(repoRoot: string, target: string): string {
  const resolved = path.resolve(repoRoot, target)
  const relative = normalizePath(path.relative(repoRoot, resolved))
  if (
    relative === '..' ||
    relative.startsWith('../') ||
    path.isAbsolute(relative)
  ) {
    throw new Error('Legacy adoption paths must remain inside this repository.')
  }
  return resolved
}
