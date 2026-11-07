import crypto from 'node:crypto'

export const PROSE_RECEIPT_SCHEMA_VERSION = 1
export const PROSE_RESULT_STATUSES = Object.freeze([
  'pass',
  'fail',
  'review-required',
  'not-applicable',
  'not-checked',
  'error',
] as const)

export type ProseResultStatus = (typeof PROSE_RESULT_STATUSES)[number]

export interface ProseReceiptVersions {
  readonly checker: string
  readonly parser: string
  readonly policy: string
}

export interface ProseReceiptScope {
  readonly adapter: string
  readonly boundary: string
  readonly destination: string
  readonly profile: string
  readonly repositoryRevision?: string | undefined
  readonly subject: 'content' | 'integration' | 'policy' | 'repository'
}

export interface ProseReceiptLimitation {
  readonly code: string
  readonly detail: string
}

export interface ProseRuleResult {
  readonly evaluator: 'assurance' | 'deterministic' | 'semantic'
  readonly finding?: string | undefined
  readonly ruleId: string
  readonly status: ProseResultStatus
}

export interface ProseEvidenceReference {
  readonly id: string
  readonly sha256: string
}

export interface ProseReceiptBinding {
  readonly configurationSha256: string
  readonly contentSha256: string
  readonly evidence: readonly ProseEvidenceReference[]
  readonly policySha256: string
}

export interface ProseReceiptLimits {
  readonly assessedRuleCount: number
  readonly declaredRuleCount: number
  readonly excludedRuleCount: number
  readonly fullComplianceAssessed: boolean
  readonly limitations: readonly ProseReceiptLimitation[]
  readonly uncheckedRuleCount: number
}

export interface ProseReceipt {
  readonly binding: ProseReceiptBinding
  readonly fullComplianceStatus: ProseResultStatus
  readonly limits: ProseReceiptLimits
  readonly results: readonly ProseRuleResult[]
  readonly schemaVersion: typeof PROSE_RECEIPT_SCHEMA_VERSION
  readonly scope: ProseReceiptScope
  readonly stageStatus: ProseResultStatus
  readonly versions: ProseReceiptVersions
}

export interface CreateProseReceiptInput {
  readonly configuration: string
  readonly content: string
  readonly evidence?: readonly ProseEvidenceReference[] | undefined
  readonly fullComplianceAssessed: boolean
  readonly limitations?: readonly ProseReceiptLimitation[] | undefined
  readonly policy: string
  readonly results: readonly ProseRuleResult[]
  readonly scope: ProseReceiptScope
  readonly versions: ProseReceiptVersions
}

const DIGEST_RE = /^sha256:[0-9a-f]{64}$/u
const EVIDENCE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/#-]{0,127}$/u
const CONTRACT_VALUE_RE = /^\S(?:[\s\S]*\S)?$/u
const EVALUATORS: ReadonlySet<string> = new Set([
  'assurance',
  'deterministic',
  'semantic',
])
const STATUSES: ReadonlySet<string> = new Set(PROSE_RESULT_STATUSES)
const SUBJECTS: ReadonlySet<string> = new Set([
  'content',
  'integration',
  'policy',
  'repository',
])

export function sha256ProseDigest(value: string): string {
  return `sha256:${crypto.createHash('sha256').update(value).digest('hex')}`
}

export function createProseReceipt(
  input: CreateProseReceiptInput,
): ProseReceipt {
  validateContractValue('versions.policy', input.versions.policy)
  validateContractValue('versions.checker', input.versions.checker)
  validateContractValue('versions.parser', input.versions.parser)
  validateScope(input.scope)
  validateResults(input.results)
  const evidence = [...(input.evidence ?? [])].toSorted(compareEvidence)
  validateEvidence(evidence)
  const limitations = [...(input.limitations ?? [])].toSorted(
    compareLimitations,
  )
  validateLimitations(limitations)

  const results = [...input.results].toSorted(compareRuleResults)
  const stageStatus = resultStatus(results)
  const fullComplianceStatus = fullStatus(
    stageStatus,
    input.fullComplianceAssessed ? 'assessed' : 'partial',
    limitations.length,
  )

  return deepFreeze({
    binding: {
      configurationSha256: sha256ProseDigest(input.configuration),
      contentSha256: sha256ProseDigest(input.content),
      evidence,
      policySha256: sha256ProseDigest(input.policy),
    },
    fullComplianceStatus,
    limits: {
      assessedRuleCount: results.filter(
        result =>
          result.status !== 'not-applicable' && result.status !== 'not-checked',
      ).length,
      declaredRuleCount: results.length,
      excludedRuleCount: results.filter(
        result => result.status === 'not-applicable',
      ).length,
      fullComplianceAssessed: input.fullComplianceAssessed,
      limitations,
      uncheckedRuleCount: results.filter(
        result => result.status === 'not-checked',
      ).length,
    },
    results,
    schemaVersion: PROSE_RECEIPT_SCHEMA_VERSION,
    scope: { ...input.scope },
    stageStatus,
    versions: { ...input.versions },
  })
}

export function serializeProseReceipt(receipt: ProseReceipt): string {
  return `${JSON.stringify(sortJsonValue(receipt as unknown as JsonValue))}\n`
}

function fullStatus(
  stageStatus: ProseResultStatus,
  assessment: 'assessed' | 'partial',
  limitationCount: number,
): ProseResultStatus {
  if (stageStatus === 'error' || stageStatus === 'fail') {
    return stageStatus
  }
  if (stageStatus === 'not-checked' || stageStatus === 'review-required') {
    return stageStatus
  }
  return assessment === 'assessed' && limitationCount === 0
    ? 'pass'
    : 'not-checked'
}

function resultStatus(results: readonly ProseRuleResult[]): ProseResultStatus {
  if (results.length === 0) {
    return 'not-checked'
  }
  const statuses = new Set(results.map(result => result.status))
  if (statuses.has('error')) {
    return 'error'
  }
  if (statuses.has('fail')) {
    return 'fail'
  }
  if (statuses.has('review-required')) {
    return 'review-required'
  }
  if (statuses.has('not-checked')) {
    return 'not-checked'
  }
  return 'pass'
}

function validateScope(scope: ProseReceiptScope): void {
  validateContractValue('scope.adapter', scope.adapter)
  validateContractValue('scope.boundary', scope.boundary)
  validateContractValue('scope.destination', scope.destination)
  validateContractValue('scope.profile', scope.profile)
  if (scope.repositoryRevision !== undefined) {
    validateContractValue('scope.repositoryRevision', scope.repositoryRevision)
  }
  if (!SUBJECTS.has(scope.subject)) {
    throw receiptContractError(
      'scope.subject',
      JSON.stringify(scope.subject),
      'a registered receipt subject',
      'use content, integration, policy, or repository',
    )
  }
}

function validateResults(results: readonly ProseRuleResult[]): void {
  const seen = new Set<string>()
  for (const result of results) {
    validateContractValue('results.ruleId', result.ruleId)
    if (!EVALUATORS.has(result.evaluator)) {
      throw receiptContractError(
        `results.${result.ruleId}.evaluator`,
        JSON.stringify(result.evaluator),
        'a registered evaluator type',
        'use assurance, deterministic, or semantic',
      )
    }
    if (!STATUSES.has(result.status)) {
      throw receiptContractError(
        `results.${result.ruleId}.status`,
        JSON.stringify(result.status),
        'a registered prose result status',
        'use the shared PROSE_RESULT_STATUSES vocabulary',
      )
    }
    if (seen.has(result.ruleId)) {
      throw receiptContractError(
        'results.ruleId',
        `duplicate ${JSON.stringify(result.ruleId)}`,
        'one result per rule ID',
        'merge duplicate evaluator outcomes before creating the receipt',
      )
    }
    seen.add(result.ruleId)
    if (result.finding !== undefined) {
      validateContractValue(`results.${result.ruleId}.finding`, result.finding)
    }
  }
}

function validateEvidence(evidence: readonly ProseEvidenceReference[]): void {
  const seen = new Set<string>()
  for (const reference of evidence) {
    if (!EVIDENCE_ID_RE.test(reference.id)) {
      throw receiptContractError(
        'binding.evidence.id',
        JSON.stringify(reference.id),
        'a bounded opaque evidence ID',
        'use letters, digits, dots, slashes, colons, hashes, or hyphens',
      )
    }
    if (!DIGEST_RE.test(reference.sha256)) {
      throw receiptContractError(
        `binding.evidence.${reference.id}.sha256`,
        JSON.stringify(reference.sha256),
        'sha256 followed by 64 lowercase hexadecimal digits',
        'hash the evidence and pass only its digest',
      )
    }
    if (seen.has(reference.id)) {
      throw receiptContractError(
        'binding.evidence.id',
        `duplicate ${JSON.stringify(reference.id)}`,
        'one digest per evidence ID',
        'deduplicate evidence references before creating the receipt',
      )
    }
    seen.add(reference.id)
  }
}

function validateLimitations(
  limitations: readonly ProseReceiptLimitation[],
): void {
  const seen = new Set<string>()
  for (const limitation of limitations) {
    validateContractValue('limits.limitations.code', limitation.code)
    validateContractValue(
      `limits.limitations.${limitation.code}.detail`,
      limitation.detail,
    )
    if (seen.has(limitation.code)) {
      throw receiptContractError(
        'limits.limitations.code',
        `duplicate ${JSON.stringify(limitation.code)}`,
        'one limitation per code',
        'combine duplicate limitations before creating the receipt',
      )
    }
    seen.add(limitation.code)
  }
}

function validateContractValue(where: string, value: string): void {
  if (!CONTRACT_VALUE_RE.test(value)) {
    throw receiptContractError(
      where,
      JSON.stringify(value),
      'a non-empty value without outer whitespace',
      'trim the value and supply its explicit contract identity',
    )
  }
}

function receiptContractError(
  where: string,
  saw: string,
  wanted: string,
  fix: string,
): TypeError {
  return new TypeError(
    `Invalid prose receipt. Where: ${where}. Saw: ${saw}; wanted: ${wanted}. Fix: ${fix}.`,
  )
}

function compareEvidence(
  left: ProseEvidenceReference,
  right: ProseEvidenceReference,
): number {
  return (
    left.id.localeCompare(right.id) || left.sha256.localeCompare(right.sha256)
  )
}

function compareLimitations(
  left: ProseReceiptLimitation,
  right: ProseReceiptLimitation,
): number {
  return left.code.localeCompare(right.code)
}

function compareRuleResults(
  left: ProseRuleResult,
  right: ProseRuleResult,
): number {
  return left.ruleId.localeCompare(right.ruleId)
}

type JsonValue =
  | boolean
  | null
  | number
  | string
  | JsonValue[]
  | { readonly [key: string]: JsonValue | undefined }

function sortJsonValue(value: JsonValue): JsonValue {
  if (Array.isArray(value)) {
    return value.map(sortJsonValue)
  }
  if (value === null || typeof value !== 'object') {
    return value
  }
  const sorted: Record<string, JsonValue> = {}
  const keys = Object.keys(value).toSorted()
  for (let keyIndex = 0, { length } = keys; keyIndex < length; keyIndex += 1) {
    const key = keys[keyIndex]!
    const child = value[key]
    if (child !== undefined) {
      sorted[key] = sortJsonValue(child)
    }
  }
  return sorted
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    const children = Object.values(value)
    for (
      let childIndex = 0, { length } = children;
      childIndex < length;
      childIndex += 1
    ) {
      deepFreeze(children[childIndex])
    }
  }
  return value
}
