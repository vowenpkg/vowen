/**
 * @file Single source of truth for timeless-documentation rules shared by
 *   PreToolUse AI hooks (`anti-prose-guard`, `code-is-law` hook), the oxlint
 *   comment rule (`vowen/no-timeless-doc-drift`), and `check-timeless-docs.mts`.
 *   Zero Node/filesystem imports so this module stays 100% V8-snapshot-safe.
 */

export type TimelessDocRule =
  | 'dated-doc-entry'
  | 'stage-phase-label'
  | 'stage-wave-label'
  | 'stage-tier-label'
  | 'rollout-version-label'
  | 'shipped-label'

export interface TimelessDocViolation {
  file: string
  line: number
  rule: TimelessDocRule
  match: string
  message: string
}

export interface TimelessDocFixResult {
  changed: boolean
  text: string
  fixesApplied: number
}

export const TIMELESS_DOCS_ALLOW_MARKER = 'timeless-docs: allow'

const ALLOW_DIRECTIVE_RE = /timeless-docs:\s*allow/u
const FENCE_OPEN_RE = /^\s*(`{3,}|~{3,})/u
const PROTOCOL_DATE_RE = /\b(?:2025-11-25|2026-07-28)\b/u
const ISO_DATE_RE =
  /\b202[4-9]-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12][0-9]|3[01]))?\b/u
const MONTH_YEAR_RE =
  /\b(?:(?:0?[1-9]|[12][0-9]|3[01])\s+)?(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+202[4-9]\b/iu
const DATE_HEADER_RE = /^\s*Date:\s*20\d{2}-\d{2}-\d{2}\s*$/iu
const STAGE_PHASE_RE =
  /\b(?:phases?\s+\d+[A-Za-z]?(?:\s*[-–—]\s*\d+[A-Za-z]?)?|\d+\s+phases)\b/iu
const STAGE_WAVE_RE =
  /\b(?:waves?\s+\d+[A-Za-z]?(?:\s*[-–—]\s*\d+[A-Za-z]?)?|(?:two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\d+)-wave|cleanup\s+wave)\b/iu
const STAGE_TIER_RE =
  /\b(?:tiers?\s+\d+[A-Za-z]?(?:\s*[-–—]\s*\d+[A-Za-z]?)?\s+(?:rollout|implementation|plan|roadmap|migration|milestone|stage|delivery|work))\b/iu
const ROLLOUT_VERSION_RE =
  /\bv\d+(?:\.\d+)?\s+(?:rewrite|implementation|migration|rollout|plan|roadmap|prototype|milestone|cutover)\b/iu
const SHIPPED_RE = /\bshipped\b/iu
const TIMELESS_PREFILTER_RE =
  /(?:\b20\d{2}-\d{2}|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+202[4-9]\b|\bphases?\s+\d|\b\d+\s+phases\b|\bwaves?\s+\d|-wave\b|\bcleanup\s+wave\b|\btiers?\s+\d|\bv\d+(?:\.\d+)?\s+(?:rewrite|implementation|migration|rollout|plan|roadmap|prototype|milestone|cutover)\b|\bshipped\b)/iu

interface FenceState {
  char: string
  len: number
}

function stepFenceState(line: string, state: FenceState): boolean {
  const fenceMatch = FENCE_OPEN_RE.exec(line)
  if (!fenceMatch?.[1]) {
    return false
  }
  const marker = fenceMatch[1]
  const char = marker[0]!
  if (!state.char) {
    state.char = char
    state.len = marker.length
    return true
  }
  if (
    char === state.char &&
    marker.length >= state.len &&
    line.trim().length === marker.length
  ) {
    state.char = ''
    state.len = 0
    return true
  }
  return false
}

function stripNonProseSegments(line: string): string {
  return line
    .replace(/<!--[\s\S]*?-->/gu, ' ')
    .replace(/`[^`]*`/gu, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/https?:\/\/\S+/gu, ' ')
    .replace(/"[^"]*"/gu, ' ')
}

function isProtocolDateContext(plain: string, matchText: string): boolean {
  if (!PROTOCOL_DATE_RE.test(matchText)) {
    return false
  }
  return /\b(?:protocol|revision|specification|mcp|stateless|version)\b/iu.test(
    plain,
  )
}

const PROSE_RULES: ReadonlyArray<{
  rule: Exclude<TimelessDocRule, 'dated-doc-entry'>
  pattern: RegExp
  message: (match: string) => string
}> = [
  {
    rule: 'stage-phase-label',
    pattern: STAGE_PHASE_RE,
    message: m =>
      `Remove implementation-stage phase label "${m}"; describe behavior directly.`,
  },
  {
    rule: 'stage-wave-label',
    pattern: STAGE_WAVE_RE,
    message: m =>
      `Remove implementation-stage wave label "${m}"; describe behavior directly.`,
  },
  {
    rule: 'stage-tier-label',
    pattern: STAGE_TIER_RE,
    message: m =>
      `Remove implementation-stage tier label "${m}"; describe behavior directly.`,
  },
  {
    rule: 'rollout-version-label',
    pattern: ROLLOUT_VERSION_RE,
    message: m =>
      `Remove rollout version label "${m}"; describe current architecture directly.`,
  },
  {
    rule: 'shipped-label',
    pattern: SHIPPED_RE,
    message: () =>
      'Avoid "shipped" phrasing in docs; use timeless wording such as "published", "bundled", or "production".',
  },
]

export function isTimelessDocPath(relPath: string): boolean {
  const normalized = relPath.replace(/\\/gu, '/').replace(/^\.\//u, '')
  if (!normalized.endsWith('.md')) {
    return false
  }
  const base = normalized.slice(normalized.lastIndexOf('/') + 1)
  if (base === 'CHANGELOG.md') {
    return false
  }
  if (
    normalized.startsWith('docs/audit/') ||
    normalized.includes('/docs/audit/')
  ) {
    return false
  }
  return (
    normalized === 'README.md' ||
    normalized.startsWith('docs/') ||
    normalized.startsWith('agents/') ||
    normalized.startsWith('template/base/universal/docs/') ||
    (normalized.startsWith('template/base/conditional/') &&
      normalized.includes('/docs/'))
  )
}

export function checkTimelessDocsText(
  relPath: string,
  text: string,
): TimelessDocViolation[] {
  if (!TIMELESS_PREFILTER_RE.test(text)) {
    return []
  }
  const violations: TimelessDocViolation[] = []
  const lines = text.split('\n')
  const fence: FenceState = { char: '', len: 0 }

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!
    if (
      stepFenceState(line, fence) ||
      fence.char ||
      ALLOW_DIRECTIVE_RE.test(line)
    ) {
      continue
    }

    const lineNum = index + 1
    if (DATE_HEADER_RE.test(line)) {
      violations.push({
        file: relPath,
        line: lineNum,
        rule: 'dated-doc-entry',
        match: line.trim(),
        message: `Remove dated header "${line.trim()}"; keep documentation timeless.`,
      })
      continue
    }

    const plain = stripNonProseSegments(line)
    const isoMatch = ISO_DATE_RE.exec(plain)
    if (isoMatch && !isProtocolDateContext(plain, isoMatch[0])) {
      violations.push({
        file: relPath,
        line: lineNum,
        rule: 'dated-doc-entry',
        match: isoMatch[0],
        message: `Remove date "${isoMatch[0]}" from doc prose; keep documentation timeless.`,
      })
    } else {
      const monthMatch = MONTH_YEAR_RE.exec(plain)
      if (monthMatch) {
        violations.push({
          file: relPath,
          line: lineNum,
          rule: 'dated-doc-entry',
          match: monthMatch[0],
          message: `Remove date "${monthMatch[0]}" from doc prose; keep documentation timeless.`,
        })
      }
    }

    for (const check of PROSE_RULES) {
      const hit = check.pattern.exec(plain)
      if (hit) {
        violations.push({
          file: relPath,
          line: lineNum,
          rule: check.rule,
          match: hit[0],
          message: check.message(hit[0]),
        })
      }
    }
  }

  return violations
}

const MECHANICAL_LINE_FIXES: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /\s*\((?:(?:verified|probed|captured|read|as of)\s+)?(?:202[4-9]-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12][0-9]|3[01]))?|(?:(?:0?[1-9]|[12][0-9]|3[01])\s+)?(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+202[4-9])\)/giu,
    '',
  ],
  [/;\s*(?:verified|probed|captured)\s+202[4-9]-\d{2}-\d{2}/giu, ''],
  [/\s+Read\s+202[4-9]-\d{2}-\d{2}\./gu, ''],
  [/\bVerified on 202[4-9]-\d{2}-\d{2}:\s*/gu, ''],
  [/\bAs of 202[4-9]-\d{2}(?:-\d{2})?,\s*/gu, ''],
  [/,\s*202[4-9]-\d{2}-\d{2}(?=\))/gu, ''],
  [/\((\d+)\s+phases\)/giu, '($1 steps)'],
  [/\bshipped\s+API\b/gu, 'published API'],
  [/\bshipped\s+entrypoints\b/gu, 'published entrypoints'],
  [/\bshipped\s+declarations\b/gu, 'published declarations'],
  [/\bshipped\s+release\b/gu, 'published release'],
  [/\bshipped\s+source\b/gu, 'published source'],
  [/\bshipped-code\b/gu, 'production-code'],
  [/\bwork\s+shipped\b/gu, 'work done'],
  [/\bnot\s+shipped\b/gu, 'not packaged'],
]

function applyMechanicalLineFixes(line: string): {
  line: string
  applied: number
} {
  let current = line
  let applied = 0
  for (const [pattern, replacement] of MECHANICAL_LINE_FIXES) {
    const next = current.replace(pattern, replacement)
    if (next !== current) {
      applied += 1
      current = next
    }
  }
  return { line: current, applied }
}

export function cleanTimelessDocsText(text: string): TimelessDocFixResult {
  const lines = text.split('\n')
  const out: string[] = []
  const fence: FenceState = { char: '', len: 0 }
  let fixesApplied = 0

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!
    if (
      stepFenceState(line, fence) ||
      fence.char ||
      ALLOW_DIRECTIVE_RE.test(line)
    ) {
      out.push(line)
      continue
    }

    if (DATE_HEADER_RE.test(line)) {
      fixesApplied += 1
      if (
        out.length > 0 &&
        out[out.length - 1] === '' &&
        index + 1 < lines.length &&
        lines[index + 1] === ''
      ) {
        index += 1
      }
      continue
    }

    const protectedChunks: string[] = []
    const masked = line.replace(
      /<!--[\s\S]*?-->|`[^`]*`|https?:\/\/\S+|"[^"]*"/gu,
      token => {
        const idx = protectedChunks.push(token) - 1
        return `\u0000${idx}\u0000`
      },
    )
    const { line: fixedMasked, applied } = applyMechanicalLineFixes(masked)
    if (applied > 0) {
      fixesApplied += applied
      const restored = fixedMasked.replace(
        /\u0000(\d+)\u0000/gu,
        (_m, idx: string) => protectedChunks[Number(idx)] ?? '',
      )
      out.push(restored)
    } else {
      out.push(line)
    }
  }

  const updated = out.join('\n')
  return {
    changed: updated !== text,
    text: updated,
    fixesApplied,
  }
}
