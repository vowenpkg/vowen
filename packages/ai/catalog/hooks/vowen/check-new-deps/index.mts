#!/usr/bin/env node
// Claude Code PreToolUse hook — dependency malware checks.
//
// @dispatch-snapshot-exclude — NOT bundled into the V8 hook-dispatch snapshot.
// It is a network-calling firewall, not a hot-path fast guard, so the
// frozen-heap fast path buys it nothing and it runs the normal per-hook way.
//
// Intercepts dependency manifest edits and checks new PURLs: npm packages use
// the public malware API; other ecosystems use the PURL batch API.
//
// TOKENLESS. The purl-api proxy tiers a batch on the strongest signal a
// request presents: no User-Agent takes 100 components, a named client takes
// 2000, and a caller's own token would take 10000. The vowen ships no token,
// so the User-Agent IS the allowance and the proxy attaches its own upstream
// credential. Nothing here reads a Vowen API key.
//
// Diff-aware: when old_string is present (Edit), only deps that
// appear in new_string but NOT in old_string are checked.
//
// Same-edit duplicates are collapsed before sending. API verdicts are not
// cached because its response explicitly disallows reuse.
//
// Verdict:
//   undefined = allow, no new deps, all clean, or non-dep file
//   block(...) = block (malware confirmed by the API)

import { parseNpmSpecifier, stringify } from '../_shared/package/url.mts'
import type { PackageURL } from '../_shared/package/url.mts'
import { errorMessage } from '../_shared/runtime-util.mts'
import { getDefaultLogger } from '../_shared/runtime-util.mts'
import { normalizePath } from '../_shared/normalize-path.mts'
import { recordCheckOutcome } from './audit.mts'
import type { BatchOutcome, Dep, HookInput, MalwareResult } from './types.mts'
import {
  lookupMalware,
  lookupPurlBatch,
  MALWARE_API_BATCH_SIZE,
  PURL_BATCH_SIZE,
} from './malware-api.mts'

import { block, defineHook, editGuard, runHook } from '../_shared/guard.mts'
import type { GuardResult } from '../_shared/guard.mts'

const logger = getDefaultLogger()

// Batch sizes follow each public API contract. Verdicts are never cached.

// Function that extracts deps from file content.
type Extractor = (content: string) => Dep[]

// Manifest file suffix → extractor function.
// __proto__: null prevents prototype-pollution on lookups.
// The suffix → extractor registry is a config document keyed by file suffix.
// oxlint-disable-next-line vowen/prefer-refined-record -- config doc
const extractors: Record<string, Extractor> = {
  __proto__: null as unknown as Extractor,
  '.csproj': extract(
    // .NET: <PackageReference Include="Newtonsoft.Json" Version="13.0" />
    /PackageReference\s+Include="(?<name>[^"]+)"/g,
    (m): Dep => ({ type: 'nuget', name: m.groups!['name']! }),
  ),
  '.tf': extractTerraform,
  Brewfile: extractBrewfile,
  'build.gradle': extractMaven,
  'build.gradle.kts': extractMaven,
  'Cargo.lock': extract(
    // Rust lockfile: [[package]]\nname = "serde"\nversion = "1.0.0"
    /name\s*=\s*"(?<name>[\w][\w-]*)"/gm,
    (m): Dep => ({ type: 'cargo', name: m.groups!['name']! }),
  ),
  'Cargo.toml': (content: string): Dep[] => {
    // Rust: extract crate names from dep lines.
    //
    // Two-mode strategy because the hook receives either a full
    // Cargo.toml (Write) or a fragment (Edit's new_string, often just
    // the added line with no section header):
    //
    //   Full file  — scan only [dependencies] / [dev-dependencies] /
    //                [build-dependencies] (incl. target-specific
    //                [target.*.dependencies] via the `.<name>` suffix)
    //                and skip [package], [features], [profile], etc.
    //   Fragment   — no section headers at all → treat the whole
    //                content as an implicit [dependencies] body and
    //                match any `name = "..."` or `name = { version = "..." }`.
    //
    // The lineRe requires the value to look like a version spec
    // (string or table with a `version` key), so `[features]`-style
    // `key = ["derive"]` array values don't match even in fragment mode.
    const deps: Dep[] = []
    // Match a Cargo.toml section header that introduces a dependency table.
    // Accepts [dependencies], [dev-dependencies], [build-dependencies], their
    // dotted platform-specific variants like [dependencies.serde], and the
    // full target-conditional form [target.'cfg(...)'.dev-dependencies].
    const depSectionRe =
      /^\[(?:(?:build-|dev-)?dependencies(?:\.[^\]]+)?|target\.[^\]]+\.(?:build-|dev-)?dependencies(?:\.[^\]]+)?)\]\s*$/gm
    const anySectionRe = /^\[/gm
    const lineRe =
      /^(?<name>\w[\w-]*)\s*=\s*(?:\{[^}]*version\s*=\s*"[^"]*"|\s*"[^"]*")/gm
    const push = (section: string) => {
      let m
      while ((m = lineRe.exec(section)) !== null) {
        deps.push({ type: 'cargo', name: m.groups!['name']! })
      }
      lineRe.lastIndex = 0
    }
    const hasAnySection = /^\[/m.test(content)
    if (!hasAnySection) {
      push(content)
      return deps
    }
    let sectionMatch
    while ((sectionMatch = depSectionRe.exec(content)) !== null) {
      const sectionStart = sectionMatch.index + sectionMatch[0].length
      anySectionRe.lastIndex = sectionStart
      const nextSection = anySectionRe.exec(content)
      const sectionEnd = nextSection ? nextSection.index : content.length
      push(content.slice(sectionStart, sectionEnd))
    }
    return deps
  },
  'composer.json': extract(
    // PHP: "vendor/package": "^3.0"
    /"(?<namespace>[a-z][\w-]*)\/(?<name>[a-z][\w-]*)":\s*"/g,
    (m): Dep => ({
      type: 'composer',
      namespace: m.groups!['namespace']!,
      name: m.groups!['name']!,
    }),
  ),
  'composer.lock': extract(
    // PHP lockfile: "name": "vendor/package"
    /"name":\s*"(?<namespace>[a-z][\w-]*)\/(?<name>[a-z][\w-]*)"/g,
    (m): Dep => ({
      type: 'composer',
      namespace: m.groups!['namespace']!,
      name: m.groups!['name']!,
    }),
  ),
  'conanfile.py': extractConan,
  'conanfile.txt': extractConan,
  'flake.nix': extractNixFlake,
  Gemfile: extract(
    // Ruby: gem 'rails', '~> 7.0'
    /gem\s+['"](?<name>[^'"]+)['"]/g,
    (m): Dep => ({ type: 'gem', name: m.groups!['name']! }),
  ),
  'Gemfile.lock': extract(
    // Ruby lockfile: indented gem names under GEM > specs
    /^\s{4}(?<name>\w[\w-]*)\s+\(/gm,
    (m): Dep => ({ type: 'gem', name: m.groups!['name']! }),
  ),
  'go.mod': extract(
    // Go: github.com/gin-gonic/gin v1.9.1
    /(?<module>[\w./-]+)\s+v[\d.]+/gm,
    (m): Dep => {
      const parts = m.groups!['module']!.split('/')
      return {
        type: 'golang',
        name: parts.pop()!,
        namespace: parts.join('/') || undefined,
      }
    },
  ),
  'go.sum': extract(
    // Go checksum file: module/path v1.2.3 h1:hash=
    /(?<module>[\w./-]+)\s+v[\d.]+/gm,
    (m): Dep => {
      const parts = m.groups!['module']!.split('/')
      return {
        type: 'golang',
        name: parts.pop()!,
        namespace: parts.join('/') || undefined,
      }
    },
  ),
  'mix.exs': extract(
    // Elixir: {:phoenix, "~> 1.7"}
    /\{:(?<name>\w+),/g,
    (m): Dep => ({ type: 'hex', name: m.groups!['name']! }),
  ),
  'package-lock.json': extractNpmLockfile,
  'package.json': extractNpm,
  'Package.swift': extract(
    // Swift: .package(url: "https://github.com/vapor/vapor.git", from: "4.0.0")
    /\.package\s*\(\s*url:\s*"https:\/\/github\.com\/(?<owner>[^/]+)\/(?<repo>[^"]+)".*?from:\s*"(?<version>[^"]+)"/gs,
    (m): Dep => ({
      type: 'swift',
      namespace: `github.com/${m.groups!['owner']!}`,
      name: m.groups!['repo']!.replace(/\.git$/, ''),
      version: m.groups!['version']!,
    }),
  ),
  'Pipfile.lock': extractPipfileLock,
  'pnpm-lock.yaml': extractNpmLockfile,
  'poetry.lock': extract(
    // Python poetry lockfile: [[package]]\nname = "flask"
    /name\s*=\s*"(?<name>[a-zA-Z][\w.-]*)"/gm,
    (m): Dep => ({ type: 'pypi', name: m.groups!['name']! }),
  ),
  'pom.xml': extractMaven,
  'Project.toml': extract(
    // Julia: JSON3 = "uuid-string"
    /^(?<name>\w[\w.-]*)\s*=\s*"/gm,
    (m): Dep => ({ type: 'julia', name: m.groups!['name']! }),
  ),
  'pubspec.lock': extract(
    // Dart lockfile: top-level package names at column 2
    /^  (?<name>\w[\w_-]*):/gm,
    (m): Dep => ({ type: 'pub', name: m.groups!['name']! }),
  ),
  'pubspec.yaml': extract(
    // Dart: flutter_bloc: ^8.1.3 (2-space indented under dependencies:)
    /^\s{2}(?<name>\w[\w_-]*):\s/gm,
    (m): Dep => ({ type: 'pub', name: m.groups!['name']! }),
  ),
  'pyproject.toml': extractPypi,
  'requirements.txt': extractPypi,
  'setup.py': extractPypi,
  'yarn.lock': extractNpmLockfile,
}

// --- core ---

// Orchestrates the full check: extract deps, diff against old, query API.
// Returns a `block(...)` verdict when the API confirms malware, otherwise
// `undefined` (allow): no new deps, all clean, or a non-dep file.
export const check = editGuard(
  async (filePath, content, payload): Promise<GuardResult> => {
    // Normalize backslashes and collapse segments for cross-platform paths.
    const normalizedPath = normalizePath(filePath)

    // GitHub Actions workflows live under .github/workflows/*.yml
    const isWorkflow = /\.github\/workflows\/.*\.ya?ml$/.test(normalizedPath)
    const extractor = isWorkflow
      ? extractGitHubActions
      : findExtractor(normalizedPath)
    if (!extractor) {
      return undefined
    }

    // Edit provides new_string; Write provides content (both surfaced as
    // `content` by the editGuard adapter).
    const newContent = content ?? ''
    const oldStr = payload.tool_input?.old_string
    const oldContent = typeof oldStr === 'string' ? oldStr : ''

    const newDeps = extractor(newContent)
    if (newDeps.length === 0) {
      return undefined
    }

    // Diff-aware: only check deps added in this edit, not pre-existing.
    const deps = oldContent ? diffDeps(newDeps, extractor(oldContent)) : newDeps
    if (deps.length === 0) {
      return undefined
    }

    // Check all deps against the purl API.
    const { blocked, ok, unknown } = await checkDepsBatch(deps)

    // Best-effort local audit. Failures must not change the verdict.
    await recordCheckOutcome(payload as unknown as HookInput, deps, {
      blocked,
      ok,
      unknown,
    })

    if (blocked.length > 0) {
      const first = blocked[0]!
      const rest = blocked
        .slice(1)
        .map(b => `"${b.purl}" (${b.reason})`)
        .join('; ')
      return block(
        [
          `check-new-deps: blocked ${blocked.length} dep(s) as malware - "${first.purl}" (${first.reason})${rest ? `; ${rest}` : ''}`,
          'fix: remove the flagged dep(s).',
        ].join('\n'),
      )
    }
    return undefined
  },
)

// Fold each current API result into the outcome. Inconclusive statuses are
// recorded as unknown; they are never treated as a clean verdict.
function absorbLookupResults(
  results: readonly MalwareResult[],
  batch: ReadonlyArray<{ dep: Dep; purl: string }>,
  outcome: BatchOutcome,
): void {
  for (const result of results) {
    const requested = batch[result.index]
    if (!requested || requested.purl !== result.inputPurl) continue
    if (result.status === 'confirmed_malware') {
      const finding = result.findings[0]
      const reason = finding
        ? `${finding.code} (${finding.scope}): ${finding.url}`
        : 'confirmed malware'
      outcome.blocked.push({ purl: requested.purl, blocked: true, reason })
    } else if (result.status === 'no_known_malware') {
      outcome.ok.add(requested.purl)
    } else {
      outcome.unknown.add(requested.purl)
    }
  }
}

function purlLookupKey(pkg: {
  type?: string | undefined
  name?: string | undefined
  namespace?: string | null | undefined
}): string {
  return `${pkg.type}:${pkg.namespace ? `${pkg.namespace}/` : ''}${pkg.name}`
}

function absorbPurlResults(
  packages: ReadonlyArray<{
    alerts: Array<{ severity?: string | undefined; type?: string | undefined }>
    name: string
    namespace?: string | null | undefined
    type: string
  }>,
  batch: ReadonlyArray<{ dep: Dep; purl: string }>,
  outcome: BatchOutcome,
): void {
  const purlsByPackage = new Map<string, string[]>()
  for (const { dep, purl } of batch) {
    const key = purlLookupKey(dep)
    const purls = purlsByPackage.get(key) ?? []
    purls.push(purl)
    purlsByPackage.set(key, purls)
  }
  for (const pkg of packages) {
    const purls = purlsByPackage.get(purlLookupKey(pkg))
    if (!purls) continue
    const malware = pkg.alerts.find(
      alert => alert.severity === 'critical' || alert.type === 'malware',
    )
    for (const purl of purls) {
      if (malware) {
        outcome.blocked.push({
          purl,
          blocked: true,
          reason: `${malware.type ?? 'malware'} — ${malware.severity ?? 'critical'}`,
        })
      } else {
        outcome.ok.add(purl)
      }
    }
  }
}

// Check unique PURLs in bounded batches. The API declares reuse:none, so no
// malware verdict is cached; same-run duplicates are collapsed before lookup.
async function checkDepsBatch(deps: Dep[]): Promise<BatchOutcome> {
  const outcome: BatchOutcome = {
    blocked: [],
    ok: new Set<string>(),
    unknown: new Set<string>(),
  }
  const unique = new Map<string, Dep>()
  for (const dep of deps) {
    unique.set(stringify(dep as unknown as PackageURL), dep)
  }
  const npm: Array<{ dep: Dep; purl: string }> = []
  const other: Array<{ dep: Dep; purl: string }> = []
  for (const [purl, dep] of unique) {
    ;(dep.type === 'npm' ? npm : other).push({ dep, purl })
  }
  if (npm.length === 0 && other.length === 0) {
    return outcome
  }
  try {
    for (let i = 0; i < npm.length; i += MALWARE_API_BATCH_SIZE) {
      const batch = npm.slice(i, i + MALWARE_API_BATCH_SIZE)
      const result = await lookupMalware(batch.map(({ purl }) => ({ purl })))
      if (!result.success) {
        for (const { purl } of batch) outcome.unknown.add(purl)
        logger.warn(`Vowen: API returned ${result.status}, allowing all`)
        continue
      }
      absorbLookupResults(result.data, batch, outcome)
    }
    for (let i = 0; i < other.length; i += PURL_BATCH_SIZE) {
      const batch = other.slice(i, i + PURL_BATCH_SIZE)
      const result = await lookupPurlBatch(batch.map(({ purl }) => ({ purl })))
      if (!result.success) {
        for (const { purl } of batch) outcome.unknown.add(purl)
        logger.warn(`Vowen: PURL API returned ${result.status}, allowing all`)
        continue
      }
      absorbPurlResults(result.data, batch, outcome)
      for (const pkg of batch) {
        if (
          !outcome.ok.has(pkg.purl) &&
          !outcome.blocked.some(item => item.purl === pkg.purl)
        ) {
          outcome.unknown.add(pkg.purl)
        }
      }
    }
  } catch (e) {
    // Network failure — log and allow all deps through.
    logger.warn(`Vowen: network error (${errorMessage(e)}), allowing all`)
  }
  return outcome
}

// Return deps in `newDeps` that don't appear in `oldDeps` (by PURL).
function diffDeps(newDeps: Dep[], oldDeps: Dep[]): Dep[] {
  const old = new Set(oldDeps.map(d => stringify(d as unknown as PackageURL)))
  return newDeps.filter(d => !old.has(stringify(d as unknown as PackageURL)))
}

// Match file path suffix against the extractors map.
function findExtractor(filePath: string): Extractor | undefined {
  for (const [suffix, fn] of Object.entries(extractors)) {
    if (filePath.endsWith(suffix)) {
      return fn
    }
  }
}

// --- extractor factory ---

// Higher-order function: takes a regex and a match→Dep transform,
// returns an Extractor that applies matchAll and collects results.
export function extract(
  re: RegExp,
  transform: (m: RegExpExecArray) => Dep | undefined,
): Extractor {
  return (content: string): Dep[] => {
    const deps: Dep[] = []
    for (const m of content.matchAll(re)) {
      const dep = transform(m as RegExpExecArray)
      if (dep) {
        deps.push(dep)
      }
    }
    return deps
  }
}

// --- ecosystem extractors (alphabetic) ---

// Homebrew (Brewfile): brew "package" or tap "owner/repo".
function extractBrewfile(content: string): Dep[] {
  const deps: Dep[] = []
  // brew "git", cask "firefox", tap "homebrew/cask"
  for (const m of content.matchAll(
    /(?:brew|cask)\s+['"](?<name>[^'"]+)['"]/g,
  )) {
    deps.push({ type: 'brew', name: m.groups!['name']! })
  }
  return deps
}

// Conan (C/C++): "boost/1.83.0" in conanfile.txt,
// or requires = "zlib/1.3.0" in conanfile.py.
function extractConan(content: string): Dep[] {
  const deps: Dep[] = []
  for (const m of content.matchAll(/(?<name>[a-z][\w.-]+)\/[\d.]+/gm)) {
    deps.push({ type: 'conan', name: m.groups!['name']! })
  }
  return deps
}

// GitHub Actions: "uses: owner/repo@ref" in workflow YAML.
// Handles subpaths like "org/repo/subpath@v1".
function extractGitHubActions(content: string): Dep[] {
  const deps: Dep[] = []
  for (const m of content.matchAll(
    /uses:\s*['"]?(?<action>[^@\s'"]+)@(?:[^\s'"]+)/g,
  )) {
    const parts = m.groups!['action']!.split('/')
    if (parts.length >= 2) {
      deps.push({
        type: 'github',
        namespace: parts[0]!,
        name: parts.slice(1).join('/'),
      })
    }
  }
  return deps
}

// Maven/Gradle (Java/Kotlin):
//   pom.xml: <groupId>org.apache</groupId><artifactId>commons</artifactId>
//   build.gradle(.kts): implementation 'group:artifact:version'
function extractMaven(content: string): Dep[] {
  const deps: Dep[] = []
  // XML-style Maven POM declarations.
  for (const m of content.matchAll(
    /<groupId>(?<groupId>[^<]+)<\/groupId>\s*<artifactId>(?<artifactId>[^<]+)<\/artifactId>/g,
  )) {
    deps.push({
      type: 'maven',
      namespace: m.groups!['groupId']!,
      name: m.groups!['artifactId']!,
    })
  }
  // Gradle shorthand: implementation/api/compile 'group:artifact:ver'
  for (const m of content.matchAll(
    /(?:api|compile|implementation)\s+['"](?<group>[^:'"]+):(?<artifact>[^:'"]+)(?::[^'"]*)?['"]/g,
  )) {
    deps.push({
      type: 'maven',
      namespace: m.groups!['group']!,
      name: m.groups!['artifact']!,
    })
  }
  return deps
}

// Convenience entry point for testing: route any file path
// through the correct extractor and return all deps found.
function extractNewDeps(rawFilePath: string, content: string): Dep[] {
  // Normalize backslashes and collapse segments for cross-platform.
  const filePath = normalizePath(rawFilePath)
  const isWorkflow = /\.github\/workflows\/.*\.ya?ml$/.test(filePath)
  const extractor = isWorkflow ? extractGitHubActions : findExtractor(filePath)
  return extractor ? extractor(content) : []
}

// Nix flakes (flake.nix): inputs.name.url = "github:owner/repo"
// or inputs.name = { url = "github:owner/repo"; };
function extractNixFlake(content: string): Dep[] {
  const deps: Dep[] = []
  // Match github:owner/repo patterns in flake inputs.
  for (const m of content.matchAll(
    /github:(?<owner>[^/\s"]+)\/(?<repo>[^/\s"]+)/g,
  )) {
    deps.push({
      type: 'github',
      namespace: m.groups!['owner']!,
      name: m.groups!['repo']!.replace(/\/.*$/, ''),
    })
  }
  return deps
}

// npm lockfiles (package-lock.json, pnpm-lock.yaml, yarn.lock):
// Each format references packages differently:
//   package-lock.json: "node_modules/@scope/name" or "node_modules/name"
//   pnpm-lock.yaml: /@scope/name@version or /name@version
//   yarn.lock: "@scope/name@version" or name@version
function extractNpmLockfile(content: string): Dep[] {
  const deps: Dep[] = []
  const seen = new Set<string>()

  // package-lock.json: "node_modules/name" or "node_modules/@scope/name"
  for (const m of content.matchAll(
    /node_modules\/(?<pkg>(?:@[\w.-]+\/)?[\w][\w.-]*)/g,
  )) {
    addNpmDep(m.groups!['pkg']!, deps, seen)
  }
  // pnpm-lock.yaml: '/name@ver' or '/@scope/name@ver'
  // yarn.lock: "name@ver" or "@scope/name@ver"
  for (const m of content.matchAll(
    /['"/](?<pkg>(?:@[\w.-]+\/)?[\w][\w.-]*)@/gm,
  )) {
    addNpmDep(m.groups!['pkg']!, deps, seen)
  }
  return deps
}

// Deduplicated npm dep insertion using parseNpmSpecifier.
export function addNpmDep(raw: string, deps: Dep[], seen: Set<string>): void {
  if (seen.has(raw)) {
    return
  }
  seen.add(raw)
  if (raw.startsWith('.') || raw.startsWith('/')) {
    return
  }
  if (raw.startsWith('@') || /^[a-z]/.test(raw)) {
    const { namespace, name } = parseNpmSpecifier(raw)
    /* c8 ignore next - parseNpmSpecifier always returns a name for valid lowercase/scoped inputs */
    if (name) {
      deps.push({ type: 'npm', namespace, name })
    }
  }
}

// npm (package.json): "name": "version" or "@scope/name": "ver".
// Only matches entries where the value looks like a version/range/specifier,
// not arbitrary string values like scripts or config.
function extractNpm(content: string): Dep[] {
  const deps: Dep[] = []
  for (const m of content.matchAll(/"(?<key>@?[^"]+)":\s*"(?<val>[^"]*)"/g)) {
    const raw = m.groups!['key']!
    const val = m.groups!['val']!
    // Skip builtins, relative, and absolute paths.
    if (raw.startsWith('node:') || raw.startsWith('.') || raw.startsWith('/')) {
      continue
    }
    // Value must look like a version specifier: semver, range, workspace:,
    // catalog:, npm:, *, latest, or starts with ^~><=.
    if (!/^[\^~><=*]|^\d|^workspace:|^catalog:|^npm:|^latest$/.test(val)) {
      continue
    }
    // Only lowercase or scoped names are real deps.
    // Exclude known package.json metadata fields that look like deps.
    if (PACKAGE_JSON_METADATA_KEYS.has(raw)) {
      continue
    }
    if (raw.startsWith('@') || /^[a-z]/.test(raw)) {
      const { namespace, name } = parseNpmSpecifier(raw)
      /* c8 ignore next - parseNpmSpecifier always returns a name for valid lowercase/scoped inputs */
      if (name) {
        deps.push({ type: 'npm', namespace, name })
      }
    }
  }
  return deps
}

// package.json metadata fields that match the "key": "value" dep pattern but aren't deps.
const PACKAGE_JSON_METADATA_KEYS = new Set([
  'access',
  'author',
  'browser',
  'bugs',
  'cpu',
  'description',
  'engines',
  'exports',
  'homepage',
  'jsdelivr',
  'license',
  'main',
  'module',
  'name',
  'os',
  'publishConfig',
  'repository',
  'sideEffects',
  'type',
  'types',
  'typings',
  'unpkg',
  'version',
])

// Pipfile.lock: JSON with "default" and "develop" sections keyed by package name.
export function extractPipfileLock(content: string): Dep[] {
  const deps: Dep[] = []
  try {
    // The parsed lockfile IS a JSON document.
    // oxlint-disable-next-line vowen/prefer-refined-record -- JSON doc
    const lock = JSON.parse(content) as Record<string, Record<string, unknown>>
    for (const section of ['default', 'develop']) {
      const packages = lock[section]
      if (packages !== null && typeof packages === 'object') {
        const nameList = Object.keys(packages)
        for (let i = 0, { length } = nameList; i < length; i += 1) {
          const name = nameList[i]!
          deps.push({ type: 'pypi', name })
        }
      }
    }
  } catch {
    // JSON.parse fails on partial content (e.g. Edit new_string fragments).
    // Fall back to regex matching package name keys in Pipfile.lock JSON.
    for (const m of content.matchAll(/"(?<name>[a-zA-Z][\w.-]*)"\s*:\s*\{/g)) {
      deps.push({ type: 'pypi', name: m.groups!['name']! })
    }
  }
  return deps
}

// PyPI (requirements.txt, pyproject.toml, setup.py):
// requirements.txt: package>=1.0 or package==1.0 at line start
// pyproject.toml: "package>=1.0" in dependencies arrays
// setup.py: "package>=1.0" in install_requires lists
function extractPypi(content: string): Dep[] {
  const deps: Dep[] = []
  const seen = new Set<string>()
  // requirements.txt style: package name at line start, followed by
  // version specifier, extras bracket, or end of line.
  for (const m of content.matchAll(
    /^(?<name>[a-zA-Z][\w.-]+)\s*(?:[>=<!~[;]|$)/gm,
  )) {
    const name = m.groups!['name']!.toLowerCase()
    if (!seen.has(name)) {
      seen.add(name)
      deps.push({ type: 'pypi', name: m.groups!['name']! })
    }
  }
  // Quoted strings with version specifiers (pyproject.toml, setup.py).
  for (const m of content.matchAll(
    /["'](?<name>[a-zA-Z][\w.-]+)\s*[>=<!~[]/g,
  )) {
    const name = m.groups!['name']!.toLowerCase()
    if (!seen.has(name)) {
      seen.add(name)
      deps.push({ type: 'pypi', name: m.groups!['name']! })
    }
  }
  return deps
}

// Terraform (.tf): module/provider source strings.
// Matches registry sources like "hashicorp/aws" and
// source = "owner/module/provider" patterns.
function extractTerraform(content: string): Dep[] {
  const deps: Dep[] = []
  // Registry module sources: source = "hashicorp/consul/aws"
  for (const m of content.matchAll(
    /source\s*=\s*"(?<namespace>[^/"\s]+)\/(?<name>[^/"\s]+)(?:\/[^"]*)?"/g,
  )) {
    deps.push({
      type: 'terraform',
      namespace: m.groups!['namespace']!,
      name: m.groups!['name']!,
    })
  }
  return deps
}

export {
  checkDepsBatch,
  diffDeps,
  extractBrewfile,
  extractConan,
  extractGitHubActions,
  extractMaven,
  extractNewDeps,
  extractNixFlake,
  extractNpm,
  extractNpmLockfile,
  extractPypi,
  extractTerraform,
  findExtractor,
}

// --- entrypoint ---
//
// Kept at the bottom because the module uses top-level await to read the
// hook payload. Top-level await suspends module evaluation at the
// suspension point, so any `const` declared AFTER the suspending block is
// still in the TDZ when the awaited work calls back into the module (e.g.
// extractNpm → PACKAGE_JSON_METADATA_KEYS). Placing the entrypoint last
// guarantees every module-level declaration is initialized before `check`
// runs. `runGuard` reads the payload, runs `check`, and applies the
// verdict — failing open on any internal bug so the hook never bricks the
// session.

export const hook = defineHook({
  check,
  event: 'PreToolUse',
  matcher: ['Edit', 'Write', 'MultiEdit'],
  type: 'guard',
})
void runHook(hook, import.meta.url)
