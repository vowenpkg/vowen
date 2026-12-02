/**
 * @file AST parse primitives for vowen hooks — the lazy
 *   `@ultrathink/acorn.rs.wasm` loader plus the narrow `tryParse` /
 *   `walkSimple` surface and the shared `AcornNode` / `ParseOptions` /
 *   `CallSite` types the sibling modules (`comments`, `calls`, `literals`)
 *   build on. Import the whole helper set from the specific `../ast/*.mts`
 *   module. No vendored wasm: the parser comes from the npm
 *   `@ultrathink/acorn.rs.wasm` catalog dep, `require()`d LAZILY (first use,
 *   not module eval) so a V8 startup-snapshot build pass — which evaluates
 *   every module with no `WebAssembly` global — stays safe; instantiation
 *   happens at runtime.
 */

import { createRequire } from 'node:module'
import process from 'node:process'

const require = createRequire(import.meta.url)

export interface AcornNode {
  type: string
  start: number
  end: number
  // Index signature lets hooks read whatever the node type exposes.
  [key: string]: unknown
}

export interface ParseOptions {
  /**
   * ECMAScript version. Default 2026 — matches the vowen's Node 26 floor.
   */
  ecmaVersion?: number | undefined
  /**
   * `module` (default) or `script`. Hooks should leave this alone unless
   * inspecting CJS source where top-level `await` would surprise them.
   */
  sourceType?: 'module' | 'script' | undefined
  /**
   * Allow TypeScript syntax (type annotations, generics, satisfies, etc.).
   * Default `true` because every vowen hook file is `.ts` / `.mts` / `.cts`.
   * Set to `false` only when you genuinely need strict JS-only parsing.
   */
  typescript?: boolean | undefined
  /**
   * Allow JSX. Default `false` — hooks rarely parse JSX. Pure-JSX detectors set
   * this `true`.
   */
  jsx?: boolean | undefined
  /**
   * Collect comments. Default `false` — most hooks don't inspect comments and
   * pay zero scanner cost when this is off.
   *
   * When `true`, `walkComments(source, { comments: true })` returns the
   * populated `CommentSite[]`. Modeled on oxc-project's collection-on-demand
   * model.
   */
  comments?: boolean | undefined
  /**
   * Attach a 1-based `loc` object (start/end line + column) to every node.
   * Honored by the underlying parser at runtime; default `false`.
   */
  locations?: boolean | undefined
  /**
   * Attach a `range` `[start, end]` tuple to every node. Honored by the
   * underlying parser at runtime; default `false`.
   */
  ranges?: boolean | undefined
}

export interface CallSite {
  /**
   * 1-based line number of the call.
   */
  line: number
  /**
   * 0-based column of the call.
   */
  column: number
  /**
   * Source snippet of the line containing the call (best-effort).
   */
  text: string
}

export const DEFAULT_PARSE_OPTIONS: Required<ParseOptions> = {
  comments: false,
  ecmaVersion: 2026,
  jsx: false,
  locations: false,
  ranges: false,
  sourceType: 'module',
  typescript: true,
}

// The narrow slice of the wasm parser API the vowen helpers use: raw `parse`
// (AST, plus a `comments` array when `collectComments` is set) + the `simple`
// and `recursive` visitor walks. The full package exposes more
// (walk / findNode* / aqs_match); the vowen surface stays intentionally small.
interface AcornWasm {
  parse: (source: string, options: ParseOptions) => AcornNode
  recursive: (
    source: string,
    state: unknown,
    visitors: Record<
      string,
      (
        node: unknown,
        state: unknown,
        callback: (node: unknown, state: unknown) => void,
      ) => void
    >,
    options: ParseOptions,
  ) => void
  simple: (
    source: string,
    visitors: Record<string, (node: unknown) => void>,
    options: ParseOptions,
  ) => void
}

let cachedWasm: AcornWasm | undefined

// Lazy so the WASM is never touched during a snapshot build pass, module eval;
// runtime-only, where `WebAssembly` is present.
function acornWasm(): AcornWasm {
  if (cachedWasm === undefined) {
    cachedWasm = require('@ultrathink/acorn.rs.wasm') as AcornWasm
  }
  return cachedWasm
}

/**
 * Blank every TypeScript type IN PLACE, keeping byte offsets, or `undefined`
 * when the runtime has no stripper or the source is not valid TypeScript.
 *
 * Retry path for the wasm parser's grammar gap: a function type inside type
 * ARGUMENTS reads as less-than and fails at the `=>`.
 */
function typeStrippedSource(source: string): string | undefined {
  const { stripTypeScriptTypes } = process.getBuiltinModule('node:module')
  if (typeof stripTypeScriptTypes !== 'function') {
    return undefined
  }
  // The experimental-feature warning would land on a guard's stderr, which is
  // where its verdict goes.
  const { emitWarning } = process
  process.emitWarning = () => {}
  try {
    return stripTypeScriptTypes(source, { mode: 'strip' })
  } catch {
    return undefined
  } finally {
    process.emitWarning = emitWarning
  }
}

/**
 * Whether a caught value is the parser's own failure: a bare string from
 * `simple` / `recursive`, or an `Error` named `SyntaxError` from `parse`.
 *
 * A visitor's throw arrives as itself and must not retry, or the walk runs
 * every visitor twice.
 */
function isParseFailure(value: unknown): boolean {
  return (
    typeof value === 'string' ||
    (value instanceof Error && value.name === 'SyntaxError')
  )
}

function jsOnlyParseOptions(config: ParseOptions): ParseOptions {
  return {
    __proto__: null,
    ...config,
    typescript: false,
  } as unknown as ParseOptions
}

/**
 * Second attempt for the walkers, against type-stripped source. Both callers
 * fail open whether or not it runs.
 */
function retryTypeStripped(
  e: unknown,
  source: string,
  config: ParseOptions,
  walk: (strippedSource: string, jsConfig: ParseOptions) => void,
): void {
  if (config.typescript === false || !isParseFailure(e)) {
    return
  }
  const stripped = typeStrippedSource(source)
  if (stripped === undefined) {
    return
  }
  try {
    walk(stripped, jsOnlyParseOptions(config))
  } catch {
    // Still unparseable — caller's hook fails open.
  }
}

/**
 * Raw parse against the wasm parser. `comments`/`calls`/`literals` go through
 * the tolerant `tryParse` / `walkSimple`; `walkComments` uses this directly to
 * pass the parser-level `collectComments` option.
 */
export function parseWasm(source: string, config: ParseOptions): AcornNode {
  try {
    return acornWasm().parse(source, config)
  } catch (e) {
    if (config.typescript === false || !isParseFailure(e)) {
      throw e
    }
    const stripped = typeStrippedSource(source)
    if (stripped === undefined) {
      throw e
    }
    try {
      return acornWasm().parse(stripped, jsOnlyParseOptions(config))
    } catch {
      throw e
    }
  }
}

/**
 * Parse a JS/TS source string into an acorn AST. Returns `undefined` on parse
 * failure — hooks see incomplete fragments (Edit's `new_string` is a snippet,
 * not a whole file) and shouldn't crash on syntax error.
 */
export function tryParse(
  source: string,
  options?: ParseOptions | undefined,
): AcornNode | undefined {
  try {
    return parseWasm(source, {
      __proto__: null,
      ...DEFAULT_PARSE_OPTIONS,
      ...options,
    } as unknown as ParseOptions)
  } catch {
    return undefined
  }
}

/**
 * Visit every node in `source` whose type matches a key in `visitors`. Errors
 * during parse are silently swallowed — see `tryParse` for the
 * fragment-tolerance rationale.
 */
export function walkSimple(
  source: string,
  visitors: Record<string, (node: AcornNode) => void>,
  options?: ParseOptions | undefined,
): void {
  const walkers = visitors as unknown as Record<string, (node: unknown) => void>
  const config = {
    __proto__: null,
    ...DEFAULT_PARSE_OPTIONS,
    ...options,
  } as unknown as ParseOptions
  function simpleWalk(walked: string, walkConfig: ParseOptions): void {
    acornWasm().simple(walked, walkers, walkConfig)
  }
  try {
    simpleWalk(source, config)
  } catch (e) {
    // Parse failure — caller's hook should fail open.
    retryTypeStripped(e, source, config, simpleWalk)
  }
}

/**
 * Walk `source` with visitor-controlled traversal: a visitor that never calls
 * `callback` PRUNES its whole subtree inside wasm, so those nodes never
 * materialize across the wasm→JS boundary. That makes a top-level scan cheap
 * — no-op visitors for the function/class node types skip the bulk of a file
 * while every remaining node of a visited type still surfaces. Errors during
 * parse are silently swallowed — see `tryParse` for the fragment-tolerance
 * rationale.
 */
export function walkRecursive(
  source: string,
  visitors: Record<
    string,
    (
      node: AcornNode,
      state: unknown,
      callback: (node: AcornNode, state: unknown) => void,
    ) => void
  >,
  options?: ParseOptions | undefined,
): void {
  const walkers = visitors as unknown as Record<
    string,
    (
      node: unknown,
      state: unknown,
      callback: (node: unknown, state: unknown) => void,
    ) => void
  >
  const config = {
    __proto__: null,
    ...DEFAULT_PARSE_OPTIONS,
    ...options,
  } as unknown as ParseOptions
  function recursiveWalk(walked: string, walkConfig: ParseOptions): void {
    acornWasm().recursive(walked, undefined, walkers, walkConfig)
  }
  try {
    recursiveWalk(source, config)
  } catch (e) {
    // Parse failure — caller's hook should fail open.
    retryTypeStripped(e, source, config, recursiveWalk)
  }
}

/**
 * Convert a UTF-8 byte offset into a UTF-16 code-unit index, the units
 * `String.prototype.slice` and `charCodeAt` take.
 *
 * The wasm parser reports every `start` / `end` as a BYTE offset. JavaScript
 * strings are indexed by UTF-16 code unit. The two agree only while the source
 * is pure ASCII, and diverge by a running total after that: an em dash costs 3
 * bytes and 1 unit, an emoji 4 bytes and 2 units. So a single `—` early in a
 * file shifts the reported span of every later node by 2, and slicing with the
 * raw byte offset returns text that starts mid-token. The drift is cumulative,
 * which is why it looks like "the first few are fine".
 *
 * Returns the index unchanged for an all-ASCII source, which is the common case
 * and costs one scan.
 */
export function byteToCharOffset(source: string, byteOffset: number): number {
  return converterFor(source)(byteOffset)
}

/**
 * Build a byte-to-unit lookup for one source.
 */
function buildByteOffsetConverter(
  source: string,
): (byteOffset: number) => number {
  const { length } = source
  let ascii = true
  for (let i = 0; i < length; i += 1) {
    if (source.charCodeAt(i) > 0x7f) {
      ascii = false
      break
    }
  }
  if (ascii) {
    return byteOffset => (byteOffset > length ? length : byteOffset)
  }
  const table = new Map<number, number>()
  let byte = 0
  let i = 0
  while (i < length) {
    table.set(byte, i)
    const codePoint = source.codePointAt(i)!
    byte +=
      codePoint < 0x80
        ? 1
        : codePoint < 0x8_00
          ? 2
          : codePoint < 0x1_00_00
            ? 3
            : 4
    i += codePoint > 0xff_ff ? 2 : 1
  }
  table.set(byte, length)
  // A byte offset landing INSIDE a multi-byte character has no exact unit; the
  // nearest preceding boundary is the honest answer, since that is where the
  // character it points into begins.
  return byteOffset => {
    const exact = table.get(byteOffset)
    if (exact !== undefined) {
      return exact
    }
    for (let b = byteOffset - 1; b >= 0; b -= 1) {
      const found = table.get(b)
      if (found !== undefined) {
        return found
      }
    }
    return byteOffset > length ? length : byteOffset
  }
}

// One-entry memo. A caller walks the same source for every node in a file, so
// rebuilding the table per lookup would make a whole-file walk quadratic.
let lastSource: string | undefined
let lastConverter: ((byteOffset: number) => number) | undefined

function converterFor(source: string): (byteOffset: number) => number {
  if (lastSource === source && lastConverter) {
    return lastConverter
  }
  lastSource = source
  lastConverter = buildByteOffsetConverter(source)
  return lastConverter
}

/**
 * Convert a byte offset into 1-based line + 0-based column. The wasm parser
 * doesn't emit `loc` data even with `locations: true`, but every node carries
 * `start` / `end` byte offsets — this function bridges the gap.
 *
 * Counts `\n`, `\r`, AND `\r\n`, treated as one newline, so the line number
 * agrees with `splitLines(source)[line - 1]` regardless of the source's newline
 * convention.
 */
export function offsetToLineCol(
  source: string,
  offset: number,
): { line: number; column: number } {
  const charOffset = byteToCharOffset(source, offset)
  let line = 1
  let lineStart = 0
  for (let i = 0; i < charOffset && i < source.length; i += 1) {
    const code = source.charCodeAt(i)
    if (code === 13 /* \r */) {
      line += 1
      // `\r\n` counts as one newline — skip the `\n` if present.
      if (source.charCodeAt(i + 1) === 10) {
        i += 1
      }
      lineStart = i + 1
    } else if (code === 10 /* \n */) {
      line += 1
      lineStart = i + 1
    }
  }
  return { line, column: charOffset - lineStart }
}

/**
 * Split source text into lines while normalizing the three legal newline
 * conventions: `\r\n` (Windows), `\n` (Unix), `\r`, legacy Mac. Hooks that
 * inspect source line-by-line should ALWAYS go through this helper — a raw
 * `source.split('\n')` over a CRLF file leaves a trailing `\r` on every line,
 * breaking line-snippet display and regex anchors.
 *
 * Returns one entry per logical line. A trailing newline produces an empty
 * trailing entry, matching `split('\n')` semantics.
 */
export function splitLines(source: string): string[] {
  // Single regex pass: collapse `\r\n` and bare `\r` to `\n`, then split.
  // Newline normalization, described above.
  // oxlint-disable-next-line vowen/require-regex-comment -- newline
  return source.replace(/\r\n?/g, '\n').split(/\r?\n/)
}
