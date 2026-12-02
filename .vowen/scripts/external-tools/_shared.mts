/*
 * @file Shared plumbing for the external-tools CRUD verb set (list / show / add
 *   / edit / prune / delete). Three concerns live here so each verb file stays
 *   a thin fail-soft CLI shell:
 *
 *   1. Manifest resolution — `resolveManifestPaths` globs the shipped
 *      external-tools.json set (the .config/repo build/release manifest, the
 *      setup manifest, the security-hook manifest, and the synced
 *      template/base/universal mirrors) down to the ones that actually exist;
 *      `resolveTargets` narrows to a single `--target` when given, or to the
 *      writable source-of-truth set (`sources`) for a verb that mutates.
 *   2. Format-preserving I/O — `loadManifest` reads through vowen-lib's
 *      `EditableJson` so a verb's `.update({ … })` / `.save({ sort:false })`
 *      keeps key order + indentation, a surgical diff, never a
 *      JSON.parse→stringify reflow.
 *   3. Pure describe / list helpers the read verbs render. The fetch / SRI /
 *      soak-plan machinery is NOT re-implemented here — `add` imports
 *      curlSha512 / hexToSri / fetchNpmVersionIntegrity straight from
 *      ./update.mts (the phase-1 bulk updater), so there is one
 *      asset-verification codepath vowen-wide.
 */

import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  detectIndent,
  detectNewline,
  INDENT_SYMBOL,
  NEWLINE_SYMBOL,
  stripFormattingSymbols,
  getFormattingFromContent,
  shouldSave,
  sortKeys,
} from '../json/format.mts'
import { parseJsonStrict } from '../json/parse.mts'

export interface EditableJsonInstance<T> {
  content: Readonly<T>
  update(content: Partial<T>): this
  save(options?: { sort?: boolean }): Promise<boolean>
  willSave(options?: { sort?: boolean }): boolean
}

import { REPO_ROOT } from '../paths.mts'
import type { ExternalToolsJson, Tool } from './update.mts'

// ---------------------------------------------------------------------------
// Manifest resolution
// ---------------------------------------------------------------------------

// Every external-tools.json the repo ships, repo-root-relative. The
// build/release manifest lives at .config/repo/external-tools.json — the
// per-repo-owned config tier; repo roots stay clutter-free — and has no
// template/base/universal mirror (repo-specific tools are allowed; only SHARED entries
// sync). The other two are synced, so their template/base/universal source-of-truth
// copies are listed too. build/publish-bundle copies are generated artifacts —
// deliberately NOT listed (CRUD operates on sources, never build output).
export const MANIFEST_RELATIVE_PATHS: readonly string[] = [
  '.config/external-tools.json',
  '.config/repo/external-tools.json',
  '.vowen/scripts/setup/external-tools.json',
  '.vowen/scripts/setup/security/external-tools.json',
  '.config/external-tools.json',
  '.vowen/scripts/setup/external-tools.json',
  '.vowen/scripts/setup/security/external-tools.json',
]

// The default `add` target when --target is omitted: the build/release
// manifest. `add` can't glob "every manifest containing the tool" (a new tool
// is in none), so it writes to one canonical file — override with --target.
export const DEFAULT_ADD_RELATIVE_PATH = '.config/repo/external-tools.json'

// The prefix holding the sync's source-of-truth copies.
const TEMPLATE_PREFIX = 'template/base/universal/'

export interface SourcePathsOptions {
  /**
   * The manifest list to resolve against. Defaults to
   * MANIFEST_RELATIVE_PATHS; a test passes its own to avoid depending on the
   * shipped list.
   */
  readonly paths?: readonly string[] | undefined
}

export interface RepoRootOptions {
  /**
   * The checkout to resolve against. Defaults to REPO_ROOT; a test passes a
   * temp dir.
   */
  readonly repoRoot?: string | undefined
}

/**
 * The `template/base/universal/` twin of a live synced manifest, or `rel`
 * unchanged when it has none (a repo-owned manifest, or a template path
 * already).
 *
 * Derived from MANIFEST_RELATIVE_PATHS rather than listing the synced subset
 * again: a second hand-maintained list drifts from the first, and the pairing
 * is already encoded in the one list by a twin's presence.
 */
export function sourceOfTruthFor(
  rel: string,
  options?: SourcePathsOptions | undefined,
): string {
  if (rel.startsWith(TEMPLATE_PREFIX)) {
    return rel
  }
  const { paths = MANIFEST_RELATIVE_PATHS } = {
    __proto__: null,
    ...options,
  } as SourcePathsOptions
  const twin = `${TEMPLATE_PREFIX}${rel}`
  return paths.includes(twin) ? twin : rel
}

export function resolveSetupToolsManifest(repoRoot: string): string {
  const relative = '.vowen/scripts/setup/external-tools.json'
  const canonical = path.join(repoRoot, sourceOfTruthFor(relative))
  return existsSync(canonical) ? canonical : path.join(repoRoot, relative)
}

/**
 * The manifests a WRITE or a GATE should act on: every live synced mirror
 * replaced by its `template/base/universal/` twin, deduped, in listed order.
 *
 * A live `/vowen/` mirror is hydrated from the template and ships mode 444, so
 * writing one fails with EACCES and would be overwritten by the next dogfood
 * anyway. Reporting both a mirror and its twin also double-counts one defect,
 * and points the fix at the copy that loses. Live-vs-template drift is not
 * skipped by this narrowing — scripts/repo/check/dogfood-is-current.mts owns
 * it.
 */
export function resolveSourceRelativePaths(
  options?: SourcePathsOptions | undefined,
): string[] {
  const { paths = MANIFEST_RELATIVE_PATHS } = {
    __proto__: null,
    ...options,
  } as SourcePathsOptions
  const out: string[] = []
  for (let i = 0, { length } = paths; i < length; i += 1) {
    const source = sourceOfTruthFor(paths[i]!, { paths })
    if (!out.includes(source)) {
      out.push(source)
    }
  }
  return out
}

/**
 * `resolveSourceRelativePaths` resolved to absolute paths that exist.
 */
export function resolveSourceManifestPaths(
  options?: RepoRootOptions | undefined,
): string[] {
  const { repoRoot = REPO_ROOT } = {
    __proto__: null,
    ...options,
  } as RepoRootOptions
  const out: string[] = []
  for (let i = 0, { length } = MANIFEST_RELATIVE_PATHS; i < length; i += 1) {
    const rel = MANIFEST_RELATIVE_PATHS[i]!
    const source = sourceOfTruthFor(rel)
    const sourcePath = path.join(repoRoot, source)
    const livePath = path.join(repoRoot, rel)
    const selected = existsSync(sourcePath)
      ? sourcePath
      : existsSync(livePath)
        ? livePath
        : undefined
    if (selected && !out.includes(selected)) {
      out.push(selected)
    }
  }
  return out
}

/**
 * The shipped manifests that actually exist under `repoRoot`, absolute. Missing
 * candidates are dropped so a repo that carries only a subset still works.
 */
export function resolveManifestPaths(repoRoot: string = REPO_ROOT): string[] {
  const candidates = MANIFEST_RELATIVE_PATHS
  const out: string[] = []
  for (let i = 0, { length } = candidates; i < length; i += 1) {
    const abs = path.join(repoRoot, candidates[i]!)
    if (existsSync(abs)) {
      out.push(abs)
    }
  }
  return out
}

/**
 * The manifests a multi-manifest verb operates on: a single `--target` when
 * given, else every shipped manifest that exists.
 *
 * `sources: true` narrows to the writable source-of-truth set — what a verb
 * that MUTATES a manifest wants, since a live synced mirror is mode 444 and
 * gets rehydrated from its template twin regardless. An explicit `--target` is
 * honored as given: the caller named that file.
 */
export function resolveTargets(
  options?:
    | {
        sources?: boolean | undefined
        target?: string | undefined
      }
    | undefined,
): string[] {
  const opts = { __proto__: null, ...options } as {
    sources?: boolean | undefined
    target?: string | undefined
  }
  if (opts.target) {
    return [path.resolve(opts.target)]
  }
  return opts.sources ? resolveSourceManifestPaths() : resolveManifestPaths()
}

/**
 * Load a manifest as an `EditableJson` instance — the format-preserving handle
 * every verb reads (`.content`) and mutates (`.update` / `.save`). Throws on a
 * missing / unparseable file (the caller decides fail-soft vs. fatal).
 */
export async function loadManifest(
  manifestPath: string,
): Promise<EditableJsonInstance<ExternalToolsJson>> {
  let originalText = await readFile(manifestPath, 'utf8')
  const content = JSON.parse(originalText) as ExternalToolsJson &
    Record<symbol, unknown>
  content[INDENT_SYMBOL] = detectIndent(originalText)
  content[NEWLINE_SYMBOL] = detectNewline(originalText)
  let original = parseJsonStrict<ExternalToolsJson>(originalText)
  const pending = (options?: { sort?: boolean }) => {
    const data = stripFormattingSymbols(
      content as Record<string | symbol, unknown>,
    )
    return options?.sort ? sortKeys(data) : data
  }
  return {
    content,
    update(next) {
      Object.assign(content, next)
      return this
    },
    async save(options) {
      if (
        !shouldSave(
          content,
          original as Record<string, unknown>,
          originalText,
          options,
        )
      ) {
        return false
      }
      const ordered = pending(options)
      const fmt = getFormattingFromContent(
        content as Record<string | symbol, unknown>,
      )
      await writeFile(
        manifestPath,
        `${JSON.stringify(ordered, null, fmt.indent)}\n`.replace(
          /\n/g,
          () => fmt.newline,
        ),
      )
      originalText = await readFile(manifestPath, 'utf8')
      original = parseJsonStrict<ExternalToolsJson>(originalText)
      return true
    },
    willSave(options) {
      return shouldSave(
        content,
        original as Record<string, unknown>,
        originalText,
        options,
      )
    },
  }
}

/**
 * A manifest path rendered relative to the repo root for human-readable output
 * falls back to the absolute path when it lies outside the root.
 */
export function relPath(manifestPath: string): string {
  return path.relative(REPO_ROOT, manifestPath) || manifestPath
}

// ---------------------------------------------------------------------------
// Pure describe / list helpers (the `list` + `show` views)
// ---------------------------------------------------------------------------

export interface ToolDescription {
  kind: string
  version: string
}

/**
 * The npm package NAME an entry identifies, or undefined when it identifies
 * none.
 *
 * Two spellings are in use and both are legitimate. The older
 * `repository: 'npm:<name>'` names the package directly. The newer `purl`
 * carries it inside a Package URL, `pkg:npm/<name>@<version>`, which is what
 * the security-tools config uses.
 *
 * Reading only `repository` is what crashed the update planner: `agentshield`
 * is `origin: 'npm'` with a purl and no `repository`, so
 * `tool.repository.slice(...)` threw "Cannot read properties of undefined",
 * once per run, swallowed as a non-fatal warning. The tool would have stayed
 * frozen indefinitely.
 *
 * The tool KEY is deliberately not a fallback: agentshield's purl is
 * `pkg:npm/ecc-agentshield`, so keying off the entry name would resolve a
 * DIFFERENT package than the one pinned.
 */
export function npmPackageName(tool: Tool): string | undefined {
  const t = tool as unknown as Record<string, unknown>
  const repository =
    typeof t['repository'] === 'string'
      ? (t['repository'] as string)
      : undefined
  if (repository?.startsWith('npm:')) {
    return repository.slice('npm:'.length) || undefined
  }
  const purl = typeof t['purl'] === 'string' ? (t['purl'] as string) : undefined
  if (!purl) {
    return undefined
  }
  // `pkg:npm/<name>@<version>`; the name may be scoped and its `@` may arrive
  // percent-encoded (`%40scope/name`) per the purl spec.
  const m = /^pkg:npm\/(?<name>.+)@[^@]+$/.exec(purl)
  const raw = m?.groups?.['name']
  return raw ? decodeURIComponent(raw) || undefined : undefined
}

/**
 * Classify a tool entry for the `list` view: its distribution kind + the
 * version string a human scans for. Purl-based entries report the ecosystem
 * (`purl:npm`, `purl:pypi`); GitHub entries report `github:<release>` (or
 * `github:version-only` for an informational pin with no platforms map);
 * everything else is a bare `version` pin (git, node, …).
 */
// A tool entry's field, only when it is actually a string. A manifest is
// hand-edited JSON, so a non-string here reads as "absent" rather than
// propagating a number or object into a version string.
function toolStringField(
  fields: Readonly<Record<string, unknown>>,
  key: string,
): string | undefined {
  const value = fields[key]
  return typeof value === 'string' ? value : undefined
}

// The `kind` for a `repository: github:…` entry. A platforms map means the
// release ships downloadable assets, so the origin defaults to `gh-asset`; an
// entry with neither platforms nor an origin is an informational pin.
function githubToolKind(tool: Record<string, unknown>): string {
  const origin = toolStringField(tool, 'origin')
  if (tool['platforms']) {
    return `github:${origin ?? 'gh-asset'}`
  }
  return origin ? `github:${origin}` : 'github:version-only'
}

export function describeTool(tool: Tool): ToolDescription {
  const t = tool as unknown as Record<string, unknown>
  const purl = toolStringField(t, 'purl')
  const repository = toolStringField(t, 'repository')
  const version = toolStringField(t, 'version')
  if (purl) {
    const m = /^pkg:(?<eco>[^/]+)\/.+@(?<ver>[^@]+)$/.exec(purl)
    if (m?.groups) {
      return { kind: `purl:${m.groups['eco']}`, version: m.groups['ver']! }
    }
    return { kind: 'purl', version: purl }
  }
  if (repository?.startsWith('github:')) {
    const kind = githubToolKind(t)
    return { kind, version: version ?? '(none)' }
  }
  if (repository) {
    return { kind: 'other', version: version ?? '(none)' }
  }
  return { kind: 'version', version: version ?? '(none)' }
}

export interface ToolSummary {
  name: string
  version: string
  kind: string
}

/**
 * One `{ name, version, kind }` summary per tool, in manifest order — the rows
 * the `list` verb prints.
 */
export function listTools(json: Readonly<ExternalToolsJson>): ToolSummary[] {
  const entries = Object.entries(json.tools ?? {})
  const out: ToolSummary[] = []
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const { 0: name, 1: tool } = entries[i]!
    const { kind, version } = describeTool(tool)
    out.push({ name, version, kind })
  }
  return out
}

// ---------------------------------------------------------------------------
// CLI arg helpers
// ---------------------------------------------------------------------------

/**
 * The value following a `--flag` at index `i`, or throw a legible error when a
 * flag that requires a value is last on the line.
 */
export function requireValue(argv: string[], i: number, flag: string): string {
  const next = argv[i + 1]
  if (next === undefined) {
    throw new Error(`${flag} requires a value`)
  }
  return next
}
