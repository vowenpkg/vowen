import {
  readHumanUserText,
  stripAllCodeSpans,
  stripInjectedContext,
  stripQuotedSpans,
} from './transcript.mts'

// Explicit scope limits: scoped work, named edits, or a prohibition on broad checks.
const NARROW_SCOPE =
  /\b(?:keep (?:it|the task|the work|this) scoped|(?:we (?:are|were) |we're )?just (?:adding|changing|fixing|updating)\b[^.!?\n]*|only (?:change|edit|fix|touch|update)\b[^.!?\n]*|(?:do not|don't|never) run (?:the )?(?:entire|full|repo-wide|repository-wide|whole) (?:test )?(?:checks|suite|tests))\b/gi
// Broad checks and repairs are distinct grants, filtered by directive context below.
const BROAD_SCOPE =
  /\b(?:execute|rerun|run) (?:the )?(?:entire|full|repo-wide|repository-wide|whole) (?:test )?(?:checks|suite|tests)\b|\b(?:fix|repair) (?:all|any) (?:existing |unrelated )?(?:test )?failures\b|\b(?:fix|repair) (?:them|these|those) now\b/gi
// A negation immediately before a scope phrase cancels that phrase.
const NEGATED_PREFIX =
  /\b(?:avoid|can't|cannot|do not|don't|never|not|should not|shouldn't)\s+(?:just\s+)?$/i

export function taskScopeTextIsLimited(
  text: string,
  repairsOnly = false,
): boolean {
  const prose = stripQuotedSpans(
    stripAllCodeSpans(stripInjectedContext(text)),
  ).replace(/^\s*>.*$/gm, '')
  let latestNarrow = -1
  let latestBroad = -1
  for (const match of prose.matchAll(NARROW_SCOPE)) {
    const prefix = prose.slice(Math.max(0, match.index - 40), match.index)
    if (!NEGATED_PREFIX.test(prefix)) {
      latestNarrow = match.index
    }
  }
  for (const match of prose.matchAll(BROAD_SCOPE)) {
    const prefix = prose.slice(Math.max(0, match.index - 40), match.index)
    const clauseStart =
      Math.max(
        prose.lastIndexOf('\n', match.index - 1),
        prose.lastIndexOf('.', match.index - 1),
        prose.lastIndexOf(';', match.index - 1),
        prose.lastIndexOf('!', match.index - 1),
      ) + 1
    const directivePrefix = prose.slice(clauseStart, match.index).trim()
    const clauseEnd = prose.slice(match.index).search(/[.!?\n]/)
    const question = clauseEnd >= 0 && prose[match.index + clauseEnd] === '?'
    // Polite direct requests authorize work; retrospective questions do not.
    const request = /^(?:can|could|will|would) you(?: please)?$/i.test(
      directivePrefix,
    )
    if (
      ((!question &&
        // Only directive modifiers may precede an imperative authorization.
        /^(?:(?:go ahead and|now|please)\s*|<[-=]+>?\s*)*$/i.test(
          directivePrefix,
        )) ||
        request) &&
      !NEGATED_PREFIX.test(prefix) &&
      (!repairsOnly || /^(?:fix|repair)\b/i.test(match[0]))
    ) {
      latestBroad = match.index
    }
  }
  return latestNarrow > latestBroad
}

export function taskScopeIsLimited(
  transcriptPath: string | undefined,
): boolean {
  return taskScopeTextIsLimited(readHumanUserText(transcriptPath))
}

export function taskRepairsAreLimited(
  transcriptPath: string | undefined,
): boolean {
  return taskScopeTextIsLimited(readHumanUserText(transcriptPath), true)
}
