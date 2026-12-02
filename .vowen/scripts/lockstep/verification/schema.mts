import { Type } from '@sinclair/typebox'
import type { Static } from '@sinclair/typebox'

const relativePath = Type.String({
  minLength: 1,
  pattern: '^(?!/)(?!.*(?:^|/)\\.\\.(?:/|$))[^\\\\\\u0000]+$',
})

export const LockstepVerificationSchema = Type.Object(
  {
    script: relativePath,
    inputs: Type.Array(relativePath, {
      minItems: 1,
      maxItems: 64,
      uniqueItems: true,
    }),
    timeout_seconds: Type.Optional(Type.Integer({ minimum: 1, maximum: 3600 })),
  },
  { additionalProperties: false },
)

export type LockstepVerification = Static<typeof LockstepVerificationSchema>
export type LockstepVerificationStatus = 'passed' | 'failed' | 'unknown'

export interface LockstepAdapterResult {
  status: LockstepVerificationStatus
  features: Array<{
    id: string
    status: LockstepVerificationStatus
    evidence: string[]
  }>
  unmappedChanges: string[]
}

export interface LockstepAdapterInput {
  version: 1
  id: string
  repoRoot: string
  baseline: { sha: string; path: string }
  candidate: {
    sha: string
    path: string
    tag: string
    publishedAt?: string | undefined
    eligible: boolean
  }
  changedFiles: string[]
}

export function isLockstepAdapterResult(
  value: unknown,
): value is LockstepAdapterResult {
  if (!value || typeof value !== 'object') {
    return false
  }
  const record = value as Record<string, unknown>
  const statuses = ['passed', 'failed', 'unknown']
  return (
    statuses.includes(String(record['status'])) &&
    Array.isArray(record['unmappedChanges']) &&
    record['unmappedChanges'].every(item => typeof item === 'string') &&
    Array.isArray(record['features']) &&
    record['features'].every(
      feature =>
        feature !== null &&
        typeof feature === 'object' &&
        typeof feature.id === 'string' &&
        statuses.includes(feature.status) &&
        Array.isArray(feature.evidence) &&
        feature.evidence.every((item: unknown) => typeof item === 'string'),
    )
  )
}

export function lockstepAdapterPassed(result: LockstepAdapterResult): boolean {
  return (
    result.status === 'passed' &&
    result.unmappedChanges.length === 0 &&
    result.features.length > 0 &&
    result.features.every(
      feature => feature.status === 'passed' && feature.evidence.length > 0,
    )
  )
}
