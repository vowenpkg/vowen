#!/usr/bin/env node
/**
 * @file Commit-time gate: no single file in the working tree exceeds the 2 MB
 *   byte cap. Catches an accidentally-committed binary, data dump, or build
 *   artifact before it bloats the repo. Distinct from vowen/max-file-lines (a
 *   per-file LINE count for source) — this is a whole-tree BYTE-size scan.
 *   Skips build/cache/vendor dirs (node_modules, dist, build, coverage, vendor,
 *   .git, …); a small allowlist covers vowen-canonical generated artifacts
 *   whose size is bounded by what they bundle, the rolldown hook dispatcher.
 *   Exits non-zero on any violation.
 */

import { getScriptLogger } from '../process/script-output.mts'
import { promises as fs, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from './debug.mts'
import { normalizePath } from './shared/paths.mts'
import { gitSync } from '../git/exec.mts'

import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

const MAX_FILE_SIZE = 2 * 1024 * 1024

// Vowen-canonical large artifacts whose size is set by what they bundle/ship,
// not by repo authoring. Matched by path SUFFIX so both a member's live copy
// (.claude/…) and the vowen template/base/universal/.claude/… mirror are covered.
const ALLOWED_LARGE_SUFFIXES: readonly string[] = [
  // Rolldown-bundled vowen hook dispatcher, its V8-snapshot variant, and the
  // excluded-hooks companion bundle, non-bundle-safe hooks, same build.
  '.claude/hooks/vowen/dist/vowen-pack.generated.cjs',
  '.claude/hooks/vowen/dist/vowen-pack.excluded.generated.cjs',
  '.claude/hooks/vowen/dist/vowen-pack.snapshot.generated.cjs',
]

export function isAllowedLargeFile(relativePath: string): boolean {
  const unix = normalizePath(relativePath)
  return ALLOWED_LARGE_SUFFIXES.some(suffix => unix.endsWith(suffix))
}

// Repo-owned exceptions (same opt-in pattern as .config/repo/lock-step-refs.json):
// exact repo-relative paths a host repo deliberately tracks above the cap
// (bench corpora whose size IS the workload, committed PGO profiles). Every
// entry must carry a non-empty reason; globs are not supported so an entry
// can never silently admit future large files.
const EXCEPTIONS_CONFIG = '.config/repo/size-cap-exceptions.json'

export async function loadSizeCapExceptions(
  rootDir: string,
): Promise<Set<string>> {
  const configPath = path.join(rootDir, EXCEPTIONS_CONFIG)
  let raw: string
  try {
    raw = await fs.readFile(configPath, 'utf8')
  } catch {
    return new Set()
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (e) {
    throw new Error(
      `${EXCEPTIONS_CONFIG} is not valid JSON: ${(e as Error).message}. ` +
        `Fix the syntax (or drop the config to run with no exceptions).`,
    )
  }
  const allow = (parsed as { allow?: unknown | undefined })?.allow
  if (!Array.isArray(allow)) {
    throw new Error(
      `${EXCEPTIONS_CONFIG} must be { "allow": [{ "path", "reason" }] } — ` +
        `saw no "allow" array. Fix the shape (or drop the config).`,
    )
  }
  const paths = new Set<string>()
  for (const entry of allow) {
    const p = (entry as { path?: unknown | undefined })?.path
    const reason = (entry as { reason?: unknown | undefined })?.reason
    if (typeof p !== 'string' || p === '' || p.includes('*')) {
      throw new Error(
        `${EXCEPTIONS_CONFIG}: every allow entry needs an exact ` +
          `repo-relative "path" (no globs) — saw ${JSON.stringify(p)}.`,
      )
    }
    if (typeof reason !== 'string' || reason.trim() === '') {
      throw new Error(
        `${EXCEPTIONS_CONFIG}: entry for ${p} is missing a non-empty ` +
          `"reason" — justify the exception or remove the entry.`,
      )
    }
    paths.add(p)
  }
  return paths
}

const SKIP_DIRS = new Set<string>([
  '.cache',
  '.git',
  '.next',
  '.nuxt',
  '.output',
  '.turbo',
  '.vercel',
  '.vscode',
  'build',
  'cmake-build',
  'cmake-build-tests',
  'coverage',
  'dist',
  'dist-app',
  // Vendored upstream trees, submodule corpora, are foreign content sized by
  // their upstreams, not this repo's tracked surface.
  'external',
  'node_modules',
  // Cargo build-output dirs: `target` is cargo's default and `out` is the
  // vowen build layout's output segment (build/<mode>/<platform-arch>/out/…,
  // also used as CARGO_TARGET_DIR). Local rust builds drop multi-hundred-MB
  // rlibs there; they are never tracked surface.
  'out',
  'pkg-node',
  'pkg-node-dev',
  'target',
  'third_party',
  'tmp',
  'upstream',
  'vendor',
])

// Whether the walk descends into a directory: excluded and hidden dirs are
// skipped, except the vowen config trees, which hold tracked authoring surface.
export function isScannableDirectory(name: string): boolean {
  if (SKIP_DIRS.has(name)) {
    return false
  }
  return (
    !name.startsWith('.') ||
    name === '.claude' ||
    name === '.config' ||
    name === '.github'
  )
}

export interface SizeViolation {
  file: string
  formattedSize: string
  size: number
}

export function formatBytes(bytes: number): string {
  if (bytes === 0) {
    return '0 B'
  }
  const k = 1024
  const sizes = ['B', 'KB', 'MB', 'GB']
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  return `${(bytes / k ** i).toFixed(2)} ${sizes[i] ?? 'B'}`
}

// The violation one file earns, or undefined when it is within the cap, is a
// vowen-canonical large artifact, or could not be stat'd.
export async function oversizeViolation(
  fullPath: string,
  rootDir: string,
): Promise<SizeViolation | undefined> {
  let size: number
  try {
    // Need the byte size, not existence.
    // oxlint-disable-next-line vowen/prefer-exists-sync -- need the byte
    size = (await fs.stat(fullPath)).size
  } catch {
    return undefined
  }
  if (size <= MAX_FILE_SIZE) {
    return undefined
  }
  const relativePath = path.relative(rootDir, fullPath)
  if (isAllowedLargeFile(relativePath)) {
    return undefined
  }
  return { file: relativePath, formattedSize: formatBytes(size), size }
}

function oversizeViolationSync(
  fullPath: string,
  rootDir: string,
): SizeViolation | undefined {
  let size: number
  try {
    // Need the byte size, not existence.
    // oxlint-disable-next-line vowen/prefer-exists-sync -- need the byte
    size = statSync(fullPath).size
  } catch {
    return undefined
  }
  if (size <= MAX_FILE_SIZE) {
    return undefined
  }
  const relativePath = path.relative(rootDir, fullPath)
  if (isAllowedLargeFile(relativePath)) {
    return undefined
  }
  return { file: relativePath, formattedSize: formatBytes(size), size }
}

function scanDirectorySync(
  dir: string,
  rootDir: string,
  violations: SizeViolation[],
): void {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    // Skip directories we can't read.
    return
  }
  // A `.git` entry below the root marks a nested checkout (submodule
  // working tree) — foreign surface sized by its upstream, never this
  // repo's tracked content. Don't descend.
  if (dir !== rootDir && entries.some(e => e.name === '.git')) {
    return
  }
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const entry = entries[i]!
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (isScannableDirectory(entry.name)) {
        scanDirectorySync(fullPath, rootDir, violations)
      }
    } else if (entry.isFile()) {
      const violation = oversizeViolationSync(fullPath, rootDir)
      if (violation) {
        violations.push(violation)
      }
    }
  }
}

export async function scanDirectory(
  dir: string,
  rootDir: string,
  violations: SizeViolation[] = [],
): Promise<SizeViolation[]> {
  scanDirectorySync(dir, rootDir, violations)
  return violations
}

// Drop violations git itself ignores (local build stragglers a commit can
// never sweep in — a stray compiled binary, a generated embed). One batch
// check-ignore call over the violation set only; fail-open (keep the
// violation) when git is unavailable.
export function filterGitIgnored(
  violations: SizeViolation[],
  rootDir: string,
): SizeViolation[] {
  if (violations.length === 0) {
    return violations
  }
  const result = gitSync(['check-ignore', '--stdin', '-z'], {
    cwd: rootDir,
    input: violations.map(v => v.file).join('\0'),
  })
  // Exit 0 = some ignored, 1 = none ignored, 128 = error (fail-open).
  if (result.status !== 0 && result.status !== 1) {
    return violations
  }
  const ignored = new Set(
    String(result.stdout ?? '')
      .split('\0')
      .filter(Boolean),
  )
  return violations.filter(v => !ignored.has(v.file))
}

export async function validateFileSizes(
  rootDir: string = REPO_ROOT,
): Promise<SizeViolation[]> {
  const exceptions = await loadSizeCapExceptions(rootDir)
  const violations = filterGitIgnored(
    (await scanDirectory(rootDir, rootDir)).filter(
      v => !exceptions.has(normalizePath(v.file)),
    ),
    rootDir,
  )
  violations.sort((a, b) => b.size - a.size)
  return violations
}

export async function main(): Promise<void> {
  const violations = await validateFileSizes()
  if (violations.length === 0) {
    debugNs('vowen:check', 'All files are within the size cap')
    return
  }
  logger.fail(`File size cap exceeded (max ${formatBytes(MAX_FILE_SIZE)})`)
  logger.log('')
  for (const violation of violations) {
    logger.log(`  ${violation.file} — ${violation.formattedSize}`)
  }
  logger.log('')
  logger.log(
    'Reduce the file, move it to external storage, or skip it from the tree.',
  )
  process.exitCode = 1
}

const SCRIPT_META: ScriptMeta = {
  describe: 'checks no tracked file exceeds the 2 MB size cap',
  help: 'Usage: node .vowen/scripts/check/tracked-files-are-within-size-cap.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
