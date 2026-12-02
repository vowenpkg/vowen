import { PAPER_OVER_RE } from './jargon-patterns.mts'

export const HONESTY_FRAMING_RE = new RegExp(
  String.raw`\b(?:honest|honestly|honesty|frankly)\b|${PAPER_OVER_RE.source}`,
  'i',
)

// Shared label + rationale so consumers render one consistent message.
export const HONESTY_LABEL =
  'BANNED honesty framing — hard rule, this match is a VERDICT not a heuristic'

// The rationale, with NO variant list: the reporting surfaces print the exact
// matched token beside it, and reciting the whole banned vocabulary in every
// verdict re-injected those words into the reader's context for nothing.
export const HONESTY_WHY =
  'Claiming honesty implies the rest is not. State the fact, the limitation, or the recommendation plainly and delete the framing.'

// The exact token the matcher hit in `text`, or undefined when clean. Reports
// name ONLY this token, narrowing the verdict to what actually fired.
export function honestyFramingMatch(text: string): string | undefined {
  return HONESTY_FRAMING_RE.exec(text)?.[0]
}

// True when `text` carries any honesty-filler framing. HONESTY_FRAMING_RE has
// no /g flag, so `.test` is stateless across calls.
export function matchesHonestyFraming(text: string): boolean {
  return HONESTY_FRAMING_RE.test(text)
}
