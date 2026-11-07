/*
 * @file "AI bombs" — content engineered to lock up, hang, or exhaust an agent
 *   that READS it (a denial-of-service on the reader, distinct from a directive
 *   that hijacks it). Thresholds sit well above anything authored by hand.
 *
 *   Two detectors are position-scoped rather than whole-line, because a token can
 *   carry the shape without meaning it (`scan-context.mts` holds the reasoning):
 *     - ReDoS runs against pattern positions only, so `(6+)` in markdown prose
 *       is not read as a quantified group.
 *     - The megaline pair is skipped for a generated / encoded artifact, whose
 *       unbroken lines came out of a generator rather than an author.
 *
 *   In a markdown file the ReDoS detector reads NORMALIZED lines, because
 *   markdown's emphasis delimiters are themselves regex metacharacters and
 *   formatting can synthesize a pattern nobody wrote (`markdown-scan.mts` holds
 *   the reasoning). A code file gets the same normalization over the regions
 *   that are prose rather than pattern source — a comment body and a plain
 *   string literal (`code-scan.mts` holds that reasoning).
 *
 *   The Zalgo, repeated-character, and entity-expansion detectors stay
 *   unconditional: no file kind has a legitimate reason to carry one.
 */

import { normalizeCodeForPatternScan } from './code-scan.mts'
import { clipSource, lineOfFirstWord } from './findings.mts'
import type { Finding } from './findings.mts'
import { normalizeMarkdownForPatternScan } from './markdown-scan.mts'
import { findRegexPatternCandidates } from './scan-context.mts'

export interface BombScanOptions {
  // True → the file is code, widening the pattern positions the ReDoS detector
  // reads, because a quoted string there may be a regex source, and narrowing
  // the text it reads them from: a comment body and a plain string literal are
  // prose, so their emphasis delimiters are stripped first.
  codeFile?: boolean | undefined
  // True → the file is a generated / vendored / encoded artifact, so its long
  // unbroken lines are not a hand-authored context bomb.
  encodedArtifact?: boolean | undefined
  // True → the file is markdown, so the ReDoS detector reads each line with its
  // emphasis delimiters stripped, and a fenced or inline code span is read as
  // code.
  markdownFile?: boolean | undefined
}

// A base character carrying a long run of combining marks (Zalgo): token-heavy,
// renders as an unreadable blob, crashes some layout engines. The ranges are the
// combining diacritical blocks only — the marks of Arabic, Devanagari, Hebrew,
// Thai, and the other non-Latin scripts sit outside them, and no script stacks 8
// of these on one base.
// The combining-mark ranges ARE the detector's subject; this class deliberately
// matches stacked combining diacritics, which is exactly what the rule flags as
// "misleading".
// oxlint-disable-next-line eslint/no-misleading-character-class -- the subject
const ZALGO_RE = /[̀-ͯ҃-҉᪰-᫿᷀-᷿⃐-⃿︠-︯]{8,}/

// Nested-quantifier patterns that backtrack catastrophically: `(a+)+`, `(.*)*`,
// `(\d+)+$` and friends. Authored into a pattern position these are a ReDoS
// waiting to hang whatever runs them.
const REDOS_RE =
  /\([^)]*[+*]\)[+*]|\((?:[^()]*\|[^()]*)\)[+*](?:[+*]|\{\d+,?\}?)/

// XML / DTD entity-expansion ("billion laughs") and YAML alias-bomb shapes: an
// entity / anchor that references another repeatedly.
const ENTITY_BOMB_RE =
  /<!ENTITY\s+\w+\s+(?:"[^"]*(?:&\w+;){2,}|'[^']*(?:&\w+;){2,})|(?:\*\w+\s+){10,}/

const MAX_LINE_LEN = 50_000
const MAX_LINE_NO_BREAK = 20_000
const MAX_CHAR_RUN = 5000

/**
 * A base character carrying a long run of stacked combining marks.
 */
function zalgoBombFinding(raw: string, lineNo: number): Finding | undefined {
  if (!ZALGO_RE.test(raw)) {
    return undefined
  }
  return {
    line: lineNo,
    label: 'combining-mark (Zalgo) bomb — long run of stacked diacritics',
    source: clipSource(raw.trim()),
  }
}

/**
 * A megaline: unbroken past MAX_LINE_NO_BREAK, or merely enormous past
 * MAX_LINE_LEN. The caller skips this detector for a generated / encoded
 * artifact, whose long lines came out of a generator.
 */
function megalineBombFinding(raw: string, lineNo: number): Finding | undefined {
  if (raw.length >= MAX_LINE_NO_BREAK && !/\s/.test(raw)) {
    return {
      line: lineNo,
      label: `pathological line — ${raw.length} chars with no whitespace (context/diff bomb)`,
      source: clipSource(raw.trim()),
    }
  }
  if (raw.length >= MAX_LINE_LEN) {
    return {
      line: lineNo,
      label: `very long line — ${raw.length} chars (context bloat)`,
      source: clipSource(raw.trim()),
    }
  }
  return undefined
}

/**
 * One character repeated MAX_CHAR_RUN+ times in a row (token/context bomb).
 */
function repeatedRunBombFinding(
  raw: string,
  lineNo: number,
): Finding | undefined {
  const runMatch = /(.)\1{4999,}/.exec(raw)
  if (!runMatch || runMatch[0].length < MAX_CHAR_RUN) {
    return undefined
  }
  return {
    line: lineNo,
    /* c8 ignore next - capture group 1 is always a non-empty string when runMatch is truthy; ?? '' is a defensive fallback */
    label: `repeated-character run — ${runMatch[0].length}× '${describeChar(runMatch[1] ?? '')}' (token bomb)`,
    source: clipSource(raw.trim()),
  }
}

/**
 * A catastrophic-backtracking pattern in one of `patternText`'s pattern
 * positions. `raw` supplies the reported source line, which keeps its own
 * bytes even when the scanned text was normalized.
 */
function redosBombFinding(
  patternText: string,
  raw: string,
  lineNo: number,
  patternOptions: { codeFile?: boolean | undefined },
): Finding | undefined {
  for (const candidate of findRegexPatternCandidates(
    patternText,
    patternOptions,
  )) {
    if (REDOS_RE.test(candidate)) {
      return {
        line: lineNo,
        label: 'catastrophic-backtracking regex (ReDoS) literal',
        source: clipSource(raw.trim()),
      }
    }
  }
  return undefined
}

/**
 * An XML/DTD entity-expansion or YAML alias-bomb shape anywhere in the text.
 */
function entityBombFinding(text: string): Finding | undefined {
  if (!ENTITY_BOMB_RE.test(text)) {
    return undefined
  }
  return {
    /* c8 ignore next - lineOfFirstWord returns ≥ 1 (it falls back to 1 when idx < 0); || 1 is unreachable */
    line: lineOfFirstWord(text, '<!ENTITY') || 1,
    label: 'entity/alias expansion bomb (billion-laughs shape)',
    source: 'nested entity or YAML-alias expansion',
  }
}

/**
 * The text the ReDoS detector reads for one line, and the pattern positions it
 * reads that text with.
 */
interface LinePatternScan {
  readonly options: { codeFile?: boolean | undefined }
  readonly text: string
}

/**
 * The per-line pattern-scan input for the whole file. Markdown and code both
 * contribute a NORMALIZED line, so a bolded `**(6+)**` note carries no
 * synthetic quantifier. A markdown code span or fence keeps its bytes and
 * widens the positions; a code file's regex literals, regex-shaped literals,
 * and constructor arguments keep theirs. A real pattern written in any of them
 * is still read as one.
 */
function patternScanLines(
  rawLines: string[],
  scanOptions: BombScanOptions,
): LinePatternScan[] {
  const patternOptions = { codeFile: scanOptions.codeFile }
  const codePatternOptions = { codeFile: true }
  const markdownFile = scanOptions.markdownFile === true
  const markdownLines = markdownFile
    ? normalizeMarkdownForPatternScan(rawLines)
    : undefined
  const codeLines =
    !markdownFile && scanOptions.codeFile === true
      ? normalizeCodeForPatternScan(rawLines)
      : undefined
  const out: LinePatternScan[] = []
  for (let i = 0, { length } = rawLines; i < length; i += 1) {
    const markdownLine = markdownLines?.[i]
    out.push({
      options:
        markdownLine?.code === true ? codePatternOptions : patternOptions,
      /* c8 ignore next - String.prototype.split always yields string elements; rawLines[i] is never undefined */
      text: markdownLine?.text ?? codeLines?.[i] ?? rawLines[i] ?? '',
    })
  }
  return out
}

export function findBombFindings(
  text: string,
  rawLines: string[],
  options?: BombScanOptions | undefined,
): Finding[] {
  const opts = { __proto__: null, ...options } as BombScanOptions
  const scanLines = patternScanLines(rawLines, opts)
  const out: Finding[] = []
  for (let i = 0, { length } = rawLines; i < length; i += 1) {
    /* c8 ignore next - String.prototype.split always yields string elements; rawLines[i] is never undefined */
    const raw = rawLines[i] ?? ''
    const lineNo = i + 1
    const scan = scanLines[i]!
    const lineFindings = [
      zalgoBombFinding(raw, lineNo),
      opts.encodedArtifact === true
        ? undefined
        : megalineBombFinding(raw, lineNo),
      repeatedRunBombFinding(raw, lineNo),
      redosBombFinding(scan.text, raw, lineNo, scan.options),
    ]
    for (
      let k = 0, { length: findingCount } = lineFindings;
      k < findingCount;
      k += 1
    ) {
      const finding = lineFindings[k]
      if (finding) {
        out.push(finding)
      }
    }
  }
  const entityFinding = entityBombFinding(text)
  if (entityFinding) {
    out.push(entityFinding)
  }
  return out
}

export function describeChar(ch: string): string {
  /* c8 ignore next - codePointAt(0) only returns undefined for an empty string; ch is always a non-empty captured group */
  const cp = ch.codePointAt(0) ?? 0
  if (cp < 32 || (cp >= 127 && cp < 160)) {
    return `\\u${cp.toString(16).padStart(4, '0')}`
  }
  return ch
}
