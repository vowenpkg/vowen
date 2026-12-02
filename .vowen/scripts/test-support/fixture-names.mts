/*
 * @file Detector for `.vowen/scripts/check/fixture-names-are-descriptive.mts`:
 *   find single-letter placeholder names inside quoted fixture paths in test
 *   source. A fixture name is fake but DESCRIPTIVE — `example.js`,
 *   `/path/to/example`, `@example/module` — never `x.js`, `./a.js`, or
 *   `/path/to/x`. A single-letter name carries no meaning at the call site,
 *   collides silently when a second fixture joins it, and greps for nothing.
 *
 *   The `@example` npm scope is SAFE as the fake module scope: it holds zero
 *   packages (registry search `scope:example` returns total 0 and
 *   `@example/module` 404s, verified 2026-08-08), so a fake module name under
 *   it can never shadow or typo-squat a real dependency.
 *
 *   Two shapes flag, both inside a quoted string in a test file:
 *   1. A path segment that is one letter plus a file extension — `x.js`,
 *      `dist/data/x.json`, `./a.mts`.
 *   2. A bare one-letter segment in a path that also carries a real
 *      multi-letter segment — `/path/to/x`, `helpers/x`. A string whose
 *      segments are ALL single letters (`a/b/c`) is path-shape algebra, not a
 *      named fixture, and stays legal.
 *
 *   Three shapes are not paths at all and never flag: a span carrying code
 *   punctuation or whitespace (`const r = /x/g; const q = a / b;` is a lexer
 *   sample, and its `/x/` is a regex literal), a host-qualified module path
 *   (`golang.org/x/sys` — the letter is the upstream module's own name, so
 *   renaming it would make the fixture wrong), and a regex literal with JS
 *   flags (`/foo/g`).
 *
 *   One shape IS a path, and the letter still stays: the drive of an MSYS or
 *   Cygwin path, `/c/tools/bin` for `C:\tools\bin`. Nothing in the string
 *   distinguishes it from a placeholder home like `/x/.codex`, so the tell is
 *   the enclosing `describe`/`it` title — the drive slot is spared only under a
 *   title that names drives (drive/MSYS/Cygwin/MinGW/UNC), and only that slot,
 *   so `/c/alpha/b` still reports its `b`.
 *
 *   Escape hatch, for a test whose SUBJECT is single-character names:
 *   `fixture-name: allow` on the line, `fixture-name: allow-file` anywhere in
 *   the file. This module owns detection only; the check owns the walk, the
 *   burn-down bookkeeping, and the verdict.
 */

export const FIXTURE_NAME_ALLOW_LINE = 'fixture-name: allow'
export const FIXTURE_NAME_ALLOW_FILE = 'fixture-name: allow-file'

export const FIXTURE_NAME_FIX =
  'rename the placeholder to a fake-but-descriptive name. For a path: ' +
  '`example.js`, `/path/to/example`, or `@example/module` (the @example ' +
  'npm scope is empty, so a fake module under it can never collide with ' +
  'a real one). For an angle-bracket token: `<package-name>`, ' +
  '`<repo-name>`, `<branch-name>` - a role word, never `<x>`. Avoid ' +
  'single-letter placeholders like `x.js`, `./a.js`, `/path/to/x`'

// Matches a quoted string span in one source line.
// (["'`])   — capture the opening quote kind
// (?:\\.|(?!\1).)*? — escaped char, or any char that is not the closing quote
// \1        — the matching closing quote
// The escape branch must match before the any-char branch.
// oxlint-disable-next-line vowen/sort-regex-alternations -- match order
const STRING_SPAN_RE = /(["'`])((?:\\.|(?!\1).)*?)\1/g

// Matches a path segment that is a single letter with a file extension.
// ^[A-Za-z]  — the one-letter stem
// \.         — the extension dot
// (?:…)$     — a known code/data extension, alternation sorted
const SINGLE_LETTER_FILE_RE =
  /^[A-Za-z]\.(?:cjs|cts|d\.cts|d\.mts|d\.ts|js|json|jsx|md|mjs|mts|ts|tsx|txt|yaml|yml)$/

// Matches a path segment that is exactly one bare letter.
const SINGLE_LETTER_BARE_RE = /^[A-Za-z]$/

// Matches a segment carrying two or more word characters — the "this string
// really is a named path" signal that arms the bare-letter shape.
const MULTI_LETTER_SEGMENT_RE = /\w{2,}/

// Matches a span that is source text rather than a path: whitespace or any
// punctuation a filename never carries. A lexer test asserting on
// `const r = /x/g; const q = a / b;` holds a code sample, and its `/x/` is a
// regex literal, not a directory named `x`.
const CODE_SPAN_RE = /[\s;(){}=]/

// Matches a host-qualified module path's first segment — `golang.org/x/sys`,
// `github.com/x/y`, `example.com/m`. The single letter belongs to the upstream
// module's own name, so renaming it would make the fixture WRONG, not clearer.
const HOST_SEGMENT_RE = /^[a-z0-9-]+\.[a-z0-9.-]+$/

// Matches a regex literal with optional flags — `/foo/g`, `/x/`. The trailing
// letters come from the JS flag set, so `/foo/x` (no such flag) still reads as
// a path and keeps its finding.
const REGEXP_LITERAL_RE = /^\/[^/]+\/[dgimsuvy]*$/

// Matches the title of a `describe`/`it`/`test` block, including the modifier
// forms (`it.each`, `describe.skip`).
// \b(?:describe|it|test) — the block opener at a word boundary
// (?:\.\w+)*             — any chained modifier
// \s*\(\s*               — the call
// (["'`])(.*?)\1         — the title, in any quote kind
const TEST_TITLE_RE = /\b(?:describe|it|test)(?:\.\w+)*\s*\(\s*(["'`])(.*?)\1/

// Matches a test title that names drive letters as its subject. Requires an
// explicit drive word: `windows` alone is too broad (a Windows path test
// asserts on `C:\…`, which was never a finding), and a title about drives is
// the one place a bare `/c/` is a drive rather than a placeholder.
const DRIVE_SUBJECT_RE =
  /\b(?:cygwin|drive[\s-]?letters?|drives?|mingw|msys|unc)\b/i

export interface FixtureNameFinding {
  // 1-indexed line the placeholder sits on.
  readonly line: number
  // The full quoted span the placeholder was found in.
  readonly span: string
  // The offending single-letter segment.
  readonly segment: string
}

// True when a quoted span is source text or a regex literal rather than a
// path, so nothing in it is a fixture name. A span carrying whitespace or code
// punctuation is a lexer sample, and `/x/g` is a regex literal.
function isNonPathSpan(span: string): boolean {
  return (
    span.includes('//') ||
    CODE_SPAN_RE.test(span) ||
    REGEXP_LITERAL_RE.test(span)
  )
}

// The segment index holding an MSYS/Cygwin drive letter, or -1 when the span
// carries none.
//
// An MSYS/Cygwin drive path spells the drive as the first segment of an
// absolute path — `/c/tools/bin` IS `C:\tools\bin`. That letter is the drive,
// so renaming it makes the fixture wrong, the same way renaming the `x` in
// `golang.org/x/sys` would. Only the drive slot is spared, and only in a test
// that says drives are its subject, so `/c/alpha/b` still reports its `b` and
// a placeholder home like `/x/.codex` — identical in shape, and under a title
// about something else — keeps its finding.
function driveSegmentIndex(
  segments: readonly string[],
  enclosingTitle: string | undefined,
): number {
  return DRIVE_SUBJECT_RE.test(enclosingTitle ?? '') &&
    segments[0] === '' &&
    SINGLE_LETTER_BARE_RE.test(segments[1] ?? '')
    ? 1
    : -1
}

function findPlaceholderSegment(
  span: string,
  enclosingTitle: string | undefined,
): string | undefined {
  if (isNonPathSpan(span)) {
    return undefined
  }
  const segments = span.split('/')
  if (HOST_SEGMENT_RE.test(segments[0]!)) {
    return undefined
  }
  const driveSlot = driveSegmentIndex(segments, enclosingTitle)
  const { length: count } = segments
  let hasMultiLetterSegment = false
  let bareLetter: string | undefined
  for (let i = 0; i < count; i += 1) {
    const segment = segments[i]!
    if (SINGLE_LETTER_FILE_RE.test(segment)) {
      return segment
    }
    if (SINGLE_LETTER_BARE_RE.test(segment)) {
      if (i !== driveSlot) {
        bareLetter = segment
      }
    } else if (MULTI_LETTER_SEGMENT_RE.test(segment)) {
      hasMultiLetterSegment = true
    }
  }
  if (bareLetter && hasMultiLetterSegment && count > 1) {
    return bareLetter
  }
  return undefined
}

/**
 * The `describe`/`it` title governing a line: this line's own title when it
 * opens a block, else the one carried down from above.
 *
 * A title only ever OPENS a block, so the nearest one wins — which is how a
 * reader resolves it too. Both walkers below call this on every line, marked or
 * not, so a marked line can never desynchronize the two and leave one marker
 * reading as load-bearing to one walker and as residue to the other.
 *
 * The title travels as a string rather than a pre-computed boolean so that the
 * evidence for sparing a drive letter stays legible at the point of the
 * decision, instead of arriving as a bare `true`.
 */
function titleGoverning(
  line: string,
  carried: string | undefined,
): string | undefined {
  if (
    !line.includes('(') ||
    (!line.includes('it') &&
      !line.includes('test') &&
      !line.includes('describe'))
  ) {
    return carried
  }
  const match = TEST_TITLE_RE.exec(line)
  return match ? match[2]! : carried
}

function hasQuoteAndPathChar(text: string): boolean {
  return (
    (text.includes('/') || text.includes('.')) &&
    (text.includes("'") || text.includes('"') || text.includes('`'))
  )
}

/**
 * Every placeholder one source line carries. `text` is the part of the line the
 * scan may read, which for a marked line stops before the marker so the
 * marker's own comment prose can never be read as a fixture path.
 *
 * `enclosingTitle` is the nearest `describe`/`it` title, which is what decides
 * whether a leading single letter is a drive. It is threaded in rather than
 * recomputed here because the title sits on an EARLIER line than the finding,
 * so a line read on its own cannot know it.
 */
function scanLine(
  text: string,
  lineNumber: number,
  enclosingTitle: string | undefined,
): FixtureNameFinding[] {
  if (!hasQuoteAndPathChar(text)) {
    return []
  }
  const findings: FixtureNameFinding[] = []
  STRING_SPAN_RE.lastIndex = 0
  let match = STRING_SPAN_RE.exec(text)
  while (match) {
    const span = match[2]!
    const segment = findPlaceholderSegment(span, enclosingTitle)
    if (segment) {
      findings.push({ line: lineNumber, span, segment })
    }
    match = STRING_SPAN_RE.exec(text)
  }
  return findings
}

/**
 * Scan one test file's content for single-letter fixture placeholders in
 * quoted strings. Honors the line and file allow markers.
 */
export function scanFixtureNames(content: string): FixtureNameFinding[] {
  const findings: FixtureNameFinding[] = []
  if (content.includes(FIXTURE_NAME_ALLOW_FILE)) {
    return findings
  }
  const lines = content.split(/\r?\n/)
  let title: string | undefined
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    title = titleGoverning(line, title)
    if (line.includes(FIXTURE_NAME_ALLOW_LINE)) {
      continue
    }
    findings.push(...scanLine(line, i + 1, title))
  }
  return findings
}

/**
 * An allow marker that suppresses nothing.
 */
export interface StaleFixtureMarker {
  // The marker's own kind: the whole-file marker, or one line's marker.
  readonly kind: 'file' | 'line'
  // 1-indexed line the marker sits on. The file marker reports its own line
  // too, so a reader can go delete it.
  readonly line: number
}

/**
 * Allow markers in this content that suppress no finding.
 *
 * A marker is a claim: "the placeholder on this line is deliberate." When the
 * detector stops flagging that span — because it learned the span was never a
 * path, as with a Go module path or a regex flag — the claim is answering a
 * question nobody asks any more, and the next reader cannot tell the difference
 * between a marker that is load-bearing and one that is residue. Detecting it
 * here is what keeps the marker population honest without anyone remembering
 * to re-audit it after a detector change.
 */
export function findStaleFixtureMarkers(content: string): StaleFixtureMarker[] {
  if (!content.includes(FIXTURE_NAME_ALLOW_LINE)) {
    return []
  }
  const stale: StaleFixtureMarker[] = []
  const lines = content.split(/\r?\n/)
  let title: string | undefined
  let unmarkedFindings = 0
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    title = titleGoverning(line, title)
    const markerAt = line.indexOf(FIXTURE_NAME_ALLOW_LINE)
    if (markerAt === -1) {
      unmarkedFindings += scanLine(line, i + 1, title).length
      continue
    }
    // A file marker sits on its own comment line and is not a line marker, so
    // it must not be read as one suppressing nothing.
    if (line.includes(FIXTURE_NAME_ALLOW_FILE)) {
      continue
    }
    if (scanLine(line.slice(0, markerAt), i + 1, title).length === 0) {
      stale.push({ kind: 'line', line: i + 1 })
    }
  }
  const fileMarkerLine = lines.findIndex(line =>
    line.includes(FIXTURE_NAME_ALLOW_FILE),
  )
  if (fileMarkerLine !== -1 && unmarkedFindings === 0) {
    stale.push({ kind: 'file', line: fileMarkerLine + 1 })
  }
  return stale
}
