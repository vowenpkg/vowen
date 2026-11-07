/**
 * @file One place that names a keel-lib helper in a lint message. A family of
 *   rules says the same thing: you hand-rolled something keel-lib already
 *   exports, here is the import. Each wrote its own sentence, and they drifted.
 *   `prefer-keel-lib-error-message` taught the BARE
 *   `@fleet/lib/errors/message` while its siblings taught the
 *   `-stable` alias, which is the opposite of what `prefer-stable-self-import`
 *   enforces two directories away. `prefer-keel-lib-normalize-path` described
 *   the subpath in prose instead of naming a specifier a reader can paste. The
 *   detectors stay in their own rules, because an `fs`-call walk and a
 *   record-guard walk share nothing. Only the naming is shared, which is the
 *   part that was duplicated and the part that drifted.
 */

/**
 * The tooling-tree specifier for a keel-lib subpath.
 *
 * `-stable` resolves to the last published version rather than the local `src/`
 * a workspace link would supply, which is what every script and hook must
 * reach for. `prefer-stable-self-import` enforces the same choice on imports;
 * this keeps the messages that TEACH it from saying something different.
 */
export function stableLibSpecifier(subpath: string): string {
  return `@fleet/lib-stable/${subpath}`
}

/**
 * Build the sentence the whole family reports.
 *
 * `saw` names what the author wrote, `helpers` names the replacement, and the
 * specifier is derived so no rule can spell it a second way. Placeholders the
 * caller wants interpolated by the linter (`{{method}}`) pass through, since
 * this returns the message TEMPLATE, not a formatted string.
 */
/**
 * The `(s)` hedge, and its `(es)`/`(ies)` spellings, inside a message.
 *
 * Named here rather than in a detector because two surfaces need the same
 * definition: the lint rule that reports a new one and the backlog check that
 * counts the existing ones. A count-adjacent hedge is the actionable case —
 * `${n} file(s)` has a count to pass — while a hedge in prose with no count
 * nearby is a wording choice, not a pluralize site.
 */
export const COUNT_HEDGE_PATTERN = String.raw`[A-Za-z]\((?:s|es|ies)\)`

/**
 * The message steering a `(s)` hedge to the lib's count-aware formatter.
 *
 * Report-only by design: the rewrite needs the COUNT expression, which sits
 * next to the hedge rather than inside it, so no mechanical fix can pick it
 * without reading the surrounding template.
 */
export function preferPluralizeMessage(saw: string): string {
  return preferLibHelperMessage({
    helpers: 'pluralize',
    saw: `${saw} hedges plurality`,
    subpath: 'words/pluralize',
  })
}

export function preferLibHelperMessage(config: {
  helpers: string
  saw: string
  subpath: string
}): string {
  const { helpers, saw, subpath } = {
    __proto__: null,
    ...config,
  } as typeof config
  return `${saw} — use ${helpers} from ${stableLibSpecifier(subpath)}.`
}
