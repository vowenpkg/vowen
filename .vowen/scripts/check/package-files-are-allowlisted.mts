/*
 * @file Enforce `package.json` `files:` allowlist hygiene for every publishable
 *   workspace package. Three failure modes the lint catches:
 *
 *   1. **Overshoot** — a publish that includes paths the maintainer doesn't intend
 *      to ship (e.g. `test/`, `scripts/`, `*.test.*` files). Common cause:
 *      `files:` missing entirely (publishes everything not in `.npmignore`) or
 *      `files: ["."]` (same).
 *   2. **Undershoot** — `files:` entry that matches nothing in the publish output
 *      rotted after a rename or directory deletion. Stays silent until
 *      consumers complain the package is missing a file.
 *   3. **Missing essentials** — common files (`README.md`, `LICENSE*`) absent from
 *      the publish output. README + LICENSE are required-by- convention;
 *      missing them ships malformed packages. Skips workspaces marked
 *      `"private": true`, those don't publish. Uses a `pack --dry-run
 *      --json`, pnpm first, npm fallback, as the source of truth for "what
 *      would publish" — the registry's own logic, including `.npmignore`
 *      resolution + the
 *      unconditionally-included file list. CI gate via `scripts/check.mts`.
 *      Exit 0 = clean. Exit 1 = drift, with per-package finding lists.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
// prefer-async-spawn: sync-required -- package validation returns synchronously
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'
import {
  isWin32,
  getDefaultFormatting,
  stringifyWithFormatting,
} from './shared/utils.mts'
import { normalizePath } from './shared/paths.mts'
import { debugNs } from './debug.mts'
import { getScriptLogger } from '../process/script-output.mts'

import {
  ALWAYS_INCLUDED_ROOT_RE,
  findGlobFilesEntries,
  hasRequiredFilesField,
  isExplicitlyAllowedRootHooksEntry,
  isRolldownCatalogTestAsset,
  isShipCatalogScript,
  isSkillCatalogAsset,
} from '../pack/packlist-rules.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { writeThroughMirrorLock } from '../fs/mirror-lock.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

export interface PackageJson {
  cpu?: string[] | undefined
  files?: string[] | undefined
  name?: string | undefined
  os?: string[] | undefined
  private?: boolean | undefined
  scripts?: Record<string, string> | undefined
}

export interface PackOutput {
  files: Array<{
    path: string
    size?: number | undefined
    mode?: number | undefined
  }>
}

export interface Finding {
  kind:
    | 'overshoot'
    | 'undershoot'
    | 'missing_essential'
    | 'missing_files_field'
    | 'glob_in_files'
    | 'pack_failed'
  pkgDir: string
  pkgName: string
  message: string
}

/**
 * Patterns that should never appear in a publish output. If `npm pack
 * --dry-run` includes any of these, the `files:` allowlist is broken or
 * missing. Each pattern is matched against the publish-relative path.
 */
// Each entry uses the `(^|\/)<name>\/` path-boundary idiom: matches `<name>`
// at the repo root (`^`) or after any `/`. The `(^|\/)` alternation pairs an
// anchor with a literal, so sort-regex-alternations leaves its order alone.
export const FORBIDDEN_PUBLISHED_PATTERNS: readonly RegExp[] = [
  // Test files of any common shape.
  /(^|\/)test\//,
  /(^|\/)tests\//,
  /\.test\.[cm]?[jt]sx?$/,
  /\.spec\.[cm]?[jt]sx?$/,
  // Build/dev scripts that aren't part of the published API.
  /(^|\/)scripts\//,
  // Per-developer config dirs.
  /(^|\/)\.config\//,
  /(^|\/)\.github\//,
  /(^|\/)\.claude\//,
  /(^|\/)\.git-hooks\//,
  /(^|\/)\.vscode\//,
  // Root development hooks directory.
  /^hooks\//,
  // Lockfiles + workspace metadata.
  /(^|\/)pnpm-lock\.yaml$/,
  /(^|\/)pnpm-workspace\.yaml$/,
]

/**
 * Files that, by convention, should appear in every npm-published package.
 * Missing these surfaces as `missing_essential`. README + LICENSE are
 * non-negotiable; CHANGELOG is strongly recommended for consumer-facing
 * libraries.
 */
export const ESSENTIAL_FILES: readonly RegExp[] = [
  /^README(?:\..*[^~$])?$/i,
  // LICENSE / LICENCE / COPYING at package root (case-insensitive, excluding ~/$ backups).
  /^(?:COPYING|LICEN[CS]E)(?:\..*[^~$])?$/i,
]

/**
 * Walk the workspace `packages:` glob in `pnpm-workspace.yaml` to find every
 * workspace package root. Returns absolute paths to dirs that contain a
 * `package.json`.
 */
/**
 * The `packages:` list of a `pnpm-workspace.yaml`, or `undefined` when the file
 * carries no `packages:` key at all — a distinction the caller needs, since an
 * absent key means "repo root only" while an empty list means "no extra roots".
 */
export function parseWorkspaceGlobs(content: string): string[] | undefined {
  const lines = content.split(/\r?\n/)
  const packagesIdx = lines.findIndex(line => line.trimEnd() === 'packages:')
  if (packagesIdx === -1) {
    return undefined
  }
  const globs: string[] = []
  for (let i = packagesIdx + 1, { length } = lines; i < length; i += 1) {
    const ln = lines[i]!
    if (ln === '' || (ln.length > 0 && !/^\s/.test(ln))) {
      break
    }
    // Match a pnpm-workspace.yaml list item: optional leading whitespace, `- `,
    // optional quote chars, capture group 1 = the glob value (non-greedy, stops
    // before `'`, `"`, or `#`), optional trailing quote, optional `# comment`.
    const m = /^\s*-\s*['"]?([^'"#]+?)['"]?\s*(?:#.*)?$/.exec(ln)
    if (m?.[1]) {
      globs.push(m[1].trim())
    }
  }
  return globs
}

/**
 * The package roots one workspace glob resolves to. A negation (`!…`) selects
 * nothing here — the vowen's workspace globs never rely on subtraction. A
 * `dir/*` form enumerates the children that hold a `package.json`; any other
 * form names one dir directly.
 */
export function expandWorkspaceGlob(repoRoot: string, glob: string): string[] {
  const normalizedGlob = normalizePath(glob)
  if (normalizedGlob.startsWith('!')) {
    return []
  }
  if (!normalizedGlob.endsWith('/*')) {
    return existsSync(path.join(repoRoot, normalizedGlob, 'package.json'))
      ? [path.join(repoRoot, normalizedGlob)]
      : []
  }
  const parentAbs = path.join(repoRoot, normalizedGlob.slice(0, -2))
  if (!existsSync(parentAbs)) {
    return []
  }
  const out: string[] = []
  const children = readdirSync(parentAbs)
  for (let j = 0, cl = children.length; j < cl; j += 1) {
    const childAbs = path.join(parentAbs, children[j]!)
    if (
      statSync(childAbs).isDirectory() &&
      existsSync(path.join(childAbs, 'package.json'))
    ) {
      out.push(childAbs)
    }
  }
  return out
}

export function findWorkspacePackages(repoRoot: string): string[] {
  const wsPath = path.join(repoRoot, 'pnpm-workspace.yaml')
  if (!existsSync(wsPath)) {
    return [repoRoot]
  }
  const globs = parseWorkspaceGlobs(readFileSync(wsPath, 'utf8'))
  if (globs === undefined) {
    return [repoRoot]
  }
  const out: string[] = [repoRoot]
  for (let i = 0, { length } = globs; i < length; i += 1) {
    out.push(...expandWorkspaceGlob(repoRoot, globs[i]!))
  }
  return out
}

/**
 * Read + parse a package.json. Returns `undefined` on missing file or parse
 * error (the surrounding check should treat that as "skip this package, not the
 * lint's job to flag malformed JSON").
 */
export function readPackageJson(pkgDir: string): PackageJson | undefined {
  const pkgPath = path.join(pkgDir, 'package.json')
  if (!existsSync(pkgPath)) {
    return undefined
  }
  try {
    return JSON.parse(readFileSync(pkgPath, 'utf8')) as PackageJson
  } catch {
    return undefined
  }
}

/**
 * Run a pack dry-run in `pkgDir` and parse the publish file list. pnpm goes
 * first — the vowen baseline pins `devEngines.packageManager: pnpm` with
 * `onFail: 'error'`, which makes `npm pack` hard-fail EBADDEVENGINES in any
 * repo whose root package is publishable, hit live in vowen-sdk-js. npm is
 * the fallback for a repo without pnpm on PATH. Returns `undefined` when both
 * fail, caller emits a finding.
 */
export function runPackDryRun(pkgDir: string): PackOutput | undefined {
  return packWithPnpm(pkgDir) ?? packWithNpm(pkgDir)
}

/**
 * `pnpm pack --dry-run --json`: emits ONE object `{ name, version, filename,
 * files: [{ path }] }`, prefixed by any lifecycle-script stdout (`$ node …`),
 * so parsing slices from the first brace.
 */
export function packWithPnpm(pkgDir: string): PackOutput | undefined {
  const r = spawnSync('pnpm', ['pack', '--dry-run', '--json'], {
    cwd: pkgDir,
    shell: isWin32(),
    stdio: ['ignore', 'pipe', 'pipe'],
  } as unknown as Parameters<typeof spawnSync>[2])
  if (r.status !== 0 || r.stdout == null) {
    return undefined
  }
  // Slice to the outermost brace pair: a wrapper on the pnpm shim (Vowen
  // Firewall) prints banner lines around the JSON on the SAME stream, and
  // lifecycle-script stdout can precede it too.
  const raw = String(r.stdout)
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start === -1 || end <= start) {
    return undefined
  }
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1)) as PackOutput
    return Array.isArray(parsed.files) ? parsed : undefined
  } catch {
    return undefined
  }
}

/**
 * `npm pack --dry-run --json`: npm ≤11 emits an ARRAY of pack results; npm 12
 * emits an OBJECT keyed by package name. Accept both so the gate survives the
 * npm major.
 */
export function packWithNpm(pkgDir: string): PackOutput | undefined {
  const r = spawnSync('npm', ['pack', '--dry-run', '--json'], {
    cwd: pkgDir,
    shell: isWin32(),
    stdio: ['ignore', 'pipe', 'pipe'],
  } as unknown as Parameters<typeof spawnSync>[2])
  if (r.status !== 0 || r.stdout == null) {
    return undefined
  }
  try {
    const parsed = JSON.parse(String(r.stdout)) as
      | PackOutput[]
      | Record<string, PackOutput>
    const results = Array.isArray(parsed) ? parsed : Object.values(parsed)
    if (results.length === 0) {
      return undefined
    }
    return results[0]
  } catch {
    return undefined
  }
}

/**
 * Decide whether a `files:` allowlist entry has any match in the publish
 * output. Handles bare names ("dist"), shallow globs ("_.md"), and "dist/_"
 * forms, including globstar directories that can match zero directories.
 */
export function matchesAny(paths: string[], entry: string): boolean {
  // Strip a leading ./ AND a trailing slash without stripping leading dots from
  // dotdirs/dotfiles like `.claude-plugin`, `.mcp.json`, or `.cargo`.
  const clean = entry
    .replace(/^\.\//u, '')
    .replace(/^\/+/u, '')
    .replace(/\/+$/u, '')
  if (clean.includes('*')) {
    const re = new RegExp(
      '^' +
        clean
          .replaceAll('.', '\\.')
          .replaceAll('**/', '@@GLOBSTAR_DIRECTORY@@')
          .replaceAll('**', '@@DOUBLESTAR@@')
          .replaceAll('*', '[^/]*')
          .replaceAll('@@DOUBLESTAR@@', '.*')
          .replaceAll('@@GLOBSTAR_DIRECTORY@@', '(?:.*/)?') +
        '$',
    )
    return paths.some(p => re.test(p))
  }
  return paths.some(p => p === clean || p.startsWith(`${clean}/`))
}

function isForbiddenPublishedPath(
  p: string,
  pkgName?: string,
  filesField?: readonly string[],
): boolean {
  if (
    isSkillCatalogAsset(p) ||
    isRolldownCatalogTestAsset(p, pkgName) ||
    isExplicitlyAllowedRootHooksEntry(p, filesField)
  ) {
    return false
  }
  for (let j = 0, fl = FORBIDDEN_PUBLISHED_PATTERNS.length; j < fl; j += 1) {
    const re = FORBIDDEN_PUBLISHED_PATTERNS[j]!
    if (
      re.source === '(^|\\/)scripts\\/' &&
      (p.startsWith('dist/scripts/') || isShipCatalogScript(p, pkgName))
    ) {
      continue
    }
    if (re.test(p)) {
      return true
    }
  }
  return false
}

function checkOvershootPaths(
  pkgDir: string,
  pkgName: string,
  pkg: PackageJson,
  paths: readonly string[],
  findings: Finding[],
): void {
  for (let i = 0, { length } = paths; i < length; i += 1) {
    const p = paths[i]!
    if (isForbiddenPublishedPath(p, pkgName, pkg.files)) {
      findings.push({
        kind: 'overshoot',
        pkgDir,
        pkgName,
        message: `Publishes \`${p}\` — looks like dev/test content. Tighten the \`files:\` allowlist in package.json so it doesn't leak into the published tarball.`,
      })
    }
  }
}

/**
 * Apply the three failure-mode checks to one package's pack output. Pushes
 * findings into `findings` in-place. `pkgName` defaults to the directory
 * basename when `package.json` has no `name` (rare; the workspace runner
 * usually requires it).
 */
export function checkPackage(
  pkgDir: string,
  pkg: PackageJson,
  packOut: PackOutput,
  findings: Finding[],
): void {
  const pkgName = pkg.name ?? path.basename(pkgDir)
  const paths = packOut.files.map(f => f.path)

  if (!hasRequiredFilesField(pkg)) {
    findings.push({
      kind: 'missing_files_field',
      pkgDir,
      pkgName,
      message:
        'Publishable package.json must declare a non-empty `files` array.',
    })
  }
  const globEntries = findGlobFilesEntries(pkg.files)
  for (let i = 0; i < globEntries.length; i += 1) {
    findings.push({
      kind: 'glob_in_files',
      pkgDir,
      pkgName,
      message: `\`files:\` entry \`${globEntries[i]!}\` uses a glob or negation; list explicit files/directories instead.`,
    })
  }

  // Overshoot: any path matching a forbidden pattern.
  checkOvershootPaths(pkgDir, pkgName, pkg, paths, findings)

  // Undershoot: each `files:` glob must match at least one path.
  //
  // A `files:` entry naming a build-output dir (`dist` / `build`) legitimately
  // matches nothing in an UNBUILT checkout — `npm pack` finds no built files
  // because none were produced. CI's lint/check job runs without guaranteeing a
  // build, so don't flag a build-output entry as undershoot when that dir is
  // absent on disk; a populated build still gets checked. The entry's first
  // path segment names the dir to probe.
  const BUILD_OUTPUT_DIRS = new Set(['build', 'dist', 'out'])
  function isUnbuiltOutputEntry(entry: string): boolean {
    // `files:` entries are package.json globs — always forward-slash, so the
    // first path segment is the leading dir. No path normalization needed.
    const firstSeg = entry.replace(/^\.\//, '').split('/')[0]!
    return (
      BUILD_OUTPUT_DIRS.has(firstSeg) &&
      !existsSync(path.join(pkgDir, firstSeg))
    )
  }
  if (Array.isArray(pkg.files)) {
    for (let i = 0, { length } = pkg.files; i < length; i += 1) {
      const entry = pkg.files[i]!
      if (entry.startsWith('!')) {
        continue
      }
      if (!matchesAny(paths, entry) && !isUnbuiltOutputEntry(entry)) {
        findings.push({
          kind: 'undershoot',
          pkgDir,
          pkgName,
          message: `\`files:\` entry \`${entry}\` matches nothing in the publish output. Remove the entry, or restore the file it was meant to ship.`,
        })
      }
    }
  }

  // Missing essentials: README + LICENSE must appear in the published set.
  for (let i = 0, { length } = ESSENTIAL_FILES; i < length; i += 1) {
    const re = ESSENTIAL_FILES[i]!
    if (!paths.some(p => re.test(p))) {
      findings.push({
        kind: 'missing_essential',
        pkgDir,
        pkgName,
        message: `Publish output has no file matching ${re.source}. Every published package must ship a README and LICENSE.`,
      })
    }
  }
}

// npm includes these unconditionally regardless of `files:`; they never need a
// `files:` entry, so the canonical allowlist omits them.
// `^` / `$` anchor the full filename; outer `(?:…|…|…|…)` alternates the four
// unconditional names; each inner `(?:\.md)?` / `(?:\.md|\.txt)?` group covers
// the optional extension; `[CS]` char class matches both LICENSE and LICENCE;
// `i` flag makes the whole match case-insensitive.
// prettier-ignore
const ALWAYS_PUBLISHED_RE = ALWAYS_INCLUDED_ROOT_RE

/**
 * Derive a tight, canonical `files:` allowlist from a package's publish output.
 * Drops forbidden dev/test content and the always-published essentials, then
 * collapses each top-level directory that ships any file into a single `dir`
 * entry (npm's `files:` semantics include the whole subtree). Top-level files
 * that aren't essentials are listed explicitly. Result is sorted (ASCII).
 */
export function computeCanonicalFiles(
  packOut: PackOutput,
  pkg?: PackageJson,
): string[] {
  const dirs = new Set<string>()
  const topFiles = new Set<string>()
  for (let i = 0, { length } = packOut.files; i < length; i += 1) {
    const p = packOut.files[i]!.path
    if (
      ALWAYS_PUBLISHED_RE.test(p) ||
      isForbiddenPublishedPath(p, pkg?.name, pkg?.files)
    ) {
      continue
    }
    const slash = p.indexOf('/')
    if (slash === -1) {
      topFiles.add(p)
    } else {
      dirs.add(p.slice(0, slash))
    }
  }
  // The spread literal already builds a fresh array, no shared mutation;
  // .toSorted() would trip vowen/no-runtime-features-below-engine-floor in
  // synced Node-18 repos.
  // oxlint-disable-next-line unicorn/no-array-sort -- the spread literal
  return [...dirs, ...topFiles].sort()
}

/**
 * Run the check on every workspace package in `repoRoot`. With `fix`, rewrites
 * each package.json `files:` to {@link computeCanonicalFiles}. Returns exit code
 * (0 = clean / fixed, 1 = findings remain in report mode).
 */
// Packages that legitimately have no publish surface to allowlist here:
// `"private": true`, never published, and os/cpu-gated platform binary packages
// (e.g. @abitious/<triple>) whose prebuilt binary is absent in the source
// checkout until the publish job fetches it — `pack --dry-run` then finds
// nothing, a false "missing essentials" hit. Mirrors public-files-are-exported's
// shouldSkip.
export function shouldSkip(pkg: PackageJson): boolean {
  return Boolean(pkg.private || pkg.os || pkg.cpu)
}

/**
 * Rewrite one package.json's `files:` to the canonical allowlist. Returns the
 * receipt line, or `''` when the list was already canonical and nothing was
 * written.
 */
export function rewriteFilesAllowlist(config: {
  packOut: PackOutput
  pkg: PackageJson
  pkgDir: string
  pkgName: string
}): string {
  const { packOut, pkg, pkgDir, pkgName } = config
  const canonical = computeCanonicalFiles(packOut, pkg)
  if (JSON.stringify(canonical) === JSON.stringify(pkg.files ?? [])) {
    return ''
  }
  const pkgPath = path.join(pkgDir, 'package.json')
  const raw = JSON.parse(readFileSync(pkgPath, 'utf8')) as Record<
    string,
    unknown
  >
  raw['files'] = canonical
  writeThroughMirrorLock(
    pkgPath,
    stringifyWithFormatting(raw, getDefaultFormatting()),
  )
  return `${pkgName}: files = ${JSON.stringify(canonical)}`
}

// The `--fix` receipt: what was rewritten, or that nothing needed to be.
function reportFixReceipts(fixed: readonly string[]): void {
  if (!fixed.length) {
    logger.log(
      '[check-package-files-are-allowlisted] all files: lists already canonical',
    )
    return
  }
  debugNs(
    'vowen:check',
    `[check-package-files-are-allowlisted] rewrote files: in ${fixed.length} package(s):`,
  )
  for (let i = 0, { length } = fixed; i < length; i += 1) {
    logger.log(`  ${fixed[i]!}`)
  }
}

// One line per finding, each naming the package, its repo-relative dir, and the
// failure mode.
function reportPackFindings(
  repoRoot: string,
  findings: readonly Finding[],
): void {
  logger.fail(
    `[check-package-files-are-allowlisted] ${findings.length} finding(s):`,
  )
  for (let i = 0, { length } = findings; i < length; i += 1) {
    const f = findings[i]!
    const rel = path.relative(repoRoot, f.pkgDir) || '.'
    logger.log(`  ${f.pkgName} (${rel}) [${f.kind}]: ${f.message}`)
  }
}

export function runCheck(repoRoot: string, fix = false): number {
  const findings: Finding[] = []
  const fixed: string[] = []
  const pkgDirs = findWorkspacePackages(repoRoot)
  for (let i = 0, { length } = pkgDirs; i < length; i += 1) {
    const pkgDir = pkgDirs[i]!
    const pkg = readPackageJson(pkgDir)
    if (!pkg || !pkg.name || shouldSkip(pkg)) {
      continue
    }
    const packOut = runPackDryRun(pkgDir)
    if (!packOut) {
      findings.push({
        kind: 'pack_failed',
        pkgDir,
        pkgName: pkg.name,
        message: `\`pack --dry-run --json\` failed under both pnpm and npm; can't verify the publish surface.`,
      })
      continue
    }
    if (fix) {
      const receipt = rewriteFilesAllowlist({
        packOut,
        pkg,
        pkgDir,
        pkgName: pkg.name,
      })
      if (receipt) {
        fixed.push(receipt)
      }
      continue
    }
    checkPackage(pkgDir, pkg, packOut, findings)
  }
  if (fix) {
    reportFixReceipts(fixed)
    return 0
  }
  if (findings.length === 0) {
    logger.log(
      '[check-package-files-are-allowlisted] all publishable packages OK',
    )
    return 0
  }
  reportPackFindings(repoRoot, findings)
  return 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    "checks every publishable package's files: allowlist ships exactly the intended paths",
  help: `Usage: node .vowen/scripts/check/package-files-are-allowlisted.mts [flags]

  --fix  write the derived files: allowlist into each offending package.json`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(
    () => runCheck(REPO_ROOT, process.argv.includes('--fix')),
    SCRIPT_META,
  )
}
/* c8 ignore stop */
