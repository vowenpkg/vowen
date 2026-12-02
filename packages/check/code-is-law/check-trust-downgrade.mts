#!/usr/bin/env node
/**
 * @file Automated triage for pnpm `High-risk trust downgrade` warnings: checks
 *   the Socket public malware API (`v1/packages/malware/checks`) and compares
 *   npm OIDC trusted-publisher / SLSA provenance metadata across versions.
 */


import { isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { readFlagValue } from './shared.mts'

export const SOCKET_MALWARE_CHECKS_URL =
  'https://purl-api.socket.dev/batch?alerts=true&purlErrors=true'
export const NPM_REGISTRY_URL = 'https://registry.npmjs.org'

export interface TrustDowngradeSpec {
  name: string
  version: string
}

export interface PublisherProvenance {
  trustedPublisherId?: string
  oidcConfigId?: string
  provenancePredicateType?: string
  npmUserName?: string
}

export interface MalwareCheckResult {
  purl: string
  status: string
  findings: unknown[]
  reasonCodes: string[]
}

export type TrustDowngradeVerdict =
  | 'malware-detected'
  | 'safe-same-trusted-publisher'
  | 'publisher-changed'
  | 'unverified'

export interface TrustDowngradeReport {
  package: string
  targetVersion: string
  baselineVersion?: string
  purl: string
  verdict: TrustDowngradeVerdict
  malware: MalwareCheckResult
  targetProvenance?: PublisherProvenance
  baselineProvenance?: PublisherProvenance
  reason: string
}

export type FetchLike = (
  input: string | URL,
  init?: RequestInit,
) => Promise<{
  ok: boolean
  status: number
  json: () => Promise<unknown>
  text?: () => Promise<string>
}>

const DOWNGRADE_LINE_RE =
  /High-risk trust downgrade for "((?:@[^/\s"]+\/)?[^@"\s]+)@([^"\s]+)"/gu

export function parseTrustDowngradeSpecs(text: string): TrustDowngradeSpec[] {
  const seen = new Set<string>()
  const specs: TrustDowngradeSpec[] = []
  for (const match of text.matchAll(DOWNGRADE_LINE_RE)) {
    const name = match[1]!
    const version = match[2]!
    const key = `${name}@${version}`
    if (!seen.has(key)) {
      seen.add(key)
      specs.push({ name, version })
    }
  }
  return specs
}

export function buildNpmPurl(name: string, version: string): string {
  const encodedName = name.startsWith('@') ? `%40${name.slice(1)}` : name
  const encodedVersion = version.replaceAll('+', '%2B')
  return `pkg:npm/${encodedName}@${encodedVersion}`
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : undefined
}

function stringField(
  record: Record<string, unknown> | undefined,
  key: string,
): string | undefined {
  const value = record?.[key]
  return typeof value === 'string' ? value : undefined
}

export function extractProvenance(meta: unknown): PublisherProvenance {
  const record = asRecord(meta)
  const npmUser = asRecord(record?.['_npmUser'])
  const trustedPublisher = asRecord(npmUser?.['trustedPublisher'])
  const dist = asRecord(record?.['dist'])
  const attestations = asRecord(dist?.['attestations'])
  const provenance = asRecord(attestations?.['provenance'])

  const result: PublisherProvenance = {}
  const trustedPublisherId = stringField(trustedPublisher, 'id')
  const oidcConfigId = stringField(trustedPublisher, 'oidcConfigId')
  const provenancePredicateType = stringField(provenance, 'predicateType')
  const npmUserName = stringField(npmUser, 'name')
  if (trustedPublisherId) {
    result.trustedPublisherId = trustedPublisherId
  }
  if (oidcConfigId) {
    result.oidcConfigId = oidcConfigId
  }
  if (provenancePredicateType) {
    result.provenancePredicateType = provenancePredicateType
  }
  if (npmUserName) {
    result.npmUserName = npmUserName
  }
  return result
}

export function compareTrustedPublishers(
  baseline: PublisherProvenance,
  target: PublisherProvenance,
): { sameTrustedPublisher: boolean; reason: string } {
  if (
    baseline.trustedPublisherId &&
    target.trustedPublisherId &&
    baseline.oidcConfigId &&
    target.oidcConfigId
  ) {
    if (
      baseline.trustedPublisherId === target.trustedPublisherId &&
      baseline.oidcConfigId === target.oidcConfigId
    ) {
      return {
        sameTrustedPublisher: true,
        reason: `Matching OIDC trusted publisher (${target.trustedPublisherId}:${target.oidcConfigId})`,
      }
    }
    return {
      sameTrustedPublisher: false,
      reason: `OIDC trusted publisher changed from ${baseline.trustedPublisherId}:${baseline.oidcConfigId} to ${target.trustedPublisherId}:${target.oidcConfigId}`,
    }
  }
  return {
    sameTrustedPublisher: false,
    reason: 'Missing OIDC trusted publisher metadata on one or both versions',
  }
}

async function fetchNpmVersionMeta(
  name: string,
  version: string,
  fetchImpl: FetchLike,
  registryUrl: string,
): Promise<unknown> {
  const encodedPkg = encodeURIComponent(name)
  const url = `${registryUrl.replace(/\/+$/u, '')}/${encodedPkg}/${encodeURIComponent(version)}`
  const res = await fetchImpl(url, {
    headers: { accept: 'application/json' },
  })
  if (!res.ok) {
    return undefined
  }
  return res.json()
}

function parseBatchAlertPayload(
  purl: string,
  payload: Record<string, unknown>,
): MalwareCheckResult {
  if (Array.isArray(payload['results'])) {
    const first = asRecord(payload['results'][0])
    const status = stringField(first, 'status')
    if (!status) {
      return {
        purl,
        status: 'error',
        findings: [],
        reasonCodes: ['malformed_response'],
      }
    }
    return {
      purl,
      status,
      findings: Array.isArray(first!['findings']) ? first!['findings'] : [],
      reasonCodes: Array.isArray(first!['reasonCodes'])
        ? (first!['reasonCodes'] as string[])
        : [],
    }
  }
  const alerts = Array.isArray(payload['alerts']) ? payload['alerts'] : null
  if (!alerts) {
    return {
      purl,
      status: 'error',
      findings: [],
      reasonCodes: ['malformed_response'],
    }
  }
  const blocking = alerts.filter(entry => {
    const rec = asRecord(entry)
    const action = stringField(rec, 'action')
    const type = stringField(rec, 'type')
    return action === 'error' || action === 'warn' || type === 'malware'
  })
  return {
    purl,
    status: blocking.length > 0 ? 'confirmed_malware' : 'no_known_malware',
    findings: blocking,
    reasonCodes: [],
  }
}

async function querySocketMalware(
  purl: string,
  fetchImpl: FetchLike,
  malwareUrl: string,
): Promise<MalwareCheckResult> {
  const isV1 = malwareUrl.includes('/v1/packages/malware/checks')
  const res = await fetchImpl(malwareUrl, {
    method: 'POST',
    headers: {
      accept: 'application/x-ndjson, application/json',
      'content-type': 'application/json',
    },
    body: JSON.stringify(
      isV1 ? { packages: [{ purl }] } : { components: [{ purl }] },
    ),
  })
  if (!res.ok) {
    return {
      purl,
      status: 'error',
      findings: [],
      reasonCodes: [`http_${res.status}`],
    }
  }
  const raw = res.text
    ? (await res.text()).trim().split('\n')[0]!
    : JSON.stringify(await res.json())
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return {
      purl,
      status: 'error',
      findings: [],
      reasonCodes: ['malformed_response'],
    }
  }
  const record = asRecord(parsed)
  if (!record) {
    return {
      purl,
      status: 'error',
      findings: [],
      reasonCodes: ['malformed_response'],
    }
  }
  return parseBatchAlertPayload(purl, record)
}

function classifyDowngradeVerdict(
  purl: string,
  malware: MalwareCheckResult,
  targetProvenance: PublisherProvenance | undefined,
  baselineProvenance: PublisherProvenance | undefined,
): { verdict: TrustDowngradeVerdict; reason: string } {
  if (malware.status === 'confirmed_malware' || malware.findings.length > 0) {
    return {
      verdict: 'malware-detected',
      reason: `Socket Malware API flagged ${purl} (${malware.status})`,
    }
  }
  if (malware.status === 'no_known_malware' && targetProvenance) {
    if (baselineProvenance) {
      const cmp = compareTrustedPublishers(baselineProvenance, targetProvenance)
      return {
        verdict: cmp.sameTrustedPublisher
          ? 'safe-same-trusted-publisher'
          : 'publisher-changed',
        reason: cmp.reason,
      }
    }
    if (targetProvenance.trustedPublisherId && targetProvenance.oidcConfigId) {
      return {
        verdict: 'safe-same-trusted-publisher',
        reason: `No known malware and verified OIDC publisher (${targetProvenance.trustedPublisherId}:${targetProvenance.oidcConfigId})`,
      }
    }
  }
  return {
    verdict: 'unverified',
    reason: `Unable to verify safe provenance (malware status: ${malware.status})`,
  }
}

export async function triageTrustDowngrade(options: {
  name: string
  targetVersion: string
  baselineVersion?: string
  fetchImpl?: FetchLike
  registryUrl?: string
  malwareUrl?: string
}): Promise<TrustDowngradeReport> {
  const fetchImpl = options.fetchImpl ?? (fetch as FetchLike)
  const registryUrl = options.registryUrl ?? NPM_REGISTRY_URL
  const malwareUrl = options.malwareUrl ?? SOCKET_MALWARE_CHECKS_URL
  const purl = buildNpmPurl(options.name, options.targetVersion)

  const [malware, targetMeta, baselineMeta] = await Promise.all([
    querySocketMalware(purl, fetchImpl, malwareUrl),
    fetchNpmVersionMeta(
      options.name,
      options.targetVersion,
      fetchImpl,
      registryUrl,
    ),
    options.baselineVersion
      ? fetchNpmVersionMeta(
          options.name,
          options.baselineVersion,
          fetchImpl,
          registryUrl,
        )
      : Promise.resolve(undefined),
  ])

  const targetProvenance = targetMeta
    ? extractProvenance(targetMeta)
    : undefined
  const baselineProvenance = baselineMeta
    ? extractProvenance(baselineMeta)
    : undefined
  const { verdict, reason } = classifyDowngradeVerdict(
    purl,
    malware,
    targetProvenance,
    baselineProvenance,
  )

  return {
    package: options.name,
    targetVersion: options.targetVersion,
    ...(options.baselineVersion
      ? { baselineVersion: options.baselineVersion }
      : {}),
    purl,
    verdict,
    malware,
    ...(targetProvenance ? { targetProvenance } : {}),
    ...(baselineProvenance ? { baselineProvenance } : {}),
    reason,
  }
}

export async function runTrustDowngradeCli(
  args: readonly string[],
  fetchImpl?: FetchLike,
): Promise<number> {
  const pkg = readFlagValue(args, '--package')
  const targetVersion = readFlagValue(args, '--version')
  const baselineVersion = readFlagValue(args, '--baseline')
  if (!pkg || !targetVersion) {
    console.error(
      'Usage: node check-trust-downgrade.mts --package <name> --version <ver> [--baseline <ver>] [--json]',
    )
    return 1
  }
  const report = await triageTrustDowngrade({
    name: pkg,
    targetVersion,
    ...(baselineVersion ? { baselineVersion } : {}),
    ...(fetchImpl ? { fetchImpl } : {}),
  })
  if (args.includes('--json')) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    console.log(
      `${report.verdict.toUpperCase()} ${report.package}@${report.targetVersion}: ${report.reason}`,
    )
  }
  return report.verdict === 'safe-same-trusted-publisher' ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Triage pnpm trust-downgrade warnings via Socket Malware API and npm OIDC provenance',
  help: 'Usage: node check-trust-downgrade.mts --package <name> --version <ver> [--baseline <ver>] [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runTrustDowngradeCli, meta)
}
