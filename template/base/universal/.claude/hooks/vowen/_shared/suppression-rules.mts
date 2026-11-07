/*
 * @file The one suppression syntax and the names it uses. The keel used to
 *   carry two: `// oxlint-disable-next-line <marker>` for its own scanners and
 *   `// oxlint-disable-next-line keel/<rule>` for the linter. Two syntaxes
 *   meant two placement rules, two parsers, and a marker vocabulary that never
 *   matched the rule names it stood for (`uncommented-regex` for
 *   `require-regex-comment`). Everything is the linter's form now.
 *
 *   Nothing is lost by moving the keel-only scanners onto it. oxlint ignores a
 *   disable directive naming a rule it does not have, so a hook-only scanner
 *   can claim a `keel/<rule>` name and suppress on it without oxlint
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
    'bag-param-optionality-naming': 'keel/bag-param-optionality-naming',
    'bare-semver': 'keel/prefer-lib-versions-over-semver',
    'bare-spawn-access': 'keel/no-bare-spawn-childproc-access',
    'boolean-trap': 'keel/no-boolean-trap-param',
    capture: 'keel/prefer-non-capturing-group',
    console: 'keel/no-console-prefer-logger',
    'cross-repo': 'keel/no-cross-repo-path',
    'deprecated-marker': 'keel/no-deprecation',
    // Historical name.
    // oxlint-disable-next-line keel/no-eslint-biome-config-ref -- historical
    'eslint-biome-ref': 'keel/no-eslint-biome-config-ref',
    'gitmodules-no-comment': 'keel/gitmodules-entry-has-comment',
    'global-fetch': 'keel/no-fetch-prefer-http-request',
    'inline-defer': 'keel/no-inline-defer-async',
    'literal-ellipsis': 'keel/prefer-ellipsis-char',
    // The original name for `console`, kept because members still carry it.
    logger: 'keel/no-console-prefer-logger',
    'logger-decoration': 'keel/no-logger-newline-literal',
    'long-comment-block': 'keel/max-comment-block-lines',
    'malformed-bypass-marker': 'keel/no-malformed-bypass-marker',
    'no-required-in-options-bag': 'keel/no-required-in-options-bag',
    npx: 'keel/no-npx-dlx',
    'object-property-order': 'keel/sort-object-literal-properties',
    'optional-positional-trap': 'keel/no-optional-positional-trap',
    'options-null-proto': 'keel/options-null-proto',
    'options-param-mutation': 'keel/no-options-param-mutation',
    'options-param-naming': 'keel/options-param-naming',
    'personal-path': 'keel/personal-path-placeholders',
    'pnpm-first': 'keel/docs-lead-with-pnpm',
    'pr-process-comment': 'keel/no-pr-process-comment',
    'private-path': 'keel/no-private-path-in-source',
    'process-stdio': 'keel/no-direct-stream-write',
    'raw-windows-test': 'keel/prefer-windows-test-helpers',
    'redundant-spread-fallback': 'keel/no-redundant-spread-fallback',
    'regex-alternation-order': 'keel/sort-regex-alternations',
    'schema-lib': 'keel/prefer-typebox-schema',
    'soak-exclude-no-date-annotation': 'keel/soak-exclude-has-date',
    'soak-window': 'keel/soak-window-is-honored',
    'keel-api-key': 'keel/vowen-api-token-env',
    'source-method-order': 'keel/sort-source-methods',
    'spawn-stream-double-consume': 'keel/no-spawn-stream-double-consume',
    'spawnsync-code-field': 'keel/no-spawnsync-code-property',
    'stat-for-metadata': 'keel/prefer-exists-sync',
    'structured-clone': 'keel/no-structured-clone-prefer-json',
    'top-level-await': 'keel/no-top-level-await',
    'uncommented-regex': 'keel/require-regex-comment',
    'uses-no-stamp': 'keel/workflow-uses-has-stamp',
    'which-lookup': 'keel/no-which-for-local-bin',
  } as unknown as Record<string, string>)

/**
 * The `keel/<rule>` names owned by a scanner rather than an oxlint plugin
 * rule. Each runs at commit or edit time over a surface oxlint never lints
 * (workflow YAML, `.gitmodules`, a submodule stanza), so it claims a name of
 * its own and reads that name itself.
 *
 * `suppressed-rules-resolve` adds these to the plugin's rule directories to
 * decide whether a directive names something real. Without them a live
 * directive here reads as a typo and the check calls it inert.
 */
export const SCANNER_RULE_NAMES: readonly string[] = Object.freeze([
  'keel/docs-lead-with-pnpm',
  'keel/gitmodules-entry-has-comment',
  'keel/no-cross-repo-path',
  'keel/no-direct-stream-write',
  'keel/no-pr-process-comment',
  'keel/soak-exclude-has-date',
  'keel/soak-window-is-honored',
  'keel/workflow-uses-has-stamp',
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
 * waive several rules and the keel scanners agree with oxlint about what it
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
 * `rule` is the scanner's own `keel/<name>`; a bare `<name>` is accepted too,
 * so a caller can ask with either spelling.
 */
export function suppressionWaives(line: string, rule: unknown): boolean {
  // A cascaded member can run a NEWER copy of this reader against an OLDER
  // caller that still passes a regex. Answering false there keeps the lint run
  // alive through that window; throwing would take every rule down with it.
  if (typeof rule !== 'string') {
    return false
  }
  // Callers ask by whatever name they have always used, including a marker
  // name that predates the rule (`logger` for
  // `keel/no-console-prefer-logger`). Resolving here means every scanner
  // keeps its own vocabulary and still matches a converted line.
  const canonical = ruleNameForMarker(rule) ?? rule
  const bare = canonical.startsWith('keel/')
    ? canonical.slice('keel/'.length)
    : canonical
  const names = suppressedRuleNames(line)
  for (let i = 0, { length } = names; i < length; i += 1) {
    const name = names[i]!
    if (name === canonical || name === bare || name === `keel/${bare}`) {
      return true
    }
  }
  return false
}
