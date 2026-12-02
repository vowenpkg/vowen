#!/usr/bin/env node
/**
 * @file Structured `@law-upstream` lifecycle registry and `--audit-upstreams`
 *   checker for workaround Code-is-Law rules. Tracks `{ repo, issue,
 *   checkedTag, sourceUrl }` metadata so upstream workarounds never rot
 *   silently after an upstream fix lands.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { runLawUpstreamAudit } from './law-upstream-audit.mts'
import type {
  LawUpstreamKind,
  LawUpstreamMetadata,
  UpstreamAuditResult,
  UpstreamAuditStatus,
  UpstreamAuditSummary,
  UpstreamJsonFetcher,
} from './law-upstream-audit.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { toPosix } from './shared.mts'

export type {
  LawUpstreamKind,
  LawUpstreamMetadata,
  UpstreamAuditResult,
  UpstreamAuditStatus,
  UpstreamAuditSummary,
  UpstreamJsonFetcher,
}

export interface LawUpstreamRegistryViolation {
  file: string
  lawId: string
  rule:
    | 'law-upstream-missing-file'
    | 'law-upstream-invalid-repo'
    | 'law-upstream-invalid-url'
    | 'law-upstream-invalid-tag'
    | 'law-upstream-malformed-annotation'
    | 'law-upstream-duplicate-id'
    | 'law-upstream-metadata-drift'
  message: string
}

export interface LawUpstreamRegistrySummary {
  ok: boolean
  checkedEntries: number
  inlineAnnotations: number
  violations: LawUpstreamRegistryViolation[]
}

export const LAW_UPSTREAM_REGISTRY: readonly LawUpstreamMetadata[] = [
  {
    lawId: 'rolldown-filter-regex',
    file: 'packages/check/codify/check-rolldown-config.mts',
    repo: 'rolldown/rolldown',
    issue: 12_240,
    kind: 'issue',
    checkedTag: 'v1.5.1',
    sourceUrl:
      'https://github.com/rolldown/rolldown/blob/v1.5.1/crates/rolldown_utils/src/js_regex.rs#L101-L166',
    summary:
      'Forbid Unicode shorthands in Rolldown filter.code regexes (<v1.5.1) and lookarounds/backreferences/y/v flags forcing regress fallback (PR #12247).',
    expiresWhen:
      'Rolldown compiles filter regexes without Unicode shorthand overhead and closes rolldown#12240.',
  },
  {
    lawId: 'rolldown-output-hygiene',
    file: 'packages/check/codify/check-rolldown-config.mts',
    repo: 'nodejs/undici',
    issue: 6366,
    kind: 'pr',
    checkedTag: 'v8.14.1',
    sourceUrl: 'https://github.com/nodejs/undici/pull/6366',
    summary:
      'Require charset: ascii, JSDoc stripping, no deprecated legalComments, and finally bundle.close() on Rolldown builds.',
    expiresWhen:
      'Rolldown defaults to single-byte ASCII output and strips JSDoc automatically.',
  },
  {
    lawId: 'rolldown-compile-hint',
    file: 'packages/check/codify/check-rolldown-config.mts',
    repo: 'rolldown/rolldown',
    issue: 5344,
    kind: 'issue',
    checkedTag: 'v1.5.0',
    sourceUrl: 'https://github.com/rolldown/rolldown/issues/5344',
    summary:
      'Emit V8 explicit compile hints in chunk-scoped output.postBanner instead of output.banner.',
    expiresWhen:
      'Rolldown preserves compile-hint comments in output.banner and scopes them per startup chunk.',
  },
  {
    lawId: 'node-security-floors',
    file: 'packages/check/codify/check-engines.mts',
    repo: 'nodejs/node',
    issue: 'post-eMudhra-brotli-floors',
    kind: 'advisory',
    checkedTag: 'v26.12.1',
    sourceUrl: 'https://nodejs.org/en/blog/vulnerability/',
    summary:
      'Enforce post-eMudhra CA and Brotli security floors (^22.23.4 || ^24.22.1 || >=26.12.1) on engines.node.',
    expiresWhen:
      'Tracked Node.js release lines reach EOL or security floors advance to newer patched releases.',
  },
] as const

const REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u
const ANNOTATION_RE = /@law-upstream\s+(\{[^\n]+\})/gu

function readOptionalString(
  obj: Record<string, unknown>,
  key: string,
  fallback = '',
): string {
  const val = obj[key]
  return typeof val === 'string' ? val : fallback
}

function resolveUpstreamKind(
  rawKind: unknown,
  issue: number | string,
): LawUpstreamKind {
  if (rawKind === 'issue' || rawKind === 'pr' || rawKind === 'advisory') {
    return rawKind
  }
  return typeof issue === 'number' ? 'issue' : 'advisory'
}

function parseAnnotationRecord(
  normalized: string,
  rawJson: string,
): { entry?: LawUpstreamMetadata; violation?: LawUpstreamRegistryViolation } {
  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(rawJson) as Record<string, unknown>
  } catch (error) {
    return {
      violation: {
        file: normalized,
        lawId: 'unknown',
        rule: 'law-upstream-malformed-annotation',
        message: `Invalid JSON in @law-upstream annotation in "${normalized}": ${String(error)}`,
      },
    }
  }
  const lawId = readOptionalString(parsed, 'lawId')
  const repo = readOptionalString(parsed, 'repo')
  const issue = parsed['issue']
  const checkedTag = readOptionalString(parsed, 'checkedTag')
  const sourceUrl = readOptionalString(parsed, 'sourceUrl')
  const validIssue = typeof issue === 'number' || typeof issue === 'string'
  if (!lawId || !repo || !validIssue || !checkedTag || !sourceUrl) {
    return {
      violation: {
        file: normalized,
        lawId: lawId || 'unknown',
        rule: 'law-upstream-malformed-annotation',
        message: `@law-upstream annotation in "${normalized}" must include lawId, repo, issue, checkedTag, and sourceUrl.`,
      },
    }
  }
  return {
    entry: {
      lawId,
      file: normalized,
      repo,
      issue,
      kind: resolveUpstreamKind(parsed['kind'], issue),
      checkedTag,
      sourceUrl,
      summary: readOptionalString(
        parsed,
        'summary',
        `Upstream workaround ${lawId}`,
      ),
      expiresWhen: readOptionalString(
        parsed,
        'expiresWhen',
        'Upstream fix lands in a tracked release.',
      ),
    },
  }
}

export function extractLawUpstreamAnnotations(
  relPath: string,
  text: string,
): {
  entries: LawUpstreamMetadata[]
  violations: LawUpstreamRegistryViolation[]
} {
  const entries: LawUpstreamMetadata[] = []
  const violations: LawUpstreamRegistryViolation[] = []
  const normalized = toPosix(relPath)

  for (const match of text.matchAll(ANNOTATION_RE)) {
    const parsed = parseAnnotationRecord(normalized, match[1]!)
    if (parsed.entry) {
      entries.push(parsed.entry)
    }
    if (parsed.violation) {
      violations.push(parsed.violation)
    }
  }

  return { entries, violations }
}

function pushUpstreamViolation(
  violations: LawUpstreamRegistryViolation[],
  entry: LawUpstreamMetadata,
  rule: LawUpstreamRegistryViolation['rule'],
  message: string,
): void {
  violations.push({ file: entry.file, lawId: entry.lawId, rule, message })
}

function validateUpstreamEntry(
  rootDir: string,
  entry: LawUpstreamMetadata,
  violations: LawUpstreamRegistryViolation[],
): void {
  if (!existsSync(path.resolve(rootDir, entry.file))) {
    pushUpstreamViolation(
      violations,
      entry,
      'law-upstream-missing-file',
      `Tracked law file "${entry.file}" for "${entry.lawId}" does not exist.`,
    )
  }
  if (!REPO_SLUG_RE.test(entry.repo)) {
    pushUpstreamViolation(
      violations,
      entry,
      'law-upstream-invalid-repo',
      `Invalid upstream repo "${entry.repo}" for "${entry.lawId}"; expected owner/name.`,
    )
  }
  if (!entry.sourceUrl.startsWith('https://')) {
    pushUpstreamViolation(
      violations,
      entry,
      'law-upstream-invalid-url',
      `Upstream sourceUrl "${entry.sourceUrl}" for "${entry.lawId}" must use https://.`,
    )
  }
  if (!entry.checkedTag.trim()) {
    pushUpstreamViolation(
      violations,
      entry,
      'law-upstream-invalid-tag',
      `Upstream entry "${entry.lawId}" must declare a non-empty checkedTag.`,
    )
  }
}

function checkInlineDrift(
  entry: LawUpstreamMetadata,
  registeredById: ReadonlyMap<string, LawUpstreamMetadata>,
  violations: LawUpstreamRegistryViolation[],
): void {
  const reg = registeredById.get(entry.lawId)
  if (
    reg &&
    (reg.repo !== entry.repo ||
      reg.issue !== entry.issue ||
      reg.kind !== entry.kind ||
      reg.checkedTag !== entry.checkedTag ||
      reg.sourceUrl !== entry.sourceUrl)
  ) {
    pushUpstreamViolation(
      violations,
      entry,
      'law-upstream-metadata-drift',
      `Inline @law-upstream "${entry.lawId}" (${entry.repo}#${entry.issue}@${entry.checkedTag}) drifts from registry (${reg.repo}#${reg.issue}@${reg.checkedTag}).`,
    )
  }
}

export function checkLawUpstreamRegistry(
  rootDir = REPO_ROOT,
  entries: readonly LawUpstreamMetadata[] = LAW_UPSTREAM_REGISTRY,
): LawUpstreamRegistrySummary {
  const violations: LawUpstreamRegistryViolation[] = []
  const scannedFiles = new Set<string>()
  const registeredById = new Map<string, LawUpstreamMetadata>()
  let inlineAnnotations = 0
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const entry = entries[i]!
    if (registeredById.has(entry.lawId)) {
      pushUpstreamViolation(
        violations,
        entry,
        'law-upstream-duplicate-id',
        `Duplicate lawId "${entry.lawId}" in LAW_UPSTREAM_REGISTRY.`,
      )
    } else {
      registeredById.set(entry.lawId, entry)
    }
    validateUpstreamEntry(rootDir, entry, violations)
  }
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const entry = entries[i]!
    if (scannedFiles.has(entry.file)) {
      continue
    }
    scannedFiles.add(entry.file)
    const abs = path.resolve(rootDir, entry.file)
    if (!existsSync(abs)) {
      continue
    }
    const extracted = extractLawUpstreamAnnotations(
      entry.file,
      readFileSync(abs, 'utf8'),
    )
    inlineAnnotations += extracted.entries.length
    violations.push(...extracted.violations)
    for (let j = 0, eLen = extracted.entries.length; j < eLen; j += 1) {
      const inlineEntry = extracted.entries[j]!
      validateUpstreamEntry(rootDir, inlineEntry, violations)
      checkInlineDrift(inlineEntry, registeredById, violations)
    }
  }
  return {
    ok: violations.length === 0,
    checkedEntries: entries.length,
    inlineAnnotations,
    violations,
  }
}

export async function auditLawUpstreams(
  _rootDir = REPO_ROOT,
  options: {
    entries?: readonly LawUpstreamMetadata[]
    fetchJson?: UpstreamJsonFetcher
  } = {},
): Promise<UpstreamAuditSummary> {
  return await runLawUpstreamAudit(
    options.entries ?? LAW_UPSTREAM_REGISTRY,
    options.fetchJson,
  )
}

export async function runLawUpstreamRegistryCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): Promise<number> {
  if (args.includes('--audit-upstreams')) {
    const audit = await auditLawUpstreams(rootDir)
    if (args.includes('--json')) {
      console.log(JSON.stringify(audit, null, 2))
    } else {
      for (let i = 0, { length } = audit.results; i < length; i += 1) {
        const r = audit.results[i]!
        const tail = r.latestTag ? ` -> latest ${r.latestTag}` : ''
        console.log(
          `[${r.status}] ${r.lawId} (${r.repo}#${r.issue} @ ${r.checkedTag}${tail}): ${r.recommendation}`,
        )
      }
    }
    return audit.ok ? 0 : 1
  }
  const summary = checkLawUpstreamRegistry(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Law upstream registry valid (${summary.checkedEntries} registered, ${summary.inlineAnnotations} inline @law-upstream annotations).`,
    )
  } else {
    for (let i = 0, { length } = summary.violations; i < length; i += 1) {
      const v = summary.violations[i]!
      console.error(`FAIL [${v.rule}] ${v.file} (${v.lawId}): ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'Validate structured @law-upstream workaround metadata and audit upstream release/issue status (--audit-upstreams)',
  help: 'Usage: node law-upstream-registry.mts [--audit-upstreams] [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(() => runLawUpstreamRegistryCli(process.argv.slice(2)), SCRIPT_META)
}
