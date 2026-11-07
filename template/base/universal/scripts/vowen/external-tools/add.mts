#!/usr/bin/env node
import { isObject } from '@fleet/lib-stable/objects/predicates'
import { fetchGitHub } from '@fleet/lib-stable/github/request'
/**
 * @file `external-tools add <name>` — create a NEW tool entry, either a
 *   github-release tool (fetch + SRI-verify every platform asset) or an npm
 *   tool (purl + registry integrity). Reuses the phase-1 bulk updater's
 *   curlSha512 / hexToSri / fetchNpmVersionIntegrity so the integrity is
 *   computed the SAME way a bump computes it — one asset-verification codepath.
 *   FAILS LOUD, throws, aborting before any write, when an asset can't be
 *   fetched or the registry has no integrity for the version — refusing to
 *   persist an entry with an unverifiable integrity. Dry-run by default: prints
 *   the entry it would write; `--apply` commits it through EditableJson so the
 *   new key is appended without reflowing the rest of the file. Usage: node
 *   scripts/vowen/external-tools/add.mts <name> --repo <slug> --version <v>
 *   [--tag <t>] [--platform <key>=<asset> …] [--origin <kind>] [--binary-name
 *   <n>] [--description <d>] [--target <file>] [--apply] node
 *   scripts/vowen/external-tools/add.mts <name> --npm <pkg> --version <v>
 *   [--description <d>] [--target <file>] [--apply]
 */

import { getScriptArgs, writeScriptStdout } from '../process/script-output.mts'
import path from 'node:path'

import { getScriptLogger } from '../process/script-output.mts'

import {
  DEFAULT_ADD_RELATIVE_PATH,
  loadManifest,
  relPath,
  requireValue,
} from './_shared.mts'
import { isInstallerPackage, mapAssetToPlatform } from './platform-map.mts'
import { GITHUB_RELEASES_TIMEOUT_MS } from './github.mts'
import { curlSha512, fetchNpmVersionIntegrity, hexToSri } from './update.mts'
import type {
  GithubReleaseTool,
  NpmTool,
  PlatformEntry,
  Tool,
} from './update.mts'

import { REPO_ROOT } from '../paths.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

// ---------------------------------------------------------------------------
// Entry builders, network isolated behind injectable deps for the unit test
// ---------------------------------------------------------------------------

export interface BuildGithubEntryConfig {
  // owner/repo (a leading `github:` is tolerated + stripped).
  repo: string
  // Stored in the `version` field verbatim.
  version: string
  // The release tag used to build the asset download URL; defaults to
  // `version` (a tool whose tag differs from its stored version passes --tag).
  tag?: string | undefined
  // platform-key → upstream asset filename.
  platforms: Record<string, string>
  description?: string | undefined
  origin?: string | undefined
  binaryName?: string | undefined
}

export interface BuildGithubEntryDeps {
  curlSha512?: ((url: string) => string | undefined) | undefined
  hexToSri?: ((hex: string) => string) | undefined
}

/**
 * Build a GitHub-release tool entry, fetching + SRI-verifying every platform
 * asset. Reuses the bulk updater's `curlSha512` + `hexToSri` so the integrity
 * is computed the SAME way a bump does. FAILS LOUD (throws) if any asset can't
 * be fetched — refusing to write an entry with an unverifiable integrity, the
 * same safety the updater enforces on a bump.
 */
export function buildGithubEntry(
  config: BuildGithubEntryConfig,
  deps?: BuildGithubEntryDeps | undefined,
): GithubReleaseTool {
  const cfg = { __proto__: null, ...config } as typeof config
  const d = {
    __proto__: null,
    curlSha512,
    hexToSri,
    ...deps,
  } as {
    curlSha512: NonNullable<BuildGithubEntryDeps['curlSha512']>
    hexToSri: NonNullable<BuildGithubEntryDeps['hexToSri']>
  }
  const slug = cfg.repo.replace(/^github:/, '')
  const tag = cfg.tag ?? cfg.version
  const platformKeys = Object.keys(cfg.platforms)
  if (platformKeys.length === 0) {
    throw new Error(
      'add: a github tool needs at least one --platform <key>=<asset>.',
    )
  }
  const platforms: Record<string, PlatformEntry> = {}
  for (let i = 0, { length } = platformKeys; i < length; i += 1) {
    const key = platformKeys[i]!
    const asset = cfg.platforms[key]!
    const assetUrl = `https://github.com/${slug}/releases/download/${tag}/${asset}`
    const hex = d.curlSha512(assetUrl)
    if (!hex) {
      throw new Error(
        `add: ${key} asset fetch failed for "${asset}" at ${tag} (${slug}). ` +
          `Refusing to write an entry with an unverifiable integrity. ` +
          `Fix: confirm the release + asset name, then retry.`,
      )
    }
    platforms[key] = { asset, integrity: d.hexToSri(hex) }
  }
  if (cfg.origin !== undefined && cfg.origin !== 'gh-asset') {
    throw new Error('GitHub asset origin must be gh-asset')
  }
  const entry: GithubReleaseTool = {
    version: cfg.version,
    tag,
    repository: `github:${slug}`,
    origin: 'gh-asset',
    platforms,
  }
  if (cfg.description) {
    entry.description = cfg.description
  }
  if (cfg.binaryName) {
    entry.binaryName = cfg.binaryName
  }
  return entry
}

export interface BuildNpmEntryConfig {
  npmName: string
  version: string
  description?: string | undefined
}

export interface BuildNpmEntryDeps {
  fetchNpmVersionIntegrity?:
    | ((name: string, version: string) => Promise<string | undefined>)
    | undefined
}

/**
 * Build an npm tool entry (purl + registry integrity) for an EXACT version,
 * reusing the updater's `fetchNpmVersionIntegrity`. Throws if the registry has
 * no integrity for that version.
 */
export async function buildNpmEntry(
  config: BuildNpmEntryConfig,
  deps?: BuildNpmEntryDeps | undefined,
): Promise<NpmTool> {
  const cfg = { __proto__: null, ...config } as typeof config
  const d = {
    __proto__: null,
    fetchNpmVersionIntegrity,
    ...deps,
  } as {
    fetchNpmVersionIntegrity: NonNullable<
      BuildNpmEntryDeps['fetchNpmVersionIntegrity']
    >
  }
  const integrity = await d.fetchNpmVersionIntegrity(cfg.npmName, cfg.version)
  if (!integrity) {
    throw new Error(
      `add: npm integrity fetch failed for ${cfg.npmName}@${cfg.version}. ` +
        `Fix: confirm the version exists on the registry, then retry.`,
    )
  }
  const entry: NpmTool = {
    integrity,
    origin: 'npm',
    repository: `npm:${cfg.npmName}`,
    version: cfg.version,
  }
  if (cfg.description) {
    entry.description = cfg.description
  }
  return entry
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

export interface AddConfig {
  name: string | undefined
  target: string | undefined
  apply: boolean
  repo: string | undefined
  npm: string | undefined
  version: string | undefined
  tag: string | undefined
  description: string | undefined
  origin: string | undefined
  binaryName: string | undefined
  platforms: Record<string, string>
  autoPlatform: boolean
}

/**
 * Apply the flag at `argv[i]` when it is one that takes a following value.
 * Returns whether it matched, so the caller knows to skip that value.
 */
function applyAddValueFlag(
  addConfig: AddConfig,
  argv: string[],
  i: number,
): boolean {
  const flag = argv[i]!
  if (flag === '--target') {
    addConfig.target = requireValue(argv, i, '--target')
  } else if (flag === '--repo') {
    addConfig.repo = requireValue(argv, i, '--repo')
  } else if (flag === '--npm') {
    addConfig.npm = requireValue(argv, i, '--npm')
  } else if (flag === '--version') {
    addConfig.version = requireValue(argv, i, '--version')
  } else if (flag === '--tag') {
    addConfig.tag = requireValue(argv, i, '--tag')
  } else if (flag === '--description') {
    addConfig.description = requireValue(argv, i, '--description')
  } else if (flag === '--origin') {
    addConfig.origin = requireValue(argv, i, '--origin')
  } else if (flag === '--binary-name') {
    addConfig.binaryName = requireValue(argv, i, '--binary-name')
  } else if (flag === '--platform') {
    const spec = requireValue(argv, i, '--platform')
    const eq = spec.indexOf('=')
    if (eq <= 0) {
      throw new Error(`--platform expects <key>=<asset>, got "${spec}"`)
    }
    addConfig.platforms[spec.slice(0, eq)] = spec.slice(eq + 1)
  } else {
    return false
  }
  return true
}

export function parseArgs(argv: string[] = getScriptArgs()): AddConfig {
  const opts: AddConfig = {
    name: undefined,
    target: undefined,
    apply: false,
    repo: undefined,
    npm: undefined,
    version: undefined,
    tag: undefined,
    description: undefined,
    origin: undefined,
    binaryName: undefined,
    platforms: {},
    autoPlatform: false,
  }
  for (let i = 0, { length } = argv; i < length; i += 1) {
    const a = argv[i]!
    if (a === '--apply') {
      opts.apply = true
    } else if (a === '--auto-platform') {
      opts.autoPlatform = true
    } else if (applyAddValueFlag(opts, argv, i)) {
      i += 1
    } else if (a.startsWith('-')) {
      throw new Error(`Unknown argument: ${a}`)
    } else if (opts.name === undefined) {
      opts.name = a
    } else {
      throw new Error(`Unexpected positional argument: ${a}`)
    }
  }
  return opts
}

/**
 * The reason the options cannot describe an add, or undefined when they can.
 * A tool is named by exactly one source: a GitHub repo or an npm package.
 */
function addOptionsProblem(addConfig: AddConfig): string | undefined {
  if (!addConfig.name) {
    return 'add requires a tool name: add <name> …'
  }
  if (!addConfig.version) {
    return 'add requires --version <v>.'
  }
  if (!addConfig.repo && !addConfig.npm) {
    return 'add requires either --repo <slug> or --npm <pkg>.'
  }
  if (addConfig.repo && addConfig.npm) {
    return 'add: pass only one of --repo or --npm, not both.'
  }
  return undefined
}

/**
 * Group a release's assets by the canonical platform key they map to. EVERY
 * candidate per platform is kept, not the first one seen: first-wins read as
 * deterministic and was not — the release list is alphabetical, so
 * `gh_2.99.0_linux_amd64.deb` beat the `.tar.gz` beside it and the entry
 * pinned an installer that nothing unpacks. Installer packages are skipped and
 * reported separately.
 */
function releaseAssetCandidates(assets: ReadonlyArray<{ name: string }>): {
  candidates: Map<string, string[]>
  skipped: string[]
} {
  const candidates = new Map<string, string[]>()
  const skipped: string[] = []
  for (let i = 0, { length } = assets; i < length; i += 1) {
    const assetName = assets[i]!.name
    const pkey = mapAssetToPlatform(assetName)
    if (!pkey) {
      continue
    }
    if (isInstallerPackage(assetName)) {
      skipped.push(assetName)
      continue
    }
    const forKey = candidates.get(pkey)
    if (forKey) {
      forKey.push(assetName)
    } else {
      candidates.set(pkey, [assetName])
    }
  }
  return { candidates, skipped }
}

/**
 * Fill `platforms` from the unambiguous candidates and report the rest. An
 * explicit --platform is the operator's answer for that key, so it wins and its
 * platform is not up for auto-resolution.
 */
function assignAutoPlatforms(
  platforms: Record<string, string>,
  candidates: ReadonlyMap<string, string[]>,
): string[] {
  const ambiguous: string[] = []
  for (const [pkey, names] of candidates) {
    if (pkey in platforms) {
      continue
    }
    if (names.length > 1) {
      ambiguous.push(`${pkey}: ${names.toSorted().join(', ')}`)
      continue
    }
    platforms[pkey] = names[0]!
  }
  return ambiguous
}

/**
 * Report what --auto-platform resolved. An auto-mapping the operator never sees
 * is one they cannot check, and a wrong-but-valid entry looks exactly like a
 * right one in the manifest.
 */
function reportAutoPlatforms(
  platforms: Record<string, string>,
  skipped: readonly string[],
): void {
  logger.info(
    `--auto-platform mapped ${Object.keys(platforms).length} platform(s):`,
  )
  const platformKeys = Object.keys(platforms).toSorted()
  for (let i = 0, { length } = platformKeys; i < length; i += 1) {
    const pkey = platformKeys[i]!
    logger.info(`  ${pkey} -> ${platforms[pkey]}`)
  }
  if (skipped.length > 0) {
    logger.info(
      `  skipped ${skipped.length} installer package(s): ${skipped.toSorted().join(', ')}`,
    )
  }
}

/**
 * Fetch the release asset list, map each asset to a canonical platform key, and
 * fill the config's platform map. Explicit --platform flags override. Returns a
 * non-zero exit code when the mapping cannot be settled, or undefined on
 * success.
 */
async function resolveAutoPlatforms(
  addConfig: AddConfig,
  repo: string,
): Promise<number | undefined> {
  const slug = repo.replace(/^github:/, '')
  const tag = addConfig.tag ?? addConfig.version
  if (!tag) {
    logger.error(`add: --auto-platform needs a release tag for ${slug}.`)
    return 1
  }
  let release: unknown
  try {
    release = await fetchGitHub<unknown>(
      `https://api.github.com/repos/${slug}/releases/tags/${encodeURIComponent(tag)}`,
      { timeout: GITHUB_RELEASES_TIMEOUT_MS },
    )
  } catch {
    release = undefined
  }
  if (!isObject(release) || !Array.isArray(release['assets'])) {
    logger.error(`add: could not fetch release assets for ${slug}@${tag}.`)
    return 1
  }
  const { candidates, skipped } = releaseAssetCandidates(
    release['assets'].map((asset: unknown) => {
      if (!isObject(asset) || typeof asset['name'] !== 'string') {
        throw new Error('Invalid GitHub asset metadata')
      }
      return { __proto__: null, name: asset['name'] }
    }),
  )
  const ambiguous = assignAutoPlatforms(addConfig.platforms, candidates)
  if (ambiguous.length > 0) {
    logger.error(
      `add: --auto-platform found more than one asset for a platform in ${slug}@${tag}.`,
    )
    for (let i = 0, { length } = ambiguous; i < length; i += 1) {
      logger.info(`  ${ambiguous[i]}`)
    }
    logger.info(
      'Fix: name the one you want with --platform <key>=<asset>, then re-run.',
    )
    return 1
  }
  if (Object.keys(addConfig.platforms).length === 0) {
    logger.error(
      `add: --auto-platform found no mappable assets for ${slug}@${tag}.`,
    )
    return 1
  }
  reportAutoPlatforms(addConfig.platforms, skipped)
  return undefined
}

export async function main(argv: string[] = getScriptArgs()): Promise<number> {
  const opts = parseArgs(argv)
  const problem = addOptionsProblem(opts)
  if (problem) {
    logger.error(problem)
    return 1
  }
  const toolName = opts.name!
  const version = opts.version!
  const target = opts.target
    ? path.resolve(opts.target)
    : path.join(REPO_ROOT, DEFAULT_ADD_RELATIVE_PATH)
  // Build (+ verify) the entry BEFORE touching disk — a fetch failure aborts
  // this single add without ever writing a half-verified entry.
  let entry: Tool
  if (opts.npm) {
    entry = await buildNpmEntry({
      npmName: opts.npm,
      version,
      description: opts.description,
    })
  } else {
    if (opts.autoPlatform && opts.repo) {
      const exitCode = await resolveAutoPlatforms(opts, opts.repo)
      if (exitCode !== undefined) {
        return exitCode
      }
    }
    entry = buildGithubEntry({
      repo: opts.repo!,
      version,
      tag: opts.tag,
      platforms: opts.platforms,
      description: opts.description,
      origin: opts.origin,
      binaryName: opts.binaryName,
    })
  }
  const editable = await loadManifest(target)
  if (editable.content.tools?.[toolName] !== undefined) {
    logger.error(
      `Tool "${toolName}" already exists in ${relPath(target)}. ` +
        `Use \`edit\` to change it or \`delete\` first.`,
    )
    return 1
  }
  writeScriptStdout(
    `${opts.apply ? 'Adding' : 'Would add'} "${toolName}" to ${relPath(target)}:\n`,
  )
  writeScriptStdout(`${JSON.stringify(entry, null, 2)}\n`)
  if (!opts.apply) {
    writeScriptStdout('\nDry run. Pass --apply to write.\n')
    return 0
  }
  // Append the new key through EditableJson so the rest of the file keeps its
  // key order + formatting, a surgical one-key diff.
  editable.update({
    tools: { ...editable.content.tools, [toolName]: entry },
  })
  await editable.save({ sort: false })
  writeScriptStdout(`\nWrote ${relPath(target)}\n`)
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'create a new external-tools entry (github-release or npm) with verified integrity',
  help: `Usage: node scripts/vowen/external-tools/add.mts <name> [flags]
  --repo <slug>            github owner/repo for a github-release tool
  --npm <pkg>              npm package name for an npm tool
  --version <v>            version to record (required)
  --tag <t>                release tag when it differs from the version
  --platform <key>=<asset> platform-key to asset filename (repeatable)
  --auto-platform          auto-map release assets to canonical platforms
  --origin <kind>          origin kind (default gh-asset)
  --binary-name <n>        binary name override
  --description <d>        entry description
  --target <file>          manifest file to write
  --apply                  write the entry (default is a dry run)`,
  json: 'result',
}

// Guarded so importing this module, the unit test, doesn't run the CLI.
if (import.meta.main) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
