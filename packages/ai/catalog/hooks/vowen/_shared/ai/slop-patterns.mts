// Canonical AI-slop pattern table — the single source every prose guard imports
// so the same tells fire consistently on doc writes (anti-prose-guard), GitHub
// pr/issue bodies (convo-prose-nudge), and chat replies (reply-prose-nudge).
// Companion to _shared/honesty-framing.mts, the honest matcher; this re-exports
// it so a consumer gets one import point for the full slop set.
//
// Scope discipline: only NEAR-ZERO-FALSE-POSITIVE tells live here, because these
// gate real writes. Purple-prose words that never earn a place in vowen prose,
// and fixed slop phrasings. Tech-ambiguous words (robust, leverage, harness,
// utilize, streamline, foster, empower, realm, beacon) stay ADVISORY in the
// prose skill's references/phrases.md and are never blocked here. The full
// human-readable doctrine, with fixes, is that file; this is its enforceable
// subset.

export interface SlopPattern {
  readonly label: string
  readonly regex: RegExp
  readonly why: string
}

/**
 * Editorializing that one thing is worth more than another, or that an effort
 * repaid itself. It grades the work instead of reporting it, and the comparison
 * is the writer's opinion dressed as a finding.
 *
 * Exported by name because two surfaces need the SAME regex: this table, which
 * the conversational and reply nudges read, and `CATEGORICAL_PROSE_BANS`, which
 * blocks at turn-end. A nudge alone was not enough - it advises, so "earned its
 * keep" went out in a reply twice after the pattern already existed.
 */
export const VALUE_INFLATION_PATTERN: SlopPattern = {
  label: 'value inflation',
  regex:
    /\b(?:earned its keep|earns its keep|if nothing else|more valuable than|paid for itself|pays for itself|the real (?:prize|value|win)|worth more than)\b/i,
  why: 'Value inflation grades the work instead of reporting it. Drop the comparison and state the finding plainly.',
}

export const AI_SLOP_PATTERNS: readonly SlopPattern[] = [
  {
    label: 'ornamental word',
    // Two alternatives: a word-boundary-anchored set of single slop words
    // (delve / ever-evolving / supercharge / tapestry), or the fixed two-word
    // phrase "paradigm shift". Case-insensitive.
    regex:
      /\b(?:delve|ever-evolving|supercharge|tapestry)\b|\bparadigm shift\b/i,
    why: 'AI-slop word with no place in vowen prose. Use the plain word the sentence needs.',
  },
  {
    label: 'importance puffery',
    // One word-boundary-anchored alternation of fixed puffery phrases;
    // "solidifies its" accepts either "place" or "position". Case-insensitive.
    regex:
      /\b(?:marks a pivotal moment|plays a vital role|solidifies its (?:place|position)|stands as a testament|underscores its significance)\b/i,
    why: 'Importance puffery. State the fact and let the reader judge whether it matters.',
  },
  {
    label: 'weasel attribution',
    // One word-boundary-anchored alternation of fixed sourceless-attribution
    // phrases. Case-insensitive.
    regex:
      /\b(?:experts agree|industry reports suggest|studies show|widely regarded as)\b/i,
    why: 'Weasel attribution. Name the source or cut the claim; never invent one.',
  },
  {
    label: 'colon reveal',
    // "the best part" or "here's the kicker/best part", each immediately
    // followed by a colon, the reveal. Case-insensitive.
    regex: /\b(?:here's the (?:best part|kicker)|the best part):/i,
    why: 'Colon-reveal drama. Write a plain sentence; reserve colons for lists, labels, quotes.',
  },
  {
    label: 'faux-insight setup',
    // Two alternatives: "what most people/nobody get(s) wrong / tell(s) you"
    // optional plural s, or the fixed phrase "the part everyone misses".
    regex:
      /\bwhat (?:most people|nobody) (?:gets? wrong|tells? you)\b|\bthe part everyone misses\b/i,
    why: 'Faux-insight flattery. Cut the setup and let the claim stand on its own.',
  },
  {
    label: 'summary-recap ending',
    // A recap opener (In conclusion / In summary / At the end of the day) at
    // the start of the content or of any line, leading whitespace allowed.
    regex: /(?:^|\n)\s*(?:At the end of the day|In conclusion|In summary)\b/i,
    why: 'Summary-recap ending. The reader was just there; end on the last concrete point or next action.',
  },
  VALUE_INFLATION_PATTERN,
]

/**
 * Scan `content` for AI-slop tells. Returns the matched patterns (empty when
 * clean). Every regex is stateless (no /g), so `.test` is safe across calls.
 */
/**
 * Marker that exempts a line, mirroring the jargon rule's own allow line so the
 * two prose surfaces are escaped the same way.
 */
export const SLOP_ALLOW_LINE = 'ai-slop: allow'

/**
 * One located hit: the pattern that matched, plus where.
 *
 * WHY POSITIONS EXIST HERE. {@link findAiSlop} answers "does this text contain
 * slop", which is all a hook needs — it judges a whole reply. A LINT rule has
 * to point at a line and column, and because the shared model could not
 * supply one, the only prose lint rule in the vowen grew a private pattern
 * table instead. Two tables for one doctrine is how the two layers drift:
 * a phrase banned in a reply stayed legal in a committed comment.
 */
export interface SlopMatch {
  readonly pattern: SlopPattern
  readonly line: number
  readonly column: number
  readonly text: string
}

/**
 * True when `offset` sits inside a backtick code span on the line.
 *
 * A word inside backticks is being NAMED as data, not used as prose — which is
 * exactly what this module's own comments do when they list banned phrases.
 * Shared so the hook and lint layers agree on what counts as prose.
 */
export function insideCodeSpan(line: string, offset: number): boolean {
  let ticks = 0
  for (let i = 0; i < offset; i += 1) {
    if (line.charCodeAt(i) === 96 /* '`' */) {
      ticks += 1
    }
  }
  return ticks % 2 === 1
}

/**
 * True when `offset` sits inside a quoted span on the line. Same rationale.
 */
export function insideQuotedSpan(line: string, offset: number): boolean {
  let inSingle = false
  let inDouble = false
  for (let i = 0; i < offset; i += 1) {
    const ch = line[i]
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble
    } else if (ch === "'" && !inDouble) {
      inSingle = !inSingle
    }
  }
  return inSingle || inDouble
}

/**
 * True when a line reads as a TECHNICAL statement rather than prose.
 *
 * The false positive this exists for, measured: an ICO encoder comment saying
 * `Width/height: 0 means 256 in ICO format; \u2264255 use the real value` was
 * reported as value inflation. "The real value" there names an actual numeric
 * field, not the writer's opinion of the work's worth. Same for a line
 * discussing a byte, an offset, a hex constant, or a version.
 *
 * Keyed on measurable signals rather than a keyword list: a digit, a
 * comparison operator, or a hex literal on the line. Value inflation is a
 * claim ABOUT work and reads as plain sentences; it does not carry operands.
 * Narrow by construction — it only suppresses the value-inflation family,
 * because ornamental words like `tapestry` are never numeric.
 */
export function looksTechnical(line: string): boolean {
  // A digit, a <=/>=/\u2264/\u2265 comparison, or an 0x literal.
  // oxlint-disable-next-line vowen/require-regex-comment -- described above
  return /\d|<=|>=|\u2264|\u2265|0x/i.test(line)
}

export function findAiSlopMatches(content: string): SlopMatch[] {
  const out: SlopMatch[] = []
  const lines = content.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    if (line.includes(SLOP_ALLOW_LINE)) {
      continue
    }
    for (
      let j = 0, patternCount = AI_SLOP_PATTERNS.length;
      j < patternCount;
      j += 1
    ) {
      const pattern = AI_SLOP_PATTERNS[j]!
      // The table's regexes are not global; rebuild per line to walk matches
      // without mutating shared lastIndex state across callers.
      const scanner = new RegExp(
        pattern.regex.source,
        `${pattern.regex.flags.replace('g', '')}g`,
      )
      let match = scanner.exec(line)
      while (match !== null) {
        const offset = match.index
        const technicalExempt =
          pattern.label === VALUE_INFLATION_PATTERN.label &&
          looksTechnical(line)
        if (
          !technicalExempt &&
          !insideCodeSpan(line, offset) &&
          !insideQuotedSpan(line, offset)
        ) {
          out.push({
            column: offset + 1,
            line: i + 1,
            pattern,
            text: match[0],
          })
        }
        match = scanner.exec(line)
      }
    }
  }
  return out
}

export function findAiSlop(content: string): SlopPattern[] {
  const hits: SlopPattern[] = []
  for (let i = 0, { length } = AI_SLOP_PATTERNS; i < length; i += 1) {
    const pattern = AI_SLOP_PATTERNS[i]!
    if (pattern.regex.test(content)) {
      hits.push(pattern)
    }
  }
  return hits
}

// One import point for the full slop set: the candor matcher lives in its own
// module, older, shared by more consumers, and is re-exported here.
//
// A RE-EXPORT IS NOT MEMBERSHIP. These names are not rows in
// `AI_SLOP_PATTERNS`, so a consumer that spreads the table (reply-prose-nudge
// does) gets the seven tells above and NONE of the candor ban. That read as
// coverage and was not: the ban's only enforcement is anti-prose-guard's
// `CATEGORICAL_PROSE_BANS`. Deliberate — the ban BLOCKS, and a nudge table
// cannot block — but it is invisible at the import site, which is why it is
// spelled out here. Adding a row to the table below extends every consumer;
// adding an export here extends nobody.
export {
  HONESTY_FRAMING_RE,
  HONESTY_LABEL,
  HONESTY_WHY,
  honestyFramingMatch,
  matchesHonestyFraming,
} from '../honesty-framing.mts'
