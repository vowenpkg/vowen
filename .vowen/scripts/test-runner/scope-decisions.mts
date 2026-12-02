/* eslint-disable no-shadow -- nested cached-length for-loops */
// Nested cached-length for-loops intentionally reuse `i`/`length` names for the
// vowen-wide cached-loop idiom; renaming would diverge from the codebase
// pattern.
/**
 * @file Pure scope-decision predicates for the vowen test runner
 *   (.vowen/scripts/test.mts): whether a changed-file set forces the full suite
 *   (`shouldEscalate`) and whether a workspace layout delegates every scope to
 *   per-package scripts (`shouldDelegateWorkspace`). No I/O — inputs injected.
 */

// Paths that, when changed, force the full suite to run.
export const ESCALATION_PATTERNS = [
  // Discovery / resolution config only — a change here is invisible to the
  // module-graph walk, no source file imports it, yet changes which tests run
  // or how specifiers resolve, so the scoped run can't be trusted. An ordinary
  // source file under scripts/ or .config/ is NOT here: its tests are reachable
  // via `vitest related`, so escalating on it just runs the whole suite for
  // nothing.
  /(?:^|\/)vitest\.config\.(?:js|mjs|mts|ts)$/,
  /(?:^|\/)vitest\.json$/,
  /(?:^|\/)tsconfig.*\.json$/,
  /(?:^|\/)package\.json$/,
  /^pnpm-lock\.yaml$/,
  /(?:^|\/)\.oxlintrc\.json$/,
  /(?:^|\/)\.oxfmtrc\.json$/,
  /^scripts\/vowen\/test\.mts$/,
  /(?:^|\/)test\/scripts\/(?:vowen|repo)\/setup\.mts$/,
  /^lockstep\.schema\.json$/,
]

export function shouldEscalate(files: string[]): boolean {
  for (let i = 0, { length } = files; i < length; i += 1) {
    const f = files[i]!
    for (let i = 0, { length } = ESCALATION_PATTERNS; i < length; i += 1) {
      const pattern = ESCALATION_PATTERNS[i]!
      if (pattern.test(f)) {
        return true
      }
    }
  }
  return false
}

// Files whose contents no test can reach. A change confined to these is a real
// "nothing to test" — distinct from "we could not work out what changed", which
// must run everything. Formatting, lint and link checks still run on them; only
// the TEST scope is skipped.
export const TEST_IRRELEVANT_PATTERNS = [
  /\.(?:adoc|markdown|md|mdx|rst|txt)$/i,
  /\.(?:avif|gif|ico|jpe?g|png|svg|webp)$/i,
  /\.(?:eot|otf|ttf|woff2?)$/i,
  /(?:^|\/)LICENSE(?:\.[\w-]+)?$/,
  /(?:^|\/)\.gitignore$/,
  /(?:^|\/)\.gitattributes$/,
  /(?:^|\/)CODEOWNERS$/,
]

export function isTestIrrelevant(file: string): boolean {
  for (let i = 0, { length } = TEST_IRRELEVANT_PATTERNS; i < length; i += 1) {
    if (TEST_IRRELEVANT_PATTERNS[i]!.test(file)) {
      return true
    }
  }
  return false
}

// Matches a file extension in the JS/TS family, the only family whose comment
// syntax this module claims to know.
// \.        — the extension dot
// c[jt]s    — .cjs / .cts
// m?[jt]sx? — .js / .jsx / .ts / .tsx and their .m-prefixed forms
// $         — the extension ends the path
const JS_FAMILY_FILE_RE = /\.(?:c[jt]s|m?[jt]sx?)$/

// Unified-diff envelope lines: hunk headers and the `diff`/`index` preamble.
// They carry no content, so the comment-versus-code question never applies.
export const DIFF_METADATA_PREFIXES = ['@@', 'diff ', 'index ']

export function isDiffMetadataLine(line: string): boolean {
  for (let i = 0, { length } = DIFF_METADATA_PREFIXES; i < length; i += 1) {
    if (line.startsWith(DIFF_METADATA_PREFIXES[i]!)) {
      return true
    }
  }
  return false
}

/**
 * The JS-family verdict a `+++ `/`--- ` header line carries, or undefined when
 * the header names `/dev/null` — an added or deleted side names no file, so
 * the verdict from the other side of the pair must stand.
 *
 * @param line - A `+++ b/path/to/file.mts` header line.
 */
export function diffHeaderIsJsFamily(line: string): boolean | undefined {
  // `+++ b/path/to/file.mts` — strip the marker and git's a/ or b/ prefix.
  const pathPart = line.slice(4).replace(/^[ab]\//, '')
  return pathPart === '/dev/null' ? undefined : JS_FAMILY_FILE_RE.test(pathPart)
}

/**
 * True when a changed line's trimmed body opens or continues a comment. A
 * blank body answers false; the caller treats blank as neutral rather than as
 * evidence in either direction.
 */
export function isCommentLineBody(body: string): boolean {
  return (
    body.startsWith('//') ||
    body.startsWith('/*') ||
    body.startsWith('*/') ||
    body.startsWith('*')
  )
}

/**
 * Does this unified diff change only comments?
 *
 * Deliberately hard to satisfy. A wrong `true` skips the tests for a real code
 * change, so every uncertainty answers `false` and the tests run. Verdicts are
 * only offered for the JS/TS family, where the comment syntax is known.
 *
 * A block comment's interior lines often carry no marker (`  foo bar` inside a
 * `/* ... *\/`), and this reads those as code and answers `false`. That is the
 * safe direction: it runs tests that did not need to run, rather than skipping
 * tests that did.
 *
 * The reason for the caution is specific. Earlier today a scan of this same
 * repo matched JSDoc examples as if they were imports and reported eight
 * phantom dependencies that did not exist; five changes were made and reverted
 * on the strength of it. Comment-versus-code is exactly the distinction that
 * went wrong, so this predicate is built to be wrong in the harmless direction.
 *
 * @param diffText - Unified diff, as `git diff -U0` produces.
 */
export function isCommentOnlyDiff(diffText: string): boolean {
  const lines = diffText.split(/\r?\n/)
  let sawChange = false
  let inKnownFileType = false
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    if (line.startsWith('+++ ') || line.startsWith('--- ')) {
      const headerVerdict = diffHeaderIsJsFamily(line)
      if (headerVerdict !== undefined) {
        inKnownFileType = headerVerdict
      }
      continue
    }
    if (isDiffMetadataLine(line)) {
      continue
    }
    const added = line.startsWith('+')
    const removed = line.startsWith('-')
    if (!added && !removed) {
      continue
    }
    sawChange = true
    if (!inKnownFileType) {
      return false
    }
    const body = line.slice(1).trim()
    if (!body) {
      // A blank added/removed line is not code, but it is not a comment either.
      // Treat it as neutral rather than as evidence in either direction.
      continue
    }
    if (!isCommentLineBody(body)) {
      return false
    }
  }
  // No changed lines at all is not a comment-only change; it is no change,
  // which the caller handles separately.
  return sawChange
}

/**
 * What a CI run should test, given the diff it can see.
 *
 * CI cannot use the local `changed` scope. That scope compares against HEAD and
 * runs with `--passWithNoTests`, and a fresh CI checkout has no working-tree
 * modifications — so it resolves to zero targets and reports green without
 * testing anything. `ci-fix.yml` carries that warning in a comment and
 * hard-codes `--all` to avoid it. This function is what lets CI narrow the
 * scope without reintroducing that false green.
 *
 * Every uncertain answer is `all`. A per-diff gate that cannot compute its diff
 * must run everything, never nothing: the failure mode of guessing low is a
 * green merge that tested none of the change, which is indistinguishable from a
 * real pass until it reaches main.
 *
 * @param baseRef - Merge base with the target branch, or the push range's
 *   start. Empty when CI could not resolve one (shallow clone, first commit on
 *   a branch, detached HEAD).
 * @param changedFiles - Repo-relative paths changed since `baseRef`.
 * @param diffFailed - True when the diff command itself failed. Distinct from
 *   an empty diff: one means "we do not know", the other means "we looked".
 */
export interface CiScopeOptions {
  readonly diffFailed?: boolean | undefined
  readonly diffText?: string | undefined
}

export function decideCiScope(
  baseRef: string,
  changedFiles: readonly string[],
  options?: CiScopeOptions | undefined,
): { mode: 'all' | 'related' | 'skip'; reason: string; files: string[] } {
  // Defaults to false, and that is safe: a caller who omits it still lands on
  // `all` through the empty-changedFiles rule below, because "we looked and saw
  // nothing" and "we could not look" both end in running everything.
  const { diffFailed = false, diffText = '' } = {
    __proto__: null,
    ...options,
  } as CiScopeOptions
  if (diffFailed) {
    return {
      files: [],
      mode: 'all',
      reason: 'the diff command failed, so the changed set is unknown',
    }
  }
  if (!baseRef) {
    return {
      files: [],
      mode: 'all',
      reason: 'no base ref to diff against (shallow clone or detached HEAD)',
    }
  }
  if (!changedFiles.length) {
    // Not a pass. A CI run reaches this either because the range is wrong or
    // because the branch is empty, and only one of those is safe to skip.
    return {
      files: [],
      mode: 'all',
      reason: `no files changed since ${baseRef}, which is more likely a bad range than an empty branch`,
    }
  }
  if (shouldEscalate([...changedFiles])) {
    return {
      files: [],
      mode: 'all',
      reason:
        'a config or resolution file changed, which the module graph cannot see',
    }
  }
  // Known, and none of it is testable. This is a real skip, unlike the empty
  // diff above: there the changed set was unknown, here it is known and inert.
  // Formatting, lint and link checks still run — only the test scope is
  // skipped.
  if (changedFiles.every(isTestIrrelevant)) {
    return {
      files: [],
      mode: 'skip',
      reason: `${changedFiles.length} changed file(s) are docs or assets, which no test reaches`,
    }
  }
  // Code files whose diff touches only comments. `isCommentOnlyDiff` answers
  // false whenever it is unsure, so reaching here means the evidence was
  // unambiguous.
  if (diffText && isCommentOnlyDiff(diffText)) {
    return {
      files: [],
      mode: 'skip',
      reason: 'the diff changes only comments, which no test observes',
    }
  }
  return {
    files: [...changedFiles],
    mode: 'related',
    reason: `${changedFiles.length} file(s) changed since ${baseRef}`,
  }
}

// Pre-commit is deliberately file-scoped even in a delegated workspace. Once
// hook packages are registered as workspace members, `pnpm -r run test` fans
// out across hundreds of hook manifests; a lockfile-only commit then spends
// its entire budget launching empty test processes. Full/changed runs retain
// per-package delegation and therefore keep package-specific env wrappers.
export function shouldDelegateWorkspace(
  scopeMode: string,
  config: { rootVitestConfigExists: boolean; workspaceManifestExists: boolean },
): boolean {
  const cfg = { __proto__: null, ...config } as typeof config
  return (
    scopeMode !== 'staged' &&
    !cfg.rootVitestConfigExists &&
    cfg.workspaceManifestExists
  )
}
