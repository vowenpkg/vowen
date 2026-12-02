#!/usr/bin/env node
import { sharedTemplateBaseClaudeHooksVowenPath } from '../../../../../../.vowen/scripts/paths/util.mts'
// Claude Code PostToolUse hook — bundle-stale-reminder.
//
// renamed-from: bundle-stale-guard
//
// Fires after an Edit/Write whose path is a hook-bundle SOURCE: the
// `_shared/` dispatcher, the generated `dispatch-table.generated.mts`, any bundled
// hook's `index.mts`, or anything under `_shared/`. When the bundle is stale
// relative to the current sources, the operator is reminded to rebuild it
// with `node .vowen/scripts/build/hook-bundle.mts`.
//
// === CONTENT-DERIVED DETECTION (not mtime) ===
//
// Staleness is NOT an mtime comparison. `statSync(source).mtimeMs >
// statSync(bundlePath).mtimeMs` is wrong here: a checkout, a sync copy, and
// `fs.cp` all rewrite timestamps in arbitrary order, so a fresh file can look
// older than its input. Resetting mtimes that way yields both false negatives
// (edited source looks old → no reminder) and false positives (untouched
// source looks new → spurious reminder).
//
// This implementation mirrors the authoritative check
// (`.vowen/scripts/check/dispatch-artifacts-are-rebuilt.mts`) which documents:
// "DETECTION IS CONTENT-DERIVED, never mtime." Rolldown emits the bundle
// UNMINIFIED with `//#region <module>` markers, so the inlined dispatch
// table is readable. The check regenerates the expected routing from the
// current hook sources (scanning the hook dirs, parsing event/tools metadata)
// and compares it against the routing inlined in the built bundle's
// `dispatch-table.generated.mts` region. If the routing differs, the bundle is stale.
//
// Additionally, the check verifies the edited source file's `//#region` block
// exists in the bundle — a missing region means the source was added after
// the last build and has not been bundled yet.
//
// KNOWN LIMITATION (v1): The routing comparison detects routing drift (a hook
// added/removed, or its event/tools metadata changed) and the region check
// detects new unbundled sources — but a non-routing code change to an
// EXISTING bundled file (e.g., editing a hook's check function body without
// touching its event/tools declaration) is NOT detected, because the routing
// is unchanged and the region still exists. The bundle's inlined code differs
// from the source, but the routing comparison reads "current." This is the
// same trade-off the authoritative check makes, and the nudge's advisory
// (never-block) semantics mean a missed reminder costs less than the false
// positives the old mtime approach produced after sync copies. Embedding a
// source-hash stamp in the bundle at build time would close the gap but is out
// of scope for this change.
//
// The hook is a REMINDER, never a block: it returns a notify verdict, so the
// tool call always proceeds. PostToolUse can't reject the prior tool call
// anyway.
//
// Bypass: the `hook-bundle-current` slug is declared as `bypass` metadata on
// defineHook — the framework wires phrase detection and the uniform footer
// from that one array, so typing the phrase silences the reminder when the
// rebuild is genuinely deferred. See docs/vowen/agents.md/hook-bundle.md.

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import type { Dirent } from 'node:fs'
import path from 'node:path'

import { normalizePath } from '../shared/normalize-path.mts'

import { defineHook, notify, runHook } from '../shared/guard.mts'
import type { GuardResult } from '../shared/guard.mts'
import { readFilePath } from '../shared/payload.mts'
import type { ToolCallPayload } from '../shared/payload.mts'
import { resolveProjectPath } from '../shared/paths.mts'
import { sortedByString, sortedStrings } from '../shared/sorted-by.mts'
import { sharedClaudeHooksVowenPath } from '../../../../../../.vowen/scripts/paths/util.mts'

const BUNDLE_REL = '.claude/hooks/vowen/dist/vowen-pack.generated.cjs'
// The vowen holds TWO bundles: the live one (above) and the synced
// canonical under template/base/universal/. A hook-source edit leaves both stale until
// `build/hook-bundle.mts` rebuilds them, so the reminder must watch both.
const TEMPLATE_BUNDLE_REL = `template/base/universal/${BUNDLE_REL}`
const DISPATCH_DIR_FRAGMENT = '.claude/hooks/vowen/shared/'
const SHARED_DIR_FRAGMENT = '.claude/hooks/vowen/shared/'
const VOWEN_HOOK_INDEX_RE = /\.claude\/hooks\/vowen\/[^/]+\/index\.mts$/

// The rolldown region marker prefix and end delimiter. Rolldown emits
// `//#region <module-path>` before each inlined module and `//#endregion`
// after it, so individual source files are locatable inside the unminified
// bundle by their original path suffix.
const REGION_MARKER = '//#region '
const REGION_END = '\n//#endregion'

// The module-path suffix for the generated dispatch table inside the bundle.
// Used to slice the inlined routing region out of the bundle text.
const DISPATCH_TABLE_SUFFIX = '_shared/dispatch-table.generated.mts'

// --- Hook-source routing metadata parsers (mirror dispatch-scan.mts) ---
// These regex patterns are the same ones `.vowen/scripts/hooks/dispatch-scan.mts`
// uses to extract bundle-safe eligibility and routing metadata from hook
// sources. They are duplicated here because the hook runs inside the bundle
// and cannot import scripts-tier modules at runtime. The patterns are stable
// (they match hand-written declarations, not generated code), so drift between
// the two copies is unlikely and would be caught by the vowen's own tests.

const ENTRYPOINT_GUARD_RE =
  /\bvoid\s+runHook\s*\(\s*hook\s*,\s*import\.meta\.url/
const EXPORT_HOOK_RE = /export\s+const\s+hook\s*=\s*defineHook\s*\(/
const DISPATCH_EVENT_RE = /\bevent\s*:\s*['"]([^'"]+)['"]/
const DISPATCH_EVENT_ARRAY_RE = /\bevent\s*:\s*\[([^\]]*)\]/
const DISPATCH_TOOLS_RE = /\bmatcher\s*:\s*\[([^\]]*)\]/

// One scan token matches EITHER a routing entry (`name: 'x', ..., tools: [...]`)
// or an event key opening its array (`'EventName': [`). The entry alternative
// comes first so an entry's own `tools: [` is consumed as part of the entry
// and never mistaken for an event key. `[^{}]` between name and tools keeps
// the match inside one entry object. This is the same regex the authoritative
// check uses.
const ROUTING_TOKEN_RE =
  /name\s*:\s*["']([^"']+)["'][^{}]{0,200}?tools\s*:\s*(\[[^\]]*\]|undefined|void 0|null)|["']?([A-Za-z][A-Za-z0-9]*)["']?\s*:\s*\[/g

const ALL_TOOLS = '*'

/**
 * Returns true when filePath is a source that the hook bundle is built from:
 * the dispatcher / dispatch-table under `_shared/`, any vowen hook's
 * `index.mts`, or anything under `_shared/`. Path is normalized to `/` first
 * so the match is the same on darwin / linux / win32.
 */
export function isBundledSource(filePath: string): boolean {
  const norm = normalizePath(filePath)
  if (norm.endsWith(BUNDLE_REL) || norm.includes(`${DISPATCH_DIR_FRAGMENT}`)) {
    // The bundle output itself is not a source; only the .mts under _shared/.
    if (norm.endsWith(BUNDLE_REL)) {
      return false
    }
    return norm.endsWith('.mts')
  }
  if (norm.includes(SHARED_DIR_FRAGMENT) && norm.endsWith('.mts')) {
    return true
  }
  return VOWEN_HOOK_INDEX_RE.test(norm)
}

/**
 * Walks up from `start` looking for a directory that contains `package.json`
 * AND the `.claude/hooks/vowen/` tree. Returns the path or undefined.
 */
export function findRepoRoot(start: string): string | undefined {
  let cur = start
  for (let i = 0; i < 12; i += 1) {
    if (
      existsSync(path.join(cur, 'package.json')) &&
      existsSync(sharedClaudeHooksVowenPath(cur))
    ) {
      return cur
    }
    const parent = path.dirname(cur)
    if (parent === cur) {
      return undefined
    }
    cur = parent
  }
  return undefined
}

/**
 * The bundle paths relevant to this repo: always the live bundle, plus the
 * synced canonical under `template/base/universal/` when this IS the
 * vowen (that tree is vowen-only — members never have it, so they
 * only check live).
 */
export function relevantBundleRels(repoRoot: string): readonly string[] {
  const templateVowenDir = sharedTemplateBaseClaudeHooksVowenPath(repoRoot)
  return existsSync(templateVowenDir)
    ? [BUNDLE_REL, TEMPLATE_BUNDLE_REL]
    : [BUNDLE_REL]
}

// ---------------------------------------------------------------------------
// Content-derived comparison helpers (self-contained, no scripts-tier imports)
// ---------------------------------------------------------------------------

/**
 * The body of one rolldown `//#region <module>` block, selected by a module
 * path suffix. Returns undefined when the bundle inlines no such module.
 * Mirrors `sliceBundleModuleRegion` from the authoritative check.
 */
export function sliceBundleRegion(
  bundleText: string,
  moduleSuffix: string,
): string | undefined {
  let from = 0
  for (;;) {
    const at = bundleText.indexOf(REGION_MARKER, from)
    if (at === -1) {
      return undefined
    }
    const eol = bundleText.indexOf('\n', at)
    if (eol === -1) {
      return undefined
    }
    const declared = normalizePath(
      bundleText.slice(at + REGION_MARKER.length, eol),
    )
    if (declared.trim().endsWith(moduleSuffix)) {
      const end = bundleText.indexOf(REGION_END, eol)
      return bundleText.slice(eol + 1, end === -1 ? undefined : end)
    }
    from = eol + 1
  }
}

/**
 * Normalize a parsed `tools` literal to one comparable string. Rolldown writes
 * `void 0` where the table source writes `undefined`; both mean "every tool".
 * Mirrors `canonicalToolList` from the authoritative check.
 */
function canonicalToolList(literal: string): string {
  if (!literal.startsWith('[')) {
    return ALL_TOOLS
  }
  return (
    literal
      .slice(1, -1)
      .split(',')
      // Strip one leading OR one trailing quote character: `^["']` matches a
      // single or double quote at the start, `["']$` the same at the end.
      .map(tool => tool.trim().replace(/^["']|["']$/g, ''))
      .filter(tool => tool.length > 0)
      .join(',')
  )
}

/**
 * Parse the `DISPATCH_TABLE` object literal inside a table source or an
 * inlined bundle region, brace-matched so string contents can never end it
 * early. Returns the literal text, or undefined when no `DISPATCH_TABLE`
 * identifier is found. Mirrors `extractDispatchTableLiteral` from the
 * authoritative check.
 */
export function extractDispatchTableLiteral(text: string): string | undefined {
  const at = text.indexOf('DISPATCH_TABLE')
  if (at === -1) {
    return undefined
  }
  const open = text.indexOf('{', at)
  if (open === -1) {
    return undefined
  }
  let depth = 0
  let quote = ''
  for (let i = open, { length } = text; i < length; i += 1) {
    const ch = text[i]!
    if (quote) {
      if (ch === '\\') {
        i += 1
      } else if (ch === quote) {
        quote = ''
      }
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch
    } else if (ch === '{') {
      depth += 1
    } else if (ch === '}') {
      depth -= 1
      if (depth === 0) {
        return text.slice(open, i + 1)
      }
    }
  }
  return undefined
}

/**
 * The routing a dispatch table declares, as a sorted array of
 * `event/name/tools` strings. Returns undefined when the text carries no
 * `DISPATCH_TABLE` literal at all, which is a different failure from an empty
 * table, since an empty table returns an empty array. Mirrors
 * `parseDispatchRouting` from
 * the authoritative check but returns flattened comparable keys instead of
 * structured entries.
 */
export function parseRoutingKeys(text: string): string[] | undefined {
  const literal = extractDispatchTableLiteral(text)
  if (literal === undefined) {
    return undefined
  }
  const entries: string[] = []
  let event = ''
  ROUTING_TOKEN_RE.lastIndex = 0
  let match = ROUTING_TOKEN_RE.exec(literal)
  while (match !== null) {
    if (match[3] === undefined) {
      entries.push(`${event}/${match[1]!}/${canonicalToolList(match[2]!)}`)
    } else {
      event = match[3]
    }
    match = ROUTING_TOKEN_RE.exec(literal)
  }
  return sortedStrings(entries)
}

/**
 * The events a hook source declares, in declared order. Reads the array form
 * (`event: ['PreToolUse', 'Stop']`) first — the single-string regex would
 * match the array's FIRST quoted token and silently drop the rest. Defaults
 * to `['PreToolUse']` when the hook declares none. Mirrors `parseEvents` from
 * dispatch-scan.mts.
 */
function parseEventsFromSource(source: string): string[] {
  const arrayMatch = DISPATCH_EVENT_ARRAY_RE.exec(source)
  if (arrayMatch?.[1]) {
    const events = arrayMatch[1]
      .split(',')
      // Strip one leading OR one trailing quote character: `^['"]` matches a
      // single or double quote at the start, `['"]$` the same at the end.
      .map(s => s.trim().replace(/^['"]|['"]$/g, ''))
      .filter(Boolean)
    if (events.length) {
      return events
    }
  }
  const singleMatch = DISPATCH_EVENT_RE.exec(source)
  return [singleMatch?.[1] ?? 'PreToolUse']
}

interface HookRouting {
  readonly name: string
  readonly events: readonly string[]
  readonly tools: readonly string[]
}

/**
 * Scan a vowen hooks directory and parse the routing metadata from each
 * bundle-safe hook source. Self-contained mirror of `collectEligibleHooks`
 * from `dispatch-scan.mts` — the hook cannot import scripts-tier modules at
 * runtime, so the eligibility regexes and source parsing are duplicated here.
 * Returns an array of hook routing descriptors.
 */
export const HOOK_INFRA_DIRS: ReadonlySet<string> = new Set(['dist', 'shared'])

export function collectHookRouting(hooksDir: string): readonly HookRouting[] {
  let dirents: Dirent[]
  try {
    dirents = readdirSync(hooksDir, { withFileTypes: true })
  } catch {
    return []
  }
  const hooks: HookRouting[] = []
  for (let i = 0, { length } = dirents; i < length; i += 1) {
    const dirent = dirents[i]!
    if (!dirent.isDirectory() || HOOK_INFRA_DIRS.has(dirent.name)) {
      continue
    }
    const indexPath = path.join(hooksDir, dirent.name, 'index.mts')
    let source: string
    try {
      source = readFileSync(indexPath, 'utf8')
    } catch {
      continue
    }
    if (!ENTRYPOINT_GUARD_RE.test(source) || !EXPORT_HOOK_RE.test(source)) {
      continue
    }
    const toolsMatch = DISPATCH_TOOLS_RE.exec(source)
    const tools = toolsMatch?.[1]
      ? toolsMatch[1]
          .split(',')
          // Strip one leading OR one trailing quote character: `^['"]` matches
          // a single or double quote at the start, `['"]$` the same at the end.
          .map(s => s.trim().replace(/^['"]|['"]$/g, ''))
          .filter(Boolean)
      : []
    hooks.push({
      __proto__: null,
      name: dirent.name,
      events: parseEventsFromSource(source),
      tools,
    } as HookRouting)
  }
  return sortedByString(hooks, hook => hook.name)
}

/**
 * Derive the expected routing keys from a hooks directory: one
 * `event/name/tools` string per event per hook, sorted. This is the
 * content-derived "what the bundle SHOULD contain" signal.
 */
export function deriveExpectedRouting(hooksDir: string): string[] {
  const hooks = collectHookRouting(hooksDir)
  const entries: string[] = []
  for (let i = 0, { length } = hooks; i < length; i += 1) {
    const hook = hooks[i]!
    const toolsLiteral =
      hook.tools.length > 0 ? hook.tools.join(',') : ALL_TOOLS
    for (let j = 0, evLen = hook.events.length; j < evLen; j += 1) {
      entries.push(`${hook.events[j]}/${hook.name}/${toolsLiteral}`)
    }
  }
  return sortedStrings(entries)
}

/**
 * Compare two sorted routing-key arrays for equality.
 */
function routingMatches(expected: string[], actual: string[]): boolean {
  if (expected.length !== actual.length) {
    return false
  }
  for (let i = 0, { length } = expected; i < length; i += 1) {
    if (expected[i] !== actual[i]) {
      return false
    }
  }
  return true
}

/**
 * Returns true when any relevant bundle is stale relative to the current
 * sources. Content-derived, never mtime.
 *
 * A bundle is stale when:
 *
 * 1. It is missing (no built artifact at all).
 * 2. Its inlined dispatch-table routing differs from a fresh regen over the
 *    current hook dirs (routing drift — a hook was added/removed, or its
 *    event/tools metadata changed).
 * 3. The edited source file's `//#region` block is absent from the bundle, meaning
 *    the source was added after the last build and has not been bundled yet.
 */
export function bundleIsStale(
  repoRoot: string,
  sourceAbsPath: string,
): boolean {
  const sourceRel = normalizePath(path.relative(repoRoot, sourceAbsPath))
  const isTemplateSource = sourceRel.startsWith('template/base/universal/')
  for (const bundleRel of relevantBundleRels(repoRoot)) {
    const bundlePath = path.join(repoRoot, bundleRel)
    if (!existsSync(bundlePath)) {
      return true
    }
    let bundleText: string
    try {
      bundleText = readFileSync(bundlePath, 'utf8')
    } catch {
      /* c8 ignore start - TOCTOU: bundle deleted between existsSync and readFileSync */
      return true
      /* c8 ignore stop */
    }
    // --- Check 1: routing comparison ---
    // The hooks dir is the parent of dist/ in the bundle path.
    const hooksDir = path.dirname(path.dirname(bundlePath))
    const expectedRouting = deriveExpectedRouting(hooksDir)
    const tableRegion = sliceBundleRegion(bundleText, DISPATCH_TABLE_SUFFIX)
    if (tableRegion === undefined) {
      // No inlined dispatch table → bundle is corrupt or from a different build.
      return true
    }
    const bundleRouting = parseRoutingKeys(tableRegion)
    if (bundleRouting === undefined) {
      // A DISPATCH_TABLE literal that can't be parsed is just as broken.
      return true
    }
    if (!routingMatches(expectedRouting, bundleRouting)) {
      return true
    }
    // --- Check 2: edited source's //#region exists in this bundle ---
    // Only check the bundle that corresponds to the source's tree: a live-tree
    // source won't have a region in the template bundle, and vice versa.
    const isTemplateBundle = bundleRel.startsWith('template/base/universal/')
    if (isTemplateSource === isTemplateBundle) {
      if (sliceBundleRegion(bundleText, sourceRel) === undefined) {
        // Source file not in the bundle → added after the last build.
        return true
      }
    }
  }
  return false
}

/**
 * Builds the one-line reminder. The bypass instruction is NOT part of the
 * message — defineHook appends the uniform footer from the `bypass` metadata.
 */
export function formatReminder(sourceRel: string): string {
  return `[bundle-stale-reminder] hook-bundle source ${sourceRel} edited, ${BUNDLE_REL} is stale - rebuild with \`node .vowen/scripts/build/hook-bundle.mts\`.`
}

/**
 * Core hook logic, decoupled from process I/O so the dispatcher bundle can
 * call it via the `check` entry. Returns a notify verdict when the bundle is
 * stale, or undefined when there is nothing to say.
 */
export const check = (payload: ToolCallPayload): GuardResult => {
  const eventName = (payload as { hook_event_name?: unknown | undefined })
    .hook_event_name
  if (eventName && eventName !== 'PostToolUse') {
    return undefined
  }
  if (payload.tool_name !== 'Edit' && payload.tool_name !== 'Write') {
    return undefined
  }
  const filePath = readFilePath(payload)
  if (!filePath || !isBundledSource(filePath)) {
    return undefined
  }
  const cwd = resolveProjectPath(
    typeof payload.cwd === 'string' ? payload.cwd : undefined,
  )
  const repoRoot = findRepoRoot(cwd) ?? findRepoRoot(path.dirname(filePath))
  if (!repoRoot) {
    return undefined
  }
  const sourceAbs = path.isAbsolute(filePath)
    ? filePath
    : path.join(repoRoot, filePath)
  if (!bundleIsStale(repoRoot, sourceAbs)) {
    return undefined
  }
  const sourceRel = path.relative(repoRoot, sourceAbs) || filePath
  return notify(formatReminder(sourceRel))
}

export const hook = defineHook({
  bypass: ['hook-bundle-current'],
  check,
  event: 'PostToolUse',
  matcher: ['Edit', 'Write'],
  type: 'nudge',
})
void runHook(hook, import.meta.url)
