#!/usr/bin/env node
/**
 * Check npm artifact names, payload kinds, and canonical platform targets.
 */

import { errorMessage } from './shared/utils.mts'
import { parseNpmArtifactReference } from '../naming/artifact.mts'
import type { ArtifactKind } from '../naming/artifact.mts'
import { getScriptLogger } from '../process/script-output.mts'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import {
  napiTargetEngineFields,
  parseNapiTargetSegment,
} from '../util/napi-targets.mts'
import type { NapiNativeTarget } from '../util/napi-targets.mts'
import {
  parseTripletSegment,
  tripletEngineFields,
} from '../util/pack-app-triplets.mts'
import type { PackAppTriplet } from '../util/pack-app-triplets.mts'
import { gitSync } from '../git/exec.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

export type DotTarget = Exclude<ArtifactKind, 'bundle'>

export interface DomainFinding {
  readonly fix: string
  readonly relPath: string
  readonly saw: string
}

export interface DottedTail {
  readonly target: DotTarget
  /**
   * The platform tail after the target token, `''` when the target carries no
   * platform (a `.wasm` artifact, or a base/family package like `@pnpm/exe`).
   */
  readonly tail: string
}

interface EngineFields {
  readonly os: readonly string[]
  readonly cpu: readonly string[]
}

interface ManifestShape {
  bin?: unknown | undefined
  cpu?: unknown | undefined
  files?: unknown | undefined
  libc?: unknown | undefined
  main?: unknown | undefined
  name?: unknown | undefined
  os?: unknown | undefined
  private?: unknown | undefined
}

function hasSkippedManifestSegment(relPath: string): boolean {
  const segments = relPath.split('/')
  for (let i = 0, { length } = segments; i < length; i += 1) {
    const seg = segments[i]!
    if (seg === 'node_modules' || seg === 'upstream' || seg.startsWith('.')) {
      return true
    }
  }
  return false
}

function collectGitManifestPaths(repoRoot: string): string[] | undefined {
  if (!existsSync(path.join(repoRoot, '.git'))) {
    return undefined
  }
  const listed = gitSync(
    [
      'ls-files',
      '-z',
      '--cached',
      '--others',
      '--exclude-standard',
      '--',
      'packages/**/package.json',
    ],
    { cwd: repoRoot },
  )
  if (listed.status !== 0) {
    return undefined
  }
  const stdout =
    typeof listed.stdout === 'string' ? listed.stdout : String(listed.stdout)
  const raw = stdout.split('\0')
  const results: string[] = []
  for (let i = 0, { length } = raw; i < length; i += 1) {
    const rel = raw[i]!
    if (!rel || hasSkippedManifestSegment(rel)) {
      continue
    }
    const abs = path.join(repoRoot, rel)
    if (existsSync(abs)) {
      results.push(abs)
    }
  }
  return results
}

/**
 * Walk `packages/` for package.json manifests (skipping node_modules and dot
 * dirs). Repos without a packages/ tree contribute nothing — the check
 * no-ops.
 */
export function collectManifestPaths(repoRoot: string): string[] {
  const results: string[] = []
  const root = path.join(repoRoot, 'packages')
  if (!existsSync(root)) {
    return results
  }
  const fromGit = collectGitManifestPaths(repoRoot)
  if (fromGit !== undefined) {
    return fromGit
  }
  const stack = [root]
  while (stack.length > 0) {
    const dir = stack.pop()!
    // Dirent types, no stat call: a dangling symlink under packages/ (a
    // stale build-output link) would crash a follow-the-link statSync with
    // ENOENT; dirents classify it as a symlink and it falls through both
    // branches harmlessly.
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (
        entry.name === 'node_modules' ||
        entry.name === 'upstream' ||
        entry.name.startsWith('.')
      ) {
        continue
      }
      if (entry.isDirectory()) {
        stack.push(path.join(dir, entry.name))
      } else if (entry.name === 'package.json' && entry.isFile()) {
        results.push(path.join(dir, entry.name))
      }
    }
  }
  return results
}

function stringsOf(value: unknown): string[] {
  if (typeof value === 'string') {
    return [value]
  }
  if (Array.isArray(value)) {
    return value.filter(v => typeof v === 'string')
  }
  if (value !== null && typeof value === 'object') {
    return Object.values(value).filter(v => typeof v === 'string') as string[]
  }
  return []
}

/**
 * Classify a manifest into a naming domain by its payload shape.
 * `bin` field → 'cli'; a `.node` payload in main/files → 'napi';
 * anything else → undefined, not a platform tail, out of scope.
 */
export function classifyDomain(m: ManifestShape): 'cli' | 'napi' | undefined {
  if (m.bin !== undefined && stringsOf(m.bin).length > 0) {
    return 'cli'
  }
  const payloadRefs = [...stringsOf(m.main), ...stringsOf(m.files)]
  if (payloadRefs.some(p => p.endsWith('.node'))) {
    return 'napi'
  }
  return undefined
}

export function parseDottedTarget(name: string): DottedTail | undefined {
  const reference = parseNpmArtifactReference(name)
  if (!reference) {
    return undefined
  }
  if (reference.subpath || reference.identity.kind === 'bundle') {
    throw new Error(
      'An npm package name cannot contain an entry subpath or name a toolchain bundle',
    )
  }
  return {
    target: reference.identity.kind,
    tail: reference.identity.platform ?? '',
  }
}

function fieldMatches(actual: unknown, expected: readonly string[]): boolean {
  const got = stringsOf(actual)
  return got.length === expected.length && expected.every(e => got.includes(e))
}

function pushEngineFindings(
  findings: DomainFinding[],
  relPath: string,
  m: ManifestShape,
  want: EngineFields,
  label: string,
): void {
  if (m.os !== undefined && !fieldMatches(m.os, want.os)) {
    findings.push({
      fix: `set "os": ${JSON.stringify(want.os)}`,
      relPath,
      saw: `os field ${JSON.stringify(stringsOf(m.os))} disagrees with ${label}`,
    })
  }
  if (m.cpu !== undefined && !fieldMatches(m.cpu, want.cpu)) {
    findings.push({
      fix: `set "cpu": ${JSON.stringify(want.cpu)}`,
      relPath,
      saw: `cpu field ${JSON.stringify(stringsOf(m.cpu))} disagrees with ${label}`,
    })
  }
}

/**
 * Validate a dot-named per-platform tail, target read from the name. The
 * platform tail must match the target's canonical grammar and the payload must
 * agree with the target.
 */
function checkDottedTail(
  relPath: string,
  m: ManifestShape,
  name: string,
  dotted: DottedTail,
): DomainFinding[] {
  const { tail, target } = dotted
  const findings: DomainFinding[] = []
  const payloadDomain = classifyDomain(m)

  if (target === 'wasm') {
    if (payloadDomain === 'cli') {
      findings.push({
        fix: 'ship the wasm binary, not a bin/ executable',
        relPath,
        saw: `.wasm target "${name}" ships a bin payload`,
      })
    } else if (payloadDomain === 'napi') {
      findings.push({
        fix: 'ship the wasm binary, not a .node addon',
        relPath,
        saw: `.wasm target "${name}" ships a .node payload`,
      })
    }
    return findings
  }

  // node/exe with no platform tail is a base/family package (e.g. `@pnpm/exe`,
  // `acorn.rs.node` family loader), not a per-platform tail — out of scope.
  if (tail === '') {
    return findings
  }

  if (target === 'node') {
    if (payloadDomain === 'cli') {
      findings.push({
        fix: 'a .node target ships a <name>.node addon, not a bin/ executable',
        relPath,
        saw: `.node target "${name}" ships a bin payload`,
      })
    }
    if (tail !== 'wasm32-wasi') {
      pushEngineFindings(
        findings,
        relPath,
        m,
        napiTargetEngineFields(tail as NapiNativeTarget),
        `napi target ${tail}`,
      )
    }
    return findings
  }

  // target === 'exe'
  if (payloadDomain === 'napi') {
    findings.push({
      fix: 'an .exe target ships a bin/ executable, not a .node addon',
      relPath,
      saw: `.exe target "${name}" ships a .node payload`,
    })
  }
  pushEngineFindings(
    findings,
    relPath,
    m,
    tripletEngineFields(tail as PackAppTriplet),
    `triplet ${tail}`,
  )
  return findings
}

/**
 * Validate a legacy, hyphen-only, no-dot, per-platform tail — domain derived
 * from the payload shape, platform parsed off the trailing `-<segment>`.
 */
function checkLegacyTail(
  relPath: string,
  m: ManifestShape,
  name: string,
): DomainFinding[] {
  const domain = classifyDomain(m)
  if (domain === undefined) {
    return []
  }
  const packApp = parseTripletSegment(name)
  const napi = parseNapiTargetSegment(name)
  // Not suffixed with any platform identifier → not a per-platform tail.
  if (packApp === undefined && napi === undefined) {
    return []
  }

  const findings: DomainFinding[] = []
  if (domain === 'cli') {
    if (packApp === undefined) {
      findings.push({
        fix: 'rename the tail to end in a pack-app triplet (glibc unsuffixed, no -gnu/-msvc), e.g. linux-x64, win32-arm64',
        relPath,
        saw: `executable tail "${name}" carries a napi-domain suffix "${napi}" — binaries follow pnpm pack-app naming`,
      })
    } else {
      pushEngineFindings(
        findings,
        relPath,
        m,
        tripletEngineFields(packApp),
        `triplet ${packApp}`,
      )
    }
    return findings
  }

  // napi domain.
  if (napi === undefined || napi === 'wasm32-wasi') {
    if (napi === undefined) {
      findings.push({
        fix: 'rename the tail to end in a napi-rs target (-gnu/-musl/-msvc explicit, darwin bare), e.g. linux-x64-gnu, win32-x64-msvc',
        relPath,
        saw: `.node tail "${name}" carries a pack-app (binary-domain) suffix "${packApp}" — abi/napi follows napi-rs naming`,
      })
    }
    return findings
  }
  pushEngineFindings(
    findings,
    relPath,
    m,
    napiTargetEngineFields(napi as NapiNativeTarget),
    `napi target ${napi}`,
  )
  return findings
}

/**
 * Validate one manifest against its naming domain. Returns findings (empty =
 * conformant or out of scope). Dotted names (a `.node`/`.wasm`/`.exe` target
 * segment) classify by target token; legacy hyphen-only names classify by
 * payload.
 */
export function checkManifest(
  relPath: string,
  m: ManifestShape,
): DomainFinding[] {
  const name = typeof m.name === 'string' ? m.name : ''
  if (!name) {
    return []
  }
  try {
    const dotted = parseDottedTarget(name)
    if (dotted !== undefined) {
      return checkDottedTail(relPath, m, name, dotted)
    }
  } catch (error) {
    return [
      {
        relPath,
        saw: errorMessage(error) ?? 'Invalid artifact identity',
        fix: 'Use name[.language].kind[.platform], with dots between axes: .exe uses a pack-app triplet; .node uses a napi-rs target; .wasm is platformless.',
      },
    ]
  }
  const findings = checkLegacyTail(relPath, m, name)
  if (
    findings.length === 0 &&
    classifyDomain(m) &&
    (parseTripletSegment(name) || parseNapiTargetSegment(name))
  ) {
    findings.push({
      relPath,
      saw: `Artifact name "${name}" has no dotted kind axis`,
      fix: 'Declare .exe or .node before the dot-separated canonical platform target.',
    })
  }
  return findings
}

export function runCheck(repoRoot: string): number {
  const findings: DomainFinding[] = []
  for (const file of collectManifestPaths(repoRoot)) {
    let parsed: ManifestShape
    try {
      parsed = JSON.parse(readFileSync(file, 'utf8')) as ManifestShape
    } catch {
      continue
    }
    findings.push(...checkManifest(path.relative(repoRoot, file), parsed))
  }
  if (findings.length === 0) {
    return 0
  }
  logger.fail(
    [
      '[platform-tails-match-naming-domain] platform tail(s) violate their naming domain.',
      '  .node -> napi-rs tail, .exe -> pack-app tail, .wasm -> platformless; the payload must agree.',
      ...findings.flatMap(f => [
        `    - ${f.relPath}`,
        `        saw:  ${f.saw}`,
        `        fix:  ${f.fix}`,
      ]),
      '  Doctrine: docs/vowen/agents.md/binary-vs-napi-naming.md',
    ].join('\n'),
  )
  return 1
}

function main(): void {
  process.exitCode = runCheck(REPO_ROOT)
}

const SCRIPT_META: ScriptMeta = {
  describe:
    "checks every per-platform package tail matches its dot-named target's naming domain",
  help: 'Usage: node .vowen/scripts/check/platform-tails-match-naming-domain.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
