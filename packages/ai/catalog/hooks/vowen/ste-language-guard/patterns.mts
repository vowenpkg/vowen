// ASD-STE100 Simplified Technical English (STE) detection patterns.
//
// STE is the controlled-language standard for aerospace technical
// documentation (ASD-STE100, Issue 9). This module encodes the
// machine-checkable subset of its rules. The rest — approved-word
// substitutions, one-topic-per-sentence — are judgment calls the prose
// skill applies; they cannot be regex-enforced.
//
// Categorical patterns (NON_STE_WORDS) are never STE-compliant — they block at
// turn-end. Heuristic patterns (PASSIVE_VOICE, LONG_SENTENCE, PROGRESSIVE_FORM)
// can over-fire on legitimate sentences; they report as a nudge. A single false
// positive must cost a glance, not a retry. The hook links to Google tone
// guidance first and the STE notes as a secondary reference.

export interface StePattern {
  /**
   * Short label shown in the nudge output.
   */
  readonly label: string
  /**
   * Regex that matches the violation.
   */
  readonly regex: RegExp
  /**
   * One-line explanation of why the match is non-STE.
   */
  readonly why: string
}

/**
 * Passive-voice auxiliaries followed by a past participle. STE Rule 3.1
 * requires active voice. The auxiliaries `is`, `are`, `was`, `were`, `be`,
 * `been`, `being` followed within a few words by a word ending in -ed or
 * an irregular past participle signal passive construction.
 *
 * The regex is intentionally broad — it flags candidates, not verdicts.
 * "The file was saved" is passive; "the server is configured" is too. But
 * "the build was green" (adjective) and "it is deprecated" (state) are
 * false positives the writer must judge.
 */
export const PASSIVE_VOICE: StePattern = {
  label: 'passive voice',
  regex:
    /\b(?:is|are|was|were|be|been|being)\s+(?:\w+\s+){0,2}(?:\b(?:built|done|found|given|held|kept|known|made|read|run|seen|sent|set|shown|taken|told|written)|\w+(?:ed|en|ied)\b)\b/gi,
  why: 'STE Rule 3.1: use active voice.',
}

/**
 * Sentence-length check. STE Rule 1.1 caps procedural sentences at 20
 * words and descriptive sentences at 25. This regex finds sentences
 * exceeding 30 words — a soft threshold above the strict STE limit to
 * reduce false positives on code-like prose. The writer judges whether
 * to split.
 *
 * A sentence is a run of word characters, punctuation, and spaces between
 * sentence boundaries (`.!?` followed by whitespace or end-of-string, or
 * a newline).
 */
export const LONG_SENTENCE: StePattern = {
  label: 'long sentence',
  // One word is `\w+`, one gap is `[^\w.!?]+`. The two classes are DISJOINT,
  // so each repetition has exactly one way to match and the engine never
  // backtracks across them. The previous `(?:\w+[\s,;:]*){30,}?` let the word
  // and the separator match overlapping spans, which explored exponentially
  // whenever no terminator followed: 3.6 SECONDS on a 2KB turn, the single
  // largest cost in the Stop fan-out. The gap class excludes `.!?` too, so a
  // match cannot run past a sentence end.
  regex: /(?:^|[.!?]\s+)(?:\w+[^\w.!?]+){29,}\w+[.!?](?=\s|$)/gm,
  why: 'STE Rule 1.1: keep sentences short — 20 words for procedures, 25 for descriptions. Split this sentence or cut filler.',
}

/**
 * Non-STE words — common AI-prose fillers that violate the STE approved-word
 * principle. STE mandates a controlled vocabulary; these words have no place
 * in simplified technical English. Each entry below is a word the prose skill
 * replaces with an STE-approved alternative.
 */
export const NON_STE_WORDS: StePattern = {
  label: 'non-STE word',
  regex:
    /\b(?:actually|basically|essentially|fundamentally|honestly|hopefully|interestingly|literally|naturally|obviously|perhaps|possibly|probably|really|simply|surely|unfortunately)\b/gi,
  why: 'STE approved-word principle: replace with a concrete, measurable statement. "The test passes" instead of "the test obviously passes".',
}

/**
 * Progressive (-ing) forms used as main verbs. STE Rule 3.2 prefers simple
 * present over present progressive. "I am writing code" → "I write code."
 * Gerunds acting as nouns ("coding is fun") are exempt — this pattern flags
 * only `am/are/is/was/were/been + -ing`.
 */
export const PROGRESSIVE_FORM: StePattern = {
  label: 'progressive form',
  regex: /\b(?:am|are|been|is|was|were)\s+\w+ing\b/gi,
  why: 'STE Rule 3.2: prefer simple present tense ("I write" not "I am writing").',
}

/**
 * All STE patterns, in scan order.
 */
export const STE_PATTERNS: readonly StePattern[] = [
  PASSIVE_VOICE,
  LONG_SENTENCE,
  NON_STE_WORDS,
  PROGRESSIVE_FORM,
]
