/*
 * @file The one suppression syntax and the names it uses. The vowen used to
 *   carry two: `// oxlint-disable-next-line <marker>` for its own scanners and
 *   `// oxlint-disable-next-line vowen/<rule>` for the linter. Two syntaxes
 *   meant two placement rules, two parsers, and a marker vocabulary that never
 *   matched the rule names it stood for (`uncommented-regex` for
 *   `require-regex-comment`). Everything is the linter's form now.
 *
 *   Nothing is lost by moving the vowen-only scanners onto it. oxlint ignores a
 *   disable directive naming a rule it does not have, so a hook-only scanner
 *   can claim a `vowen/<rule>` name and suppress on it without oxlint
 *   objecting - verified against the pinned oxlint, and pinned by a test here.
 *
 *   `MARKER_RULE_NAMES` maps the markers a member still carries to the rule
 *   name that replaces each, so a repo carrying an old marker gets a readable
 *   name in the error instead of silence. `SCANNER_RULE_NAMES` lists the names
 *   a scanner owns outright, which is what tells a directive naming one of
 *   them apart from a typo.
 */

/**
 * A line-scoped suppression: the linter's own `-disable-next-line`, carrying a
 * comma-separated rule list and an optional ` -- <reason>`. Matched anywhere on
 * the line so the trailing form (`code() // oxlint-disable-line rule`) counts.
 *
 * The comment opener is OPTIONAL because callers feed this two different
 * shapes: a raw source line, which has one, and an AST comment's `value`, which
 * oxlint hands over with the opener already stripped. Requiring it would make
 * every rule that reads comment nodes silently stop honoring waivers.
 *
 * Multiline, so `$` closes at end of LINE. A file-level reader hands over the
 * whole source text, and an end-of-string anchor would see only the last line.
 */
export const SUPPRESSION_RE: RegExp =
  /(?:#|\/\*|\/\/)?\s*(?:eslint|oxlint)-disable(?:-line|-next-line)?\s+(?<rules>[^-\s][^\n]*?)(?:\s--\s|\s*\*\/|$)/m

/**
 * Names accepted by the suppression parser and their current rule names.
 */
export const MARKER_RULE_NAMES: Readonly<Record<string, string>> =
  Object.freeze({
    __proto__: null,
    'bag-param-optionality-naming': 'vowen/bag-param-optionality-naming',
    'bare-semver': 'vowen/prefer-lib-versions-over-semver',
    'bare-spawn-access': 'vowen/no-bare-spawn-childproc-access',
    'boolean-trap': 'vowen/no-boolean-trap-param',
    capture: 'vowen/prefer-non-capturing-group',
    console: 'vowen/no-console-prefer-logger',
    'cross-repo': 'vowen/no-cross-repo-path',
    'deprecated-marker': 'vowen/no-deprecation',
    // Historical name.
    // oxlint-disable-next-line vowen/no-eslint-biome-config-ref -- historical
    'eslint-biome-ref': 'vowen/no-eslint-biome-config-ref',
    'gitmodules-no-comment': 'vowen/gitmodules-entry-has-comment',
    'global-fetch': 'vowen/no-fetch-prefer-http-request',
    'inline-defer': 'vowen/no-inline-defer-async',
    'literal-ellipsis': 'vowen/prefer-ellipsis-char',
    // The original name for `console`, kept because members still carry it.
    logger: 'vowen/no-console-prefer-logger',
    'logger-decoration': 'vowen/no-logger-newline-literal',
    'long-comment-block': 'vowen/max-comment-block-lines',
    'malformed-bypass-marker': 'vowen/no-malformed-bypass-marker',
    'no-required-in-options-bag': 'vowen/no-required-in-options-bag',
    npx: 'vowen/no-npx-dlx',
    'object-property-order': 'vowen/sort-object-literal-properties',
    'optional-positional-trap': 'vowen/no-optional-positional-trap',
    'options-null-proto': 'vowen/options-null-proto',
    'options-param-mutation': 'vowen/no-options-param-mutation',
    'options-param-naming': 'vowen/options-param-naming',
    'personal-path': 'vowen/personal-path-placeholders',
    'pnpm-first': 'vowen/docs-lead-with-pnpm',
    'pr-process-comment': 'vowen/no-pr-process-comment',
    'private-path': 'vowen/no-private-path-in-source',
    'process-stdio': 'vowen/no-direct-stream-write',
    'raw-windows-test': 'vowen/prefer-windows-test-helpers',
    'redundant-spread-fallback': 'vowen/no-redundant-spread-fallback',
    'regex-alternation-order': 'vowen/sort-regex-alternations',
    'schema-lib': 'vowen/prefer-typebox-schema',
    'soak-exclude-no-date-annotation': 'vowen/soak-exclude-has-date',
    'soak-window': 'vowen/soak-window-is-honored',
    'vowen-api-key': 'vowen/vowen-api-token-env',
    'source-method-order': 'vowen/sort-source-methods',
    'spawn-stream-double-consume': 'vowen/no-spawn-stream-double-consume',
    'spawnsync-code-field': 'vowen/no-spawnsync-code-property',
    'stat-for-metadata': 'vowen/prefer-exists-sync',
    'structured-clone': 'vowen/no-structured-clone-prefer-json',
    'top-level-await': 'vowen/no-top-level-await',
    'uncommented-regex': 'vowen/require-regex-comment',
    'uses-no-stamp': 'vowen/workflow-uses-has-stamp',
    'which-lookup': 'vowen/no-which-for-local-bin',
  } as unknown as Record<string, string>)

/**
 * The `vowen/<rule>` names owned by a scanner rather than an oxlint plugin
 * rule. Each runs at commit or edit time over a surface oxlint never lints
 * (workflow YAML, `.gitmodules`, a submodule stanza), so it claims a name of
 * its own and reads that name itself.
 *
 * `suppressed-rules-resolve` adds these to the plugin's rule directories to
 * decide whether a directive names something real. Without them a live
 * directive here reads as a typo and the check calls it inert.
 */
export const SCANNER_RULE_NAMES: readonly string[] = Object.freeze([
  'vowen/docs-lead-with-pnpm',
  'vowen/gitmodules-entry-has-comment',
  'vowen/no-cross-repo-path',
  'vowen/no-direct-stream-write',
  'vowen/no-pr-process-comment',
  'vowen/soak-exclude-has-date',
  'vowen/soak-window-is-honored',
  'vowen/workflow-uses-has-stamp',
])

/**
 * The rule a historical marker name became, or undefined when the name was
 * never one of ours. Callers use it to name the replacement in an error rather
 * than leaving an operator to guess.
 */
export function ruleNameForMarker(marker: string): string | undefined {
  return Object.hasOwn(MARKER_RULE_NAMES, marker)
    ? MARKER_RULE_NAMES[marker]
    : undefined
}

/**
 * The rule names a suppression comment on `line` covers, in written order.
 * Empty when the line carries no suppression.
 *
 * Reads the comma-separated list the linter defines, so a single directive can
 * waive several rules and the vowen scanners agree with oxlint about what it
 * covers.
 */
export function suppressedRuleNames(line: string): string[] {
  const list = SUPPRESSION_RE.exec(line)?.groups?.['rules']
  if (!list) {
    return []
  }
  return list
    .split(',')
    .map(name => name.trim())
    .filter(Boolean)
}

/**
 * Whether a suppression ON `line` waives `rule` for THAT line.
 *
 * Only `-disable-line` counts. A trailing `-disable-next-line` reads like a
 * same-line opt-out and is not one: oxlint applies it to the line BELOW, so
 * honoring it here would waive a line the author never waived and leave the
 * next one excused by accident.
 */
export function suppressionWaivesOwnLine(line: string, rule: unknown): boolean {
  return /-disable-line\b/.test(line) && suppressionWaives(line, rule)
}

/**
 * Whether a suppression on `line` waives `rule` for the line BELOW it.
 *
 * Only `-disable-next-line` counts, and only when the directive is the whole
 * comment: a `-disable-line` above covers its own line, not this one.
 */
export function suppressionWaivesNextLine(
  line: string,
  rule: unknown,
): boolean {
  return /-disable-next-line\b/.test(line) && suppressionWaives(line, rule)
}

/**
 * Whether a suppression on `line` waives `rule`.
 *
 * `rule` is the scanner's own `vowen/<name>`; a bare `<name>` is accepted too,
 * so a caller can ask with either spelling.
 */
export function suppressionWaives(line: string, rule: unknown): boolean {
  // A synced member can run a NEWER copy of this reader against an OLDER
  // caller that still passes a regex. Answering false there keeps the lint run
  // alive through that window; throwing would take every rule down with it.
  if (typeof rule !== 'string') {
    return false
  }
  // Callers ask by whatever name they have always used, including a marker
  // name that predates the rule (`logger` for
  // `vowen/no-console-prefer-logger`). Resolving here means every scanner
  // keeps its own vocabulary and still matches a converted line.
  const canonical = ruleNameForMarker(rule) ?? rule
  const bare = canonical.startsWith('vowen/')
    ? canonical.slice('vowen/'.length)
    : canonical
  const names = suppressedRuleNames(line)
  for (let i = 0, { length } = names; i < length; i += 1) {
    const name = names[i]!
    if (name === canonical || name === bare || name === `vowen/${bare}`) {
      return true
    }
  }
  return false
}
