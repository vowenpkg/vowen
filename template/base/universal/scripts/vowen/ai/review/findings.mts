import { isPlainObject } from '@fleet/lib-stable/objects/predicates'

export type ReviewSeverity = 'critical' | 'high' | 'medium' | 'low'

export type ReviewFinding = {
  readonly id: string
  readonly rootCause: string
  readonly file: string
  readonly line: number
  readonly severity: ReviewSeverity
  readonly claim: string
  readonly trigger: string
  readonly reachableFailurePath: string
  readonly impact: string
  readonly evidence: string
  readonly reviewers: readonly string[]
  readonly relatedLocations: readonly string[]
  readonly status:
    | 'unverified'
    | 'confirmed'
    | 'refuted'
    | 'unresolved'
    | 'design-decision'
  readonly verifierReason: string | undefined
  readonly suggestedFix: string | undefined
  readonly suggestion: string | undefined
}

export type FindingCandidate = Omit<
  ReviewFinding,
  | 'id'
  | 'reviewers'
  | 'relatedLocations'
  | 'status'
  | 'verifierReason'
  | 'suggestedFix'
  | 'suggestion'
> & {
  readonly suggestedFix: string | undefined
  readonly suggestion: string | undefined
}

export type FindingVerification = {
  readonly id: string
  readonly status: 'confirmed' | 'refuted' | 'unresolved' | 'design-decision'
  readonly reason: string
}

export type FindingSuggestion = {
  readonly id: string
  readonly suggestedFix: string
  readonly suggestion: string | undefined
}

export function parseFindingCandidates(
  value: string,
  reviewer: string,
): {
  readonly findings: readonly ReviewFinding[]
  readonly error: string | undefined
} {
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    return { findings: [], error: 'finder returned invalid JSON' }
  }
  const rows = candidateRows(parsed)
  if (!rows) {
    return {
      findings: [],
      error: 'finder JSON did not contain a findings array',
    }
  }
  const findings: ReviewFinding[] = []
  for (let index = 0; index < rows.length; index += 1) {
    const parsedCandidate = parseCandidate(rows[index])
    if (!parsedCandidate.candidate) {
      return {
        findings: [],
        error: `finder candidate ${index + 1} failed schema validation: ${parsedCandidate.error}`,
      }
    }
    findings.push({
      ...parsedCandidate.candidate,
      id: findingId(parsedCandidate.candidate),
      reviewers: [reviewer],
      relatedLocations: [],
      status: 'unverified',
      verifierReason: undefined,
    })
  }
  return { findings, error: undefined }
}

export function mergeFindingCandidates(
  candidates: readonly ReviewFinding[],
): ReviewFinding[] {
  const findings = new Map<string, ReviewFinding>()
  for (const candidate of candidates) {
    const key = findingId(candidate)
    const existing = findings.get(key)
    if (!existing) {
      findings.set(key, { ...candidate, id: key })
      continue
    }
    findings.set(key, {
      ...existing,
      severity:
        severityRank(candidate.severity) > severityRank(existing.severity)
          ? candidate.severity
          : existing.severity,
      reviewers: [...new Set([...existing.reviewers, ...candidate.reviewers])],
      relatedLocations: [
        ...new Set([
          ...existing.relatedLocations,
          `${candidate.file}:${candidate.line}`,
        ]),
      ],
      evidence:
        existing.evidence === candidate.evidence
          ? existing.evidence
          : `${existing.evidence}\n\nRelated evidence: ${candidate.evidence}`,
      suggestedFix: existing.suggestedFix ?? candidate.suggestedFix,
      suggestion: existing.suggestion ?? candidate.suggestion,
    })
  }
  return [...findings.values()]
}

export function parseFindingVerifications(value: string): {
  readonly verifications: readonly FindingVerification[]
  readonly error: string | undefined
} {
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    return { verifications: [], error: 'verifier returned invalid JSON' }
  }
  if (!isPlainObject(parsed) || !Array.isArray(parsed['verifications'])) {
    return {
      verifications: [],
      error: 'verifier JSON did not contain a verifications array',
    }
  }
  const verifications: FindingVerification[] = []
  for (const row of parsed['verifications']) {
    if (!isPlainObject(row)) {
      return {
        verifications: [],
        error: 'verifier returned a malformed finding decision',
      }
    }
    const id = row['id']
    const status = row['status']
    const reason = row['reason']
    if (
      typeof id !== 'string' ||
      !['confirmed', 'refuted', 'unresolved', 'design-decision'].includes(
        String(status),
      ) ||
      typeof reason !== 'string' ||
      reason.trim().length === 0
    ) {
      return {
        verifications: [],
        error: 'verifier returned a finding decision outside the schema',
      }
    }
    verifications.push({
      id,
      status: status as FindingVerification['status'],
      reason,
    })
  }
  return { verifications, error: undefined }
}

export function applyFindingVerifications(
  findings: readonly ReviewFinding[],
  verifications: readonly FindingVerification[],
): ReviewFinding[] {
  const decisions = new Map(
    verifications.map(decision => [decision.id, decision]),
  )
  return findings.map(finding => {
    const decision = decisions.get(finding.id)
    return decision
      ? { ...finding, status: decision.status, verifierReason: decision.reason }
      : {
          ...finding,
          status: 'unresolved',
          verifierReason: 'No independent verifier result was available.',
        }
  })
}

export function applyFindingSuggestions(
  findings: readonly ReviewFinding[],
  suggestions: readonly FindingSuggestion[],
): ReviewFinding[] {
  const byId = new Map(
    suggestions.map(suggestion => [suggestion.id, suggestion]),
  )
  return findings.map(finding => {
    const suggestion = byId.get(finding.id)
    return suggestion
      ? {
          ...finding,
          suggestedFix: suggestion.suggestedFix,
          suggestion: suggestion.suggestion,
        }
      : finding
  })
}

export function renderFindingReport(
  findings: readonly ReviewFinding[],
): string {
  if (findings.length === 0) {
    return '## Findings\n\nNo actionable findings were returned by the available reviewers.\n'
  }
  const rows = findings.map((finding, index) => {
    const lines = [
      `### ${index + 1}. ${finding.claim}`,
      '',
      `Severity: ${capitalize(finding.severity)} · Status: ${finding.status}`,
      `Location: \`${finding.file}:${finding.line}\``,
      '',
      `${finding.impact} ${finding.trigger}`,
    ]
    if (finding.suggestedFix) {
      lines.push('', `Suggested fix: ${finding.suggestedFix}`)
    }
    if (finding.suggestion) {
      lines.push('', '```suggestion', finding.suggestion, '```')
    }
    lines.push(
      '',
      '<details>',
      '<summary>Evidence and review notes</summary>',
      '',
      `Reachable failure path: ${finding.reachableFailurePath}`,
      `Evidence: ${finding.evidence}`,
      `Independent verification: ${finding.verifierReason ?? 'Unavailable.'}`,
      `Reviewers: ${finding.reviewers.join(', ')}`,
      ...(finding.relatedLocations.length > 0
        ? [`Related locations: ${finding.relatedLocations.join(', ')}`]
        : []),
      '',
      '</details>',
    )
    return lines.join('\n')
  })
  const structured = JSON.stringify(findings, undefined, 2)
  return `## Findings\n\n${rows.join('\n\n')}\n\n<details>\n<summary>Structured finding data</summary>\n\n\`\`\`json\n${structured}\n\`\`\`\n\n</details>\n`
}

export function candidateRows(value: unknown): unknown[] | undefined {
  if (Array.isArray(value)) {
    return value
  }
  return isPlainObject(value) && Array.isArray(value['findings'])
    ? value['findings']
    : undefined
}

export function parseCandidate(value: unknown): {
  readonly candidate: FindingCandidate | undefined
  readonly error: string | undefined
} {
  if (!isPlainObject(value)) {
    return { candidate: undefined, error: 'expected an object' }
  }
  const severity = value['severity']
  const fields = [
    'rootCause',
    'file',
    'claim',
    'trigger',
    'reachableFailurePath',
    'impact',
    'evidence',
  ] as const
  const suggestedFix = value['suggestedFix']
  const suggestion = value['suggestion']
  if (!['critical', 'high', 'low', 'medium'].includes(String(severity))) {
    return { candidate: undefined, error: 'severity must be a known value' }
  }
  if (
    typeof value['line'] !== 'number' ||
    !Number.isSafeInteger(value['line']) ||
    value['line'] < 1
  ) {
    return { candidate: undefined, error: 'line must be a positive integer' }
  }
  for (let index = 0, { length } = fields; index < length; index += 1) {
    const field = fields[index]!
    if (typeof value[field] !== 'string' || value[field].trim().length === 0) {
      return {
        candidate: undefined,
        error: `${field} must be a non-empty string`,
      }
    }
  }
  if (suggestedFix !== undefined && typeof suggestedFix !== 'string') {
    return {
      candidate: undefined,
      error: 'suggestedFix must be a string when present',
    }
  }
  if (suggestion !== undefined && typeof suggestion !== 'string') {
    return {
      candidate: undefined,
      error: 'suggestion must be a string when present',
    }
  }
  return {
    candidate: {
      rootCause: value['rootCause'] as string,
      file: value['file'] as string,
      line: value['line'],
      severity: severity as ReviewSeverity,
      claim: value['claim'] as string,
      trigger: value['trigger'] as string,
      reachableFailurePath: value['reachableFailurePath'] as string,
      impact: value['impact'] as string,
      evidence: value['evidence'] as string,
      suggestedFix: typeof suggestedFix === 'string' ? suggestedFix : undefined,
      suggestion: typeof suggestion === 'string' ? suggestion : undefined,
    },
    error: undefined,
  }
}

export function validateFindingSuggestions(
  findings: readonly ReviewFinding[],
  diffPatch: string,
): ReviewFinding[] {
  const changedLines = new Set<string>()
  let currentFile = ''
  let lineNumber = 0
  const patchLines = diffPatch.split(/\r?\n/u)
  for (
    let patchIndex = 0, { length } = patchLines;
    patchIndex < length;
    patchIndex += 1
  ) {
    const patchLine = patchLines[patchIndex]!
    if (patchLine.startsWith('+++ b/')) {
      currentFile = patchLine.slice('+++ b/'.length)
      continue
    }
    if (patchLine.startsWith('@@')) {
      const match = /\+(\d+)/u.exec(patchLine)
      lineNumber = match ? Number(match[1]) : 0
      continue
    }
    if (patchLine.startsWith('+') && !patchLine.startsWith('+++')) {
      changedLines.add(`${currentFile}:${lineNumber}`)
      lineNumber += 1
      continue
    }
    if (patchLine.startsWith(' ')) {
      lineNumber += 1
    }
  }
  return findings.map(finding =>
    finding.suggestion && !changedLines.has(`${finding.file}:${finding.line}`)
      ? { ...finding, suggestion: undefined }
      : finding,
  )
}

export function findingId(finding: Pick<ReviewFinding, 'rootCause'>): string {
  return normalizeRootCause(finding.rootCause)
}

export function normalizeRootCause(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, ' ')
    .trim()
}

export function severityRank(severity: ReviewSeverity): number {
  return { critical: 4, high: 3, medium: 2, low: 1 }[severity]
}

export function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1)
}
export function attachRebuttalNotes(
  findings: readonly ReviewFinding[],
  output: string,
): ReviewFinding[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(output)
  } catch {
    return [...findings]
  }
  if (!isPlainObject(parsed) || !Array.isArray(parsed['rebuttals'])) {
    return [...findings]
  }
  const notes = new Map<string, string>()
  for (const row of parsed['rebuttals']) {
    if (
      isPlainObject(row) &&
      typeof row['id'] === 'string' &&
      typeof row['response'] === 'string' &&
      row['response'].trim().length > 0
    ) {
      notes.set(row['id'], row['response'])
    }
  }
  return findings.map(finding => {
    const note = notes.get(finding.id)
    return note
      ? {
          ...finding,
          verifierReason:
            `${finding.verifierReason ?? ''} Rebuttal: ${note}`.trim(),
        }
      : finding
  })
}
