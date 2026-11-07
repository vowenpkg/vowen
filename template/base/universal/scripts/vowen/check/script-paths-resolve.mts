// Keel check — every package.json script path resolves to a real file.
//
// A `pnpm run <name>` script that invokes `node scripts/foo.mts` is silently
// broken the moment `foo.mts` is renamed or deleted and the script string isn't
// updated — `pnpm run` only fails when someone actually invokes it. The
// keel synthesizes each package.json `scripts` block from
// CANONICAL_SCRIPT_BODIES in `scripts/repo/commit-cascade/manifest.mts`, so a
// stale path there propagates a broken script to every keel repo.
//
// Past incident (2026-06-06): renaming the prompt-less-setup check left
// `doctor:auth` in CANONICAL_SCRIPT_BODIES pointing at the deleted
// `scripts/vowen/check/prompt-less-setup.mts` — the regenerated script was dead
// and no gate caught it.
//
// Past incident (2026-07-20, in a since-retired member): the root-scripts segregation
// wave blanket-rewrote `scripts/<name>.mts` references to
// `scripts/repo/<name>.mts` across the whole tree, including WORKSPACE MEMBER
// package.json scripts whose paths are package-relative (e.g.
// `packages/curl-builder` runs `node scripts/build.mts` against its OWN
// `scripts/` dir, which never moved) — ~20 member build scripts went dead and
// this check, which then scanned only the root package.json, stayed green.
// Workspace member manifests are now scanned too, resolving each `node <path>`
// against that package's directory (pnpm runs scripts with cwd = the package
// dir), so a rewrite-without-move fails the gates instead of landing.
//
// This check fails `check --all` when:
//   - a `package.json` `scripts` value (root OR any pnpm-workspace member
//     package) invokes `node <path>` where <path> ends in
//     .mts/.cts/.mjs/.cjs/.js and that file does not exist relative to the
//     manifest's own directory, OR
//   - keel only, a CANONICAL_SCRIPT_BODIES value names a script file that
//     does not exist under the repo root.
//
// Only `node <local-path>` invocations are checked — bin tools (oxfmt, tsgo,
// local-ci), `run-s`/`run-p` aggregators, and inline `node -e` are skipped.
//
// Usage: node scripts/vowen/check/script-paths-resolve.mts [--quiet]

import { getScriptLogger } from '../process/script-output.mts'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { globSync } from '@fleet/lib-stable/globs/match'
import { debugNs } from '@fleet/lib-stable/debug/output'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { REPO_ROOT } from '../paths.mts'
import { parseListBlock } from '../lib/workspace-yaml.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

// Keel-only: downstream keel repos don't ship the manifest. Resolved
// relative to the repo being scanned, not a module constant, so the check is
// testable against a fixture repo and always points at the right manifest.
function manifestPath(repoRoot: string): string {
  return path.join(repoRoot, 'scripts/repo/commit-cascade/manifest.mts')
}

// Local script file extensions we resolve. A `node <path>` whose path ends in
// one of these is a repo file that must exist.
const SCRIPT_EXTS = ['.mts', '.cts', '.mjs', '.cjs', '.js']

export interface PathHit {
  readonly source: string
  readonly key: string
  readonly scriptPath: string
  readonly expectedName?: string | undefined
}

export function expectedDomainScriptName(
  key: string,
  command: string,
): string | undefined {
  const scriptPath = extractNodeScriptPath(command)
  if (!scriptPath || command.trim() !== `node ${scriptPath}`) {
    return undefined
  }
  // A default keel/repo entrypoint uses its domain path, without the run stem.
  const match = /^scripts\/(?:keel|repo)\/(.+)\/run\.mts$/u.exec(
    normalizePath(scriptPath),
  )
  if (!match) {
    return undefined
  }
  const domain = match[1]!.split('/').join(':')
  return key === `${domain}:run` || key === `${domain}-run` ? domain : undefined
}

/**
 * Extract the local script path a command runs via `node <path>`, or undefined
 * when the command isn't a `node <local-script>` invocation (a bin tool, an
 * aggregator like run-s, an inline `node -e`, or a `node` flag-only call).
 * Tolerates a leading `NAME=val` env prefix.
 */
export function extractNodeScriptPath(command: string): string | undefined {
  const tokens = command.trim().split(/\s+/)
  let i = 0
  while (i < tokens.length && tokens[i]!.includes('=')) {
    i += 1
  }
  if (tokens[i] !== 'node') {
    return undefined
  }
  // First non-flag token after `node` is the script path (skip `-e`, `--flag`,
  // and `-e`'s inline-code argument).
  for (let j = i + 1; j < tokens.length; j += 1) {
    const tok = tokens[j]!
    if (tok === '--eval' || tok === '-e') {
      return undefined
    }
    if (tok.startsWith('-')) {
      continue
    }
    // The path token. A `<placeholder>` segment, literal angle brackets, marks a
    // doc/template stand-in like `node scripts/foo/<name>.mts` — it can never be
    // a real on-disk file, so it's a documentation placeholder, not a broken
    // reference. Skip it rather than flag a phantom "file not found".
    if (tok.includes('<') || tok.includes('>')) {
      return undefined
    }
    // A glob token (`node test/*.test.mts` in the oxlint-plugin packages) is
    // expanded by the SHELL at run time — no literal file bears that name, so
    // existsSync can't judge it. Skip rather than flag a phantom miss.
    if (/[*?[\]{}]/.test(tok)) {
      return undefined
    }
    // Only treat it as a local script if it has a script ext.
    const hasExt = SCRIPT_EXTS.some(ext => tok.endsWith(ext))
    return hasExt ? tok : undefined
  }
  return undefined
}

/**
 * Scan a `{ name: command }` script map for `node <path>` invocations whose
 * target file is missing under repoRoot. `source` labels where the map came
 * from (e.g. 'package.json' / 'CANONICAL_SCRIPT_BODIES').
 */
export function scanScriptMap(
  scripts: Readonly<Record<string, string>>,
  repoRoot: string,
  source: string,
  options?: DeclaredArtifactOptions | undefined,
): PathHit[] {
  const config = { __proto__: null, ...options }
  const { manifest, conditionalScriptSourceExists } = config
  const hits: PathHit[] = []
  const keys = Object.keys(scripts)
  for (let i = 0, { length } = keys; i < length; i += 1) {
    const key = keys[i]!
    const command = scripts[key]
    if (typeof command !== 'string') {
      continue
    }
    const scriptPath = extractNodeScriptPath(command)
    if (!scriptPath) {
      continue
    }
    const expectedName = expectedDomainScriptName(key, command)
    if (expectedName) {
      hits.push({ source, key, scriptPath, expectedName })
      continue
    }
    if (
      !existsSync(path.join(repoRoot, scriptPath)) &&
      !isDeclaredBuildArtifact(repoRoot, scriptPath, { manifest }) &&
      !conditionalScriptSourceExists?.(scriptPath)
    ) {
      hits.push({ source, key, scriptPath })
    }
  }
  return hits
}

export interface PackageJsonShape {
  readonly bin?: string | Readonly<Record<string, string>> | undefined
  readonly main?: string | undefined
  readonly scripts?: Readonly<Record<string, string>> | undefined
}

interface DeclaredArtifactOptions {
  readonly conditionalScriptSourceExists?:
    | ((scriptPath: string) => boolean)
    | undefined
  readonly manifest?: PackageJsonShape | undefined
}

function isContainedMissingPath(packageRoot: string, target: string): boolean {
  const absoluteRoot = path.resolve(packageRoot)
  const absoluteTarget = path.resolve(packageRoot, target)
  const relative = path.relative(absoluteRoot, absoluteTarget)
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    return false
  }
  let ancestor = path.dirname(absoluteTarget)
  while (!existsSync(ancestor) && ancestor !== path.dirname(ancestor)) {
    ancestor = path.dirname(ancestor)
  }
  const realRoot = realpathSync(absoluteRoot)
  const realAncestor = realpathSync(ancestor)
  const realRelative = path.relative(realRoot, realAncestor)
  return !realRelative.startsWith('..') && !path.isAbsolute(realRelative)
}

function declaredArtifactPaths(manifest: PackageJsonShape): string[] {
  const paths: string[] = []
  if (typeof manifest.main === 'string') {
    paths.push(manifest.main)
  }
  if (typeof manifest.bin === 'string') {
    paths.push(manifest.bin)
  } else if (manifest.bin && typeof manifest.bin === 'object') {
    paths.push(...Object.values(manifest.bin))
  }
  return paths
}

export function isDeclaredBuildArtifact(
  packageRoot: string,
  scriptPath: string,
  options?: DeclaredArtifactOptions | undefined,
): boolean {
  const config = { __proto__: null, ...options }
  const { manifest } = config
  if (
    !manifest ||
    typeof manifest.scripts?.['build'] !== 'string' ||
    !manifest.scripts['build'].trim() ||
    !isContainedMissingPath(packageRoot, scriptPath)
  ) {
    return false
  }
  const normalizedTarget = path.normalize(scriptPath)
  return declaredArtifactPaths(manifest).some(
    candidate =>
      typeof candidate === 'string' &&
      path.normalize(candidate) === normalizedTarget,
  )
}

/**
 * Repo-relative directories of every pnpm-workspace member package (the dirs
 * whose `package.json` a `packages:` glob matches). Empty when the repo has no
 * pnpm-workspace.yaml, solo layout, or no resolvable `packages:` globs.
 * Negation patterns (leading `!`) are pnpm excludes, not member roots — skip
 * them, the keel's globs don't rely on subtractive matching for members.
 */
export function findWorkspacePackageDirs(repoRoot: string): string[] {
  const yamlPath = path.join(repoRoot, 'pnpm-workspace.yaml')
  if (!existsSync(yamlPath)) {
    return []
  }
  let content: string
  try {
    content = readFileSync(yamlPath, 'utf8')
  } catch {
    return []
  }
  const globs = parseListBlock(content, { blockKey: 'packages' })
    .filter(g => !g.startsWith('!'))
    .map(g => `${g.replace(/\/+$/, '')}/package.json`)
  if (globs.length === 0) {
    return []
  }
  const manifests = globSync(globs, {
    cwd: repoRoot,
    ignore: ['**/node_modules/**'],
  })
  return manifests.map(m => path.dirname(m)).toSorted()
}

/**
 * Read a manifest's `scripts` map, tolerating a missing/malformed file (the
 * package-scripts checker owns malformed-manifest reporting).
 */
function readPackageManifest(pkgPath: string): PackageJsonShape | undefined {
  if (!existsSync(pkgPath)) {
    return undefined
  }
  let pkg: PackageJsonShape
  try {
    pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as PackageJsonShape
  } catch {
    pkg = {}
  }
  return pkg
}

export async function scanRepo(repoRoot: string): Promise<PathHit[]> {
  const hits: PathHit[] = []

  // 1. The live package.json scripts, every keel repo has this.
  const rootPackage = readPackageManifest(path.join(repoRoot, 'package.json'))
  if (rootPackage?.scripts) {
    hits.push(
      ...scanScriptMap(rootPackage.scripts, repoRoot, 'package.json', {
        manifest: rootPackage,
      }),
    )
  }

  // 1b. Workspace member manifests, mono layout. pnpm runs a member's scripts
  //     with cwd = the member dir, so each `node <path>` resolves against THAT
  //     dir — the guard the 2026-07-20 rewrite-without-move incident lacked.
  const memberDirs = findWorkspacePackageDirs(repoRoot)
  for (let i = 0, { length } = memberDirs; i < length; i += 1) {
    const dir = memberDirs[i]!
    const memberPackage = readPackageManifest(
      path.join(repoRoot, dir, 'package.json'),
    )
    if (memberPackage?.scripts) {
      hits.push(
        ...scanScriptMap(
          memberPackage.scripts,
          path.join(repoRoot, dir),
          `${dir}/package.json`,
          { manifest: memberPackage },
        ),
      )
    }
  }

  // 2. The cascade synthesizer source-of-truth, keel only. Catching a
  //    dangling path HERE stops the cascade from shipping it keel-wide.
  const manifest = manifestPath(repoRoot)
  if (existsSync(manifest)) {
    const mod = (await import(manifest)) as {
      CANONICAL_SCRIPT_BODIES?: Readonly<Record<string, string>> | undefined
      conditionalScriptSourceExists?:
        | ((scriptPath: string) => boolean)
        | undefined
    }
    if (mod.CANONICAL_SCRIPT_BODIES) {
      hits.push(
        ...scanScriptMap(
          mod.CANONICAL_SCRIPT_BODIES,
          repoRoot,
          'CANONICAL_SCRIPT_BODIES',
          { conditionalScriptSourceExists: mod.conditionalScriptSourceExists },
        ),
      )
    }
  }

  return hits
}

export async function main(): Promise<void> {
  const quiet = process.argv.includes('--quiet')
  const hits = await scanRepo(REPO_ROOT)
  if (hits.length) {
    logger.fail('[check-script-paths-resolve] invalid package scripts:')
    for (let i = 0, { length } = hits; i < length; i += 1) {
      const h = hits[i]!
      logger.fail(
        h.expectedName
          ? `  ${h.source}: rename "${h.key}" to "${h.expectedName}"; run.mts is the default entrypoint.`
          : `  ${h.source}: "${h.key}" references missing ${h.scriptPath}.`,
      )
    }
    logger.error(
      '  Fix the command name or source path in the canonical script registration, then cascade.',
    )
    process.exitCode = 1
    return
  }
  if (!quiet) {
    debugNs(
      'keel:check',
      '[check-script-paths-resolve] every package.json script path resolves.',
    )
  }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'checks every package.json script path resolves to a real file',
  help: `Usage: node scripts/vowen/check/script-paths-resolve.mts [flags]
  --quiet  suppress the success message`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
