/**
 * @file The ONE inclusive-language term table.
 *   Two enforcers read it and they must agree. `vowen/inclusive-language`
 *   reads a file's CONTENT, and oxlint parses JS/TS only - so a term in a
 *   markdown name, a fixture directory, or a shell script's name is invisible
 *   to it. `filenames-are-inclusive` covers the NAMES, across every tracked
 *   file whatever its type.
 *   Keeping the list here means adding a term once. A copy in each enforcer
 *   drifts the moment one is edited, and the failure is silent: the content
 *   check keeps passing while a filename carrying the same term sails through.
 */

/**
 * `[legacyStem, replacementStem]` for terms whose replacement is unambiguous,
 * so an autofix can rewrite them case-preserving.
 */
export const SUBSTITUTIONS: ReadonlyArray<readonly [string, string]> =
  Object.freeze([
    ['whitelist', 'allowlist'],
    ['blacklist', 'denylist'],
    ['grandfathered', 'legacy'],
    ['sanity', 'quick'],
    ['dummy', 'placeholder'],
    ['victim', 'target'],
  ] as ReadonlyArray<readonly [string, string]>)

/**
 * Loaded terms with NO single right replacement, so they are flagged and never
 * autofixed.
 *
 * The first two can mean main, primary, controller, replica or worker depending
 * on the surrounding domain. The third is the same shape from the other
 * direction: it states a verdict rather than a behavior, and what it should say
 * depends on what the thing does. One sweep of vowen-lib replaced 26 of them
 * with four different words - a host became untrusted, a reassigned method
 * became tampered, a path sharing a prefix became a sibling, a traversal input
 * became untrusted again. A single autofix would have been wrong in most.
 */
export const REPORT_ONLY_TERMS: readonly string[] = Object.freeze([
  'evil',
  'master',
  'slave',
])

/**
 * The set form, for a membership test at a report site.
 */
export const REPORT_ONLY: ReadonlySet<string> = new Set(REPORT_ONLY_TERMS)

/**
 * Guidance shown for a report-only term, keyed by stem. Absent means the
 * generic "rename it for what it does".
 */
export const REPORT_ONLY_GUIDANCE: Readonly<Record<string, string>> =
  Object.freeze({
    __proto__: null,
    evil: 'name it for what it does - untrusted, tampered, or a sibling path',
    master: 'main / primary / controller, whichever the domain means',
    slave: 'replica / secondary / worker, whichever the domain means',
  } as unknown as Record<string, string>)

/**
 * A regex matching any legacy stem, word-boundary anchored and
 * case-insensitive.
 *
 * Stems are sorted before joining. Two reasons: the vowen's own
 * `sort-regex-alternations` rule flags an unsorted alternation, and a regex
 * engine takes the first matching alternative, so sorting keeps that precedence
 * visible in source rather than dependent on declaration order.
 *
 * Returns a FRESH regex each call - it carries the `g` flag, so a shared
 * instance would leak `lastIndex` between callers.
 */
export function buildInclusiveTermRegExp(): RegExp {
  const stems = [
    ...SUBSTITUTIONS.map(([legacy]) => legacy),
    ...REPORT_ONLY_TERMS,
  ].toSorted()
  return new RegExp(`\\b(${stems.join('|')})\\w*`, 'gi')
}
