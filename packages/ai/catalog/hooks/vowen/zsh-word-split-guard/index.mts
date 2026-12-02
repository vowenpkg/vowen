/*
 * @file Claude Code PreToolUse hook — zsh-word-split-guard.
 *
 * The vowen's interactive shell is zsh, and zsh does NOT word-split
 * unquoted parameter expansions (no SH_WORD_SPLIT). A variable built as
 * a space-joined list —
 *
 *   files=$(find test -name '*.test.mts' | tr '\n' ' ')
 *   vitest run $files            # zsh: ONE argument, matches nothing
 *
 * — silently passes as a single argument. Paired with tools that exit 0
 * on zero matches (vitest passWithNoTests, rg -l, xargs -r), the failure
 * is invisible: the command "succeeds" having done nothing.
 *
 * The EMPTY case is worse still: an empty list leaves no argument at all, so
 * the tool falls back to its default input. `rg -c pat $files` with `files`
 * unset scans the whole tree and returns a confident answer about the wrong
 * thing. That is why this BLOCKS rather than advises — both shapes yield a
 * wrong measurement that reads as a successful one.
 *
 * Working alternatives:
 *   - command substitution (zsh DOES split it):  vitest run $(cat /tmp/list)
 *   - forced splitting:                          vitest run ${=files}
 *   - a pipe into xargs:                         ... | xargs vitest run
 *
 * This hook fires when a Bash command both (a) assigns a variable from a
 * command substitution that produces a multi-entry list (`tr '\n' ' '`,
 * `find`, `ls`, `grep -l` / `rg -l` pipelines) and (b) later expands that
 * variable unquoted as a standalone argument. Blocks, with
 * `Allow zsh-word-split bypass` for the rare deliberate case. Skips
 * `${=name}`, already split, `"${name}"`/`"$name"` deliberately one word,
 * and `${name[@]}`, array expansion.
 */

import { bashGuard, block, defineHook, runHook } from '../_shared/guard.mts'

// Assignment whose right side is a command substitution that plausibly
// builds a list: name=$( ... find/ls/grep -l/rg -l ... ) or any $( ) that
// pipes through `tr '\n' ' '`.
const LIST_ASSIGN_RE =
  // Broken down in the comment above.
  // oxlint-disable-next-line vowen/require-regex-comment -- broken down
  /(?:^|[\s;&|(])(?<name>[A-Za-z_]\w*)=\$\((?<rhs>[^)]*)\)/g

// A QUOTED assignment whose value is a space-joined literal list —
// name="a/b c/d", name="-a -b", name="$x $y". zsh passes the bare expansion
// as ONE argument exactly like the command-substitution case (the `git commit
// -o "$paths"` footgun: the whole string becomes a single pathspec).
const LITERAL_ASSIGN_RE =
  // Value in <val>.
  // oxlint-disable-next-line vowen/require-regex-comment -- quoted assign
  /(?:^|[\s;&|(])(?<name>[A-Za-z_]\w*)=(?<q>["'])(?<val>[^"']*)\k<q>/g

// A list-producing right side: newline-to-space flattening, or a
// file-enumerating command anywhere in the pipeline.
function looksLikeListRhs(rhs: string): boolean {
  return (
    /tr\s+(?:"\\n"|'\\n'|\\n)\s+/.test(rhs) ||
    /(?:^|[\s;&|(])(?:fd|find|ls)\s/.test(rhs) ||
    /(?:grep|rg)\s+(?:--files-with-matches|-\w*l)/.test(rhs) ||
    isGitFileLister(rhs)
  )
}

/**
 * True when the right side asks git to ENUMERATE paths.
 *
 * Git is the most common list producer in this repo and none of its spellings
 * were recognised, so `paths=$(git diff --name-only); git add $paths` staged
 * nothing and reported success. That exact shape got through three times in
 * one session while the guard watched.
 *
 * Matches the flags whose whole purpose is "print one path per line":
 * `--name-only`, `--name-status`, `--porcelain`, and the `ls-files` /
 * `diff-tree` subcommands that emit paths by default.
 */
function isGitFileLister(rhs: string): boolean {
  if (!/(?:^|[\s;&|(])git\s/.test(rhs)) {
    return false
  }
  return (
    // A flag whose whole purpose is "print one path per line".
    /--diff-filter|--name-only|--name-status|--porcelain/.test(rhs) ||
    // A subcommand that emits paths by default: `git` at a command boundary,
    // then the subcommand, then a word break so `ls-files-foo` never matches.
    /(?:^|[\s;&|(])git\s+(?:diff-tree|ls-files)\b/.test(rhs)
  )
}

// A quoted value is a list-of-args, not prose: 2+ whitespace-separated
// tokens where at least one looks like a path (`/`), a flag (`-…`), a
// dotted filename, or another variable expansion. `msg="hello world"` is not
// flagged; `paths=".config/a .config/b"` is.
function looksLikeListLiteral(val: string): boolean {
  const tokens = val.trim().split(/\s+/)
  if (tokens.length < 2) {
    return false
  }
  return tokens.some(
    t =>
      t.includes('/') ||
      t.startsWith('-') ||
      /\.\w+$/.test(t) ||
      t.startsWith('$'),
  )
}

/**
 * True when the `$name` occurrence at `at` stands alone as an argument.
 *
 * Only the neighbouring characters decide it. A trailing word char means a
 * LONGER variable name, and a trailing `}` means a brace form the caller
 * already treats as safe. A leading `=` makes it an assignment, and a leading
 * `{` or word char makes it a brace or special form — none of those is a bare
 * argument expansion.
 */
function isBareExpansionBoundary(
  after: string,
  at: number,
  tokenLength: number,
): boolean {
  const next = after[at + tokenLength]
  if (next !== undefined && (/\w/.test(next) || next === '}')) {
    return false
  }
  const prev = at > 0 ? after[at - 1] : undefined
  if (prev !== undefined && (prev === '=' || prev === '{' || /\w/.test(prev))) {
    return false
  }
  return true
}

function isEscapedDollar(after: string, at: number): boolean {
  let backslashes = 0
  for (let j = at - 1; j >= 0 && after.charCodeAt(j) === 92; j -= 1) {
    backslashes += 1
  }
  return backslashes % 2 === 1
}

// A bare, unquoted `$name` expansion used as an argument after `from`.
// `${=name}`, forced split, quoted forms, and `${name[@]}` arrays are fine.
//
// Quote state is TRACKED rather than inferred from the single preceding
// character. `"file: $f"` has a space before the `$`, so a one-char lookbehind
// reads it as bare and blocks a command that was already correct — the
// expansion is quoted, passes as one argument deliberately, and is exactly what
// this guard should leave alone.
function bareUnquotedUseAfter(
  flat: string,
  from: number,
  name: string,
): boolean {
  const after = flat.slice(from)
  const token = `$${name}`
  let inSingle = false
  let inDouble = false
  for (let i = 0, { length } = after; i < length; i += 1) {
    const ch = after[i]!
    // Inside double quotes a backslash escapes the next character, so skip it
    // instead of letting a `\"` flip the quote state.
    if (ch === '\\' && inDouble) {
      i += 1
      continue
    }
    // A `'` inside "..." is literal, and a `"` inside '...' is literal.
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle
      continue
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble
      continue
    }
    if (inSingle || inDouble || ch !== '$' || !after.startsWith(token, i)) {
      continue
    }
    // An escaped dollar is literal shell text and must not trigger a hit.
    if (isEscapedDollar(after, i)) {
      continue
    }
    if (isBareExpansionBoundary(after, i, token.length)) {
      return true
    }
  }
  return false
}

/**
 * One way an assignment can hold a list: the pattern that finds it, the group
 * carrying the value to judge, and the judgement.
 */
interface ListAssignShape {
  readonly pattern: RegExp
  readonly valueGroup: string
  readonly holdsList: (value: string) => boolean
}

// Command substitution first, then the quoted literal, so a command that has
// both is reported at its earlier cause.
const LIST_ASSIGN_SHAPES: readonly ListAssignShape[] = [
  {
    holdsList: looksLikeListRhs,
    pattern: LIST_ASSIGN_RE,
    valueGroup: 'rhs',
  },
  {
    holdsList: looksLikeListLiteral,
    pattern: LITERAL_ASSIGN_RE,
    valueGroup: 'val',
  },
]

export function detectsUnsplitListVar(command: string): string | undefined {
  const flat = command.replace(/\\\n/g, ' ')
  for (let i = 0, { length } = LIST_ASSIGN_SHAPES; i < length; i += 1) {
    const shape = LIST_ASSIGN_SHAPES[i]!
    for (const m of flat.matchAll(shape.pattern)) {
      const name = m.groups!['name']!
      if (
        shape.holdsList(m.groups![shape.valueGroup]!) &&
        bareUnquotedUseAfter(flat, m.index + m[0].length, name)
      ) {
        return name
      }
    }
  }
  return undefined
}

export const hook = defineHook({
  bypass: ['zsh-word-split'],
  check: bashGuard(command => {
    const name = detectsUnsplitListVar(command)
    if (name === undefined) {
      return undefined
    }
    return block(
      [
        `[zsh-word-split-guard] \`$${name}\` holds a space-joined list but zsh will pass it as ONE argument.`,
        '',
        '  zsh does not word-split unquoted parameter expansions (no',
        '  SH_WORD_SPLIT). Tools that exit 0 on zero matches (vitest',
        '  passWithNoTests, xargs -r) make the miss invisible — the command',
        '  "succeeds" having matched nothing.',
        '',
        '  Pass the list one of these ways instead:',
        '',
        '    (a) command substitution — zsh DOES split it:',
        '          vitest run $(cat /tmp/list.txt)',
        '',
        `    (b) forced splitting:  \${=${name}}`,
        '',
        '    (c) pipe into xargs:   find … | xargs -n50 vitest run',
        '',
      ].join('\n'),
    )
  }),
  event: 'PreToolUse',
  // MACHINE-WIDE. zsh's no-word-split default is a property of the SHELL, not of
  // any repo, so the footgun lands identically in a foreign checkout - and the
  // measurement it corrupts (a tool "succeeding" over one joined argument, or
  // over its default input when the list is empty) is just as silent there.
  global: true,
  matcher: ['Bash'],
  type: 'guard',
})

void runHook(hook, import.meta.url)
