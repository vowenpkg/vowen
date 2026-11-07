#!/usr/bin/env node
/**
 * @file `external-tools edit <name>` — set fields on an EXISTING tool entry,
 *   surgically, through EditableJson so only the touched values change and the
 *   file's key order + formatting survive. Editable fields: --description
 *   <text> the human blurb --note <text> (repeat) the `notes` list
 *   (references); one note is stored as a string, several as an array --version
 *   <v> the pinned version string --platform <key> --integrity <sri> set one
 *   platform's SRI integrity --platform <key> --sha <hex> same, from a raw
 *   sha-512 hex digest (converted via the updater's hexToSri) Multi-manifest
 *   like `show` / `delete`: the edit lands in every shipped manifest that
 *   carries the tool, keeping cascaded copies in sync, or a single `--target`.
 *   Dry-run by default; `--apply` writes. A requested platform that a
 *   manifest's entry lacks is reported and that manifest is left untouched
 *   never a partial edit, and the run exits non-zero. Usage: node
 *   scripts/vowen/external-tools/edit.mts <name> [edits …] [--target <file>]
 *   [--apply]
 */

import { getScriptArgs, writeScriptStdout } from '../process/script-output.mts'

import { getScriptLogger } from '../process/script-output.mts'

import type { EditableJsonInstance } from '@fleet/lib-stable/json/types'

import {
  loadManifest,
  relPath,
  requireValue,
  resolveTargets,
} from './_shared.mts'
import { curlSha512, hexToSri } from './update.mts'
import type { ExternalToolsJson, PlatformEntry, Tool } from './update.mts'

import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

export interface EditConfig {
  name: string | undefined
  target: string | undefined
  apply: boolean
  description: string | undefined
  version: string | undefined
  notes: string[]
  platform: string | undefined
  integrity: string | undefined
  sha: string | undefined
  soakBypass: string | undefined
  versionDate: string | undefined
  clearSoakBypass: boolean
  origin: string | undefined
  repository: string | undefined
  binaryName: string | undefined
  tag: string | undefined
  setPlatforms: Record<string, string>
}

/**
 * Apply the flag at `argv[i]` when it is one that takes a following value.
 * Returns whether it matched, so the caller knows to skip that value.
 */
function applyEditIdentityFlag(
  editConfig: EditConfig,
  argv: string[],
  i: number,
): boolean {
  const flag = argv[i]!
  if (flag === '--target') {
    editConfig.target = requireValue(argv, i, '--target')
  } else if (flag === '--description') {
    editConfig.description = requireValue(argv, i, '--description')
  } else if (flag === '--version') {
    editConfig.version = requireValue(argv, i, '--version')
  } else if (flag === '--note' || flag === '--notes') {
    editConfig.notes.push(requireValue(argv, i, flag))
  } else if (flag === '--origin') {
    editConfig.origin = requireValue(argv, i, '--origin')
  } else if (flag === '--repository') {
    editConfig.repository = requireValue(argv, i, '--repository')
  } else if (flag === '--binary-name') {
    editConfig.binaryName = requireValue(argv, i, '--binary-name')
  } else if (flag === '--tag') {
    editConfig.tag = requireValue(argv, i, '--tag')
  } else {
    return false
  }
  return true
}

/**
 * Apply the flag at `argv[i]` when it is a platform / integrity / soak flag
 * that takes a following value. Returns whether it matched.
 */
function applyEditPlatformFlag(
  editConfig: EditConfig,
  argv: string[],
  i: number,
): boolean {
  const flag = argv[i]!
  if (flag === '--platform') {
    editConfig.platform = requireValue(argv, i, '--platform')
  } else if (flag === '--integrity') {
    editConfig.integrity = requireValue(argv, i, '--integrity')
  } else if (flag === '--sha') {
    editConfig.sha = requireValue(argv, i, '--sha')
  } else if (flag === '--soak-bypass') {
    editConfig.soakBypass = requireValue(argv, i, '--soak-bypass')
  } else if (flag === '--version-date') {
    editConfig.versionDate = requireValue(argv, i, '--version-date')
  } else if (flag === '--set-platform') {
    const pair = requireValue(argv, i, '--set-platform')
    const eq = pair.indexOf('=')
    if (eq <= 0) {
      throw new Error(`--set-platform expects <key>=<asset>, got "${pair}"`)
    }
    editConfig.setPlatforms[pair.slice(0, eq)] = pair.slice(eq + 1)
  } else {
    return false
  }
  return true
}

function applyEditValueFlag(
  editConfig: EditConfig,
  argv: string[],
  i: number,
): boolean {
  return (
    applyEditIdentityFlag(editConfig, argv, i) ||
    applyEditPlatformFlag(editConfig, argv, i)
  )
}

export function parseArgs(argv: string[] = getScriptArgs()): EditConfig {
  const opts: EditConfig = {
    name: undefined,
    target: undefined,
    apply: false,
    description: undefined,
    version: undefined,
    notes: [],
    platform: undefined,
    integrity: undefined,
    sha: undefined,
    soakBypass: undefined,
    versionDate: undefined,
    clearSoakBypass: false,
    origin: undefined,
    repository: undefined,
    binaryName: undefined,
    tag: undefined,
    setPlatforms: { __proto__: null } as unknown as Record<string, string>,
  }
  for (let i = 0, { length } = argv; i < length; i += 1) {
    const a = argv[i]!
    if (a === '--apply') {
      opts.apply = true
    } else if (a === '--clear-soak-bypass') {
      opts.clearSoakBypass = true
    } else if (applyEditValueFlag(opts, argv, i)) {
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

interface ComputedEdit {
  updated: Record<string, unknown>
  changes: string[]
  problem: string | undefined
}

// The shape external-tools.json holds on disk, so a Record is the honest type:
// a Map does not JSON.stringify without a replacer.
// oxlint-disable-next-line keel/prefer-refined-record -- tool doc
type PlatformMap = Record<string, PlatformEntry>

/**
 * Apply the scalar field edits — description, version, tag, notes, origin,
 * repository, binaryName — in place, appending one change line each.
 */
function applyScalarEdits(
  updated: Record<string, unknown>,
  changes: string[],
  edits: {
    description?: string | undefined
    version?: string | undefined
    tag?: string | undefined
    notes?: readonly string[] | undefined
    origin?: string | undefined
    repository?: string | undefined
    binaryName?: string | undefined
  },
): void {
  if (edits.description !== undefined) {
    updated['description'] = edits.description
    changes.push('description: set')
  }
  if (edits.version !== undefined) {
    changes.push(`version: ${String(updated['version'])} → ${edits.version}`)
    updated['version'] = edits.version
  }
  if (edits.tag !== undefined) {
    changes.push(`tag: ${String(updated['tag'])} → ${edits.tag}`)
    updated['tag'] = edits.tag
  }
  const notes = edits.notes ?? []
  if (notes.length > 0) {
    updated['notes'] = notes.length === 1 ? notes[0]! : [...notes]
    changes.push(`notes: set (${notes.length})`)
  }
  if (edits.origin !== undefined) {
    changes.push(`origin: ${String(updated['origin'])} → ${edits.origin}`)
    updated['origin'] = edits.origin
  }
  if (edits.repository !== undefined) {
    changes.push(
      `repository: ${String(updated['repository'])} → ${edits.repository}`,
    )
    updated['repository'] = edits.repository
  }
  if (edits.binaryName !== undefined) {
    changes.push(
      `binaryName: ${String(updated['binaryName'])} → ${edits.binaryName}`,
    )
    updated['binaryName'] = edits.binaryName
  }
}

/**
 * Add platforms, or replace them wholesale. Distinct from the
 * platform+integrity retune below, which rehashes a platform that already
 * exists. Without this an entry could never GROW a platforms map, so moving a
 * tool from `origin: system` to a pinned download meant deleting the entry and
 * adding it back — losing its notes and soak bypass, and leaving the manifest
 * briefly without the tool at all.
 */
function applySetPlatforms(
  updated: Record<string, unknown>,
  changes: string[],
  setPlatforms: Readonly<PlatformMap>,
): void {
  const existingRaw = updated['platforms']
  const platforms: PlatformMap =
    existingRaw !== null && typeof existingRaw === 'object'
      ? { ...(existingRaw as PlatformMap) }
      : ({ __proto__: null } as unknown as PlatformMap)
  const setPlatformNames = Object.keys(setPlatforms).toSorted()
  for (let i = 0, { length } = setPlatformNames; i < length; i += 1) {
    const key = setPlatformNames[i]!
    const entry = setPlatforms[key]!
    changes.push(
      `platforms.${key}: ${key in platforms ? 'replaced' : 'added'} → ${entry.asset}`,
    )
    platforms[key] = entry
  }
  updated['platforms'] = platforms
}

/**
 * Retune one existing platform's integrity. Returns a problem string when the
 * entry has no platforms map or no such platform, leaving the entry untouched.
 */
function applyPlatformIntegrity(
  updated: Record<string, unknown>,
  changes: string[],
  platform: string,
  integrity: string,
): string | undefined {
  const platformsRaw = updated['platforms']
  if (!platformsRaw || typeof platformsRaw !== 'object') {
    return `entry has no platforms map (can't set platform "${platform}")`
  }
  const platforms = { ...(platformsRaw as PlatformMap) }
  const plat = platforms[platform]
  if (!plat) {
    return `entry has no platform "${platform}"`
  }
  changes.push(
    `platforms.${platform}.integrity: ${plat.integrity.slice(0, 20)}… → ${integrity.slice(0, 20)}…`,
  )
  platforms[platform] = { ...plat, integrity }
  updated['platforms'] = platforms
  return undefined
}

/**
 * Set or clear the inline soak-bypass annotation. Returns a problem string when
 * the `--soak-bypass` value is not the three-part form.
 */
function applySoakBypassEdit(
  updated: Record<string, unknown>,
  changes: string[],
  edits: {
    clearSoakBypass?: boolean | undefined
    soakBypass?: string | undefined
  },
): string | undefined {
  if (edits.clearSoakBypass) {
    if ('soakBypass' in updated) {
      delete updated['soakBypass']
      changes.push('soakBypass: cleared')
    }
    return undefined
  }
  if (edits.soakBypass === undefined) {
    return undefined
  }
  const parts = edits.soakBypass.split('=')
  if (parts.length !== 3) {
    return `--soak-bypass expects <version>=<published>=<removable>, got "${edits.soakBypass}"`
  }
  updated['soakBypass'] = {
    version: parts[0]!,
    published: parts[1]!,
    removable: parts[2]!,
  }
  changes.push('soakBypass: set')
  return undefined
}

/**
 * Apply the requested edits to one tool entry, returning the new entry (key
 * order preserved: existing keys keep their slot, new keys append), the
 * human-readable change list, and — for a platform edit whose target key is
 * absent — a `problem` describing why this entry was left untouched.
 */
export function computeEdit(
  tool: Tool,
  config: {
    description?: string | undefined
    version?: string | undefined
    tag?: string | undefined
    notes?: readonly string[] | undefined
    platform?: string | undefined
    integrity?: string | undefined
    soakBypass?: string | undefined
    versionDate?: string | undefined
    clearSoakBypass?: boolean | undefined
    origin?: string | undefined
    repository?: string | undefined
    binaryName?: string | undefined
    // oxlint-disable-next-line keel/prefer-refined-record -- json doc
    setPlatforms?: Readonly<Record<string, PlatformEntry>> | undefined
  },
): ComputedEdit {
  const cfg = { __proto__: null, ...config } as {
    description?: string | undefined
    version?: string | undefined
    tag?: string | undefined
    notes?: readonly string[] | undefined
    platform?: string | undefined
    integrity?: string | undefined
    soakBypass?: string | undefined
    versionDate?: string | undefined
    clearSoakBypass?: boolean | undefined
    origin?: string | undefined
    repository?: string | undefined
    binaryName?: string | undefined
    // oxlint-disable-next-line keel/prefer-refined-record -- json doc
    setPlatforms?: Readonly<Record<string, PlatformEntry>> | undefined
  }
  const updated: Record<string, unknown> = {
    ...(tool as unknown as Record<string, unknown>),
  }
  const changes: string[] = []
  applyScalarEdits(updated, changes, cfg)
  const setPlatforms = cfg.setPlatforms
  if (setPlatforms && Object.keys(setPlatforms).length > 0) {
    applySetPlatforms(updated, changes, setPlatforms)
  }
  if (cfg.platform !== undefined && cfg.integrity !== undefined) {
    const problem = applyPlatformIntegrity(
      updated,
      changes,
      cfg.platform,
      cfg.integrity,
    )
    if (problem) {
      return { updated, changes, problem }
    }
  }
  const soakProblem = applySoakBypassEdit(updated, changes, cfg)
  if (soakProblem) {
    return { updated, changes, problem: soakProblem }
  }
  if (cfg.versionDate !== undefined) {
    updated['versionDate'] = cfg.versionDate
    changes.push(`versionDate: ${cfg.versionDate}`)
  }
  return { updated, changes, problem: undefined }
}

interface Staged {
  target: string
  editable: EditableJsonInstance<ExternalToolsJson>
  updated: Record<string, unknown>
  changes: string[]
}

/**
 * Whether the options ask for any change at all. An `edit` that changes nothing
 * is an operator typo, not a no-op worth writing.
 */
function hasAnyEdit(
  editConfig: EditConfig,
  integrity: string | undefined,
  setPlatformCount: number,
): boolean {
  return (
    editConfig.description !== undefined ||
    editConfig.version !== undefined ||
    editConfig.tag !== undefined ||
    editConfig.notes.length > 0 ||
    integrity !== undefined ||
    editConfig.soakBypass !== undefined ||
    editConfig.versionDate !== undefined ||
    editConfig.clearSoakBypass ||
    editConfig.origin !== undefined ||
    editConfig.repository !== undefined ||
    editConfig.binaryName !== undefined ||
    setPlatformCount > 0
  )
}

/**
 * The reason the options cannot describe an edit, or undefined when they can.
 */
function editOptionsProblem(
  editConfig: EditConfig,
  integrity: string | undefined,
  setPlatformCount: number,
): string | undefined {
  if (!editConfig.name) {
    return 'edit requires a tool name: edit <name> [edits …]'
  }
  if (editConfig.integrity && editConfig.sha) {
    return 'edit: pass only one of --integrity or --sha, not both.'
  }
  if ((integrity !== undefined) !== (editConfig.platform !== undefined)) {
    return 'edit: --platform <key> and one of --integrity/--sha must be given together.'
  }
  if (!hasAnyEdit(editConfig, integrity, setPlatformCount)) {
    return 'edit: nothing to change — pass --description / --note / --version / --tag / --origin / --repository / --binary-name / --set-platform / --platform+--integrity.'
  }
  return undefined
}

/**
 * Resolve each --set-platform asset to a real integrity by hashing the asset
 * GitHub serves, the same codepath `add` uses. A recorded hash the operator
 * typed is a hash of nothing in particular; this one is a hash of the bytes the
 * keel will download. Returns the resolved map, or the operator-facing reason
 * it could not be built.
 */
function resolveSetPlatformEntries(
  editConfig: EditConfig,
  setPlatformKeys: readonly string[],
):
  | { platforms: PlatformMap; problem: undefined }
  | { platforms: undefined; problem: string } {
  const platforms = { __proto__: null } as unknown as PlatformMap
  if (setPlatformKeys.length === 0) {
    return { platforms, problem: undefined }
  }
  const slug = editConfig.repository?.replace(/^github:/, '')
  if (!slug) {
    return {
      platforms: undefined,
      problem:
        'edit: --set-platform needs --repository <owner/repo> to resolve the asset URL.',
    }
  }
  const tag = editConfig.tag ?? editConfig.version
  if (!tag) {
    return {
      platforms: undefined,
      problem:
        'edit: --set-platform needs --tag <t> (or --version) to resolve the asset URL.',
    }
  }
  const sortedPlatformKeys = [...setPlatformKeys].toSorted()
  for (let i = 0, { length } = sortedPlatformKeys; i < length; i += 1) {
    const key = sortedPlatformKeys[i]!
    const asset = editConfig.setPlatforms[key]!
    const url = `https://github.com/${slug}/releases/download/${tag}/${asset}`
    const hex = curlSha512(url)
    if (!hex) {
      return {
        platforms: undefined,
        problem: `edit: could not download or hash ${url}`,
      }
    }
    platforms[key] = { asset, integrity: hexToSri(hex) }
  }
  return { platforms, problem: undefined }
}

/**
 * Compute the edit against every target manifest that carries the tool. A
 * manifest that will not load, or that does not hold the tool, is skipped; a
 * manifest whose edit reports a problem is reported and left untouched.
 */
async function stageToolEdits(
  targets: readonly string[],
  name: string,
  edits: Parameters<typeof computeEdit>[1],
): Promise<{ staged: Staged[]; found: boolean; anyProblem: boolean }> {
  const staged: Staged[] = []
  let found = false
  let anyProblem = false
  for (let i = 0, { length } = targets; i < length; i += 1) {
    const target = targets[i]!
    let editable: EditableJsonInstance<ExternalToolsJson>
    try {
      editable = await loadManifest(target)
    } catch {
      continue
    }
    const tool = editable.content.tools?.[name]
    if (tool === undefined) {
      continue
    }
    found = true
    const { changes, problem, updated } = computeEdit(tool, edits)
    if (problem) {
      anyProblem = true
      logger.error(`${relPath(target)}: ${problem} — left untouched.`)
      continue
    }
    staged.push({ target, editable, updated, changes })
  }
  return { anyProblem, found, staged }
}

/**
 * Print each staged manifest's change list. `verb` reads "edit" on an --apply
 * run and "would edit" on a dry run.
 */
function reportStagedEdits(
  staged: readonly Staged[],
  name: string,
  verb: string,
): void {
  for (let i = 0, { length } = staged; i < length; i += 1) {
    const { changes, target } = staged[i]!
    writeScriptStdout(`--- ${relPath(target)} (${verb} "${name}")\n`)
    for (let j = 0, { length: rows } = changes; j < rows; j += 1) {
      writeScriptStdout(`  ${changes[j]!}\n`)
    }
  }
}

export async function main(argv: string[] = getScriptArgs()): Promise<number> {
  const opts = parseArgs(argv)
  // A raw sha-512 hex digest is converted to an SRI string the same way a bump
  // computes it (reusing the updater's hexToSri) — one integrity codepath.
  const integrity =
    opts.integrity ?? (opts.sha ? hexToSri(opts.sha) : undefined)
  const setPlatformKeys = Object.keys(opts.setPlatforms)
  const optionsProblem = editOptionsProblem(
    opts,
    integrity,
    setPlatformKeys.length,
  )
  if (optionsProblem) {
    logger.error(optionsProblem)
    return 1
  }
  const name = opts.name!
  const resolved = resolveSetPlatformEntries(opts, setPlatformKeys)
  if (resolved.problem) {
    logger.error(resolved.problem)
    return 1
  }
  const targets = resolveTargets({ target: opts.target })
  const { anyProblem, found, staged } = await stageToolEdits(targets, name, {
    description: opts.description,
    version: opts.version,
    tag: opts.tag,
    notes: opts.notes,
    platform: opts.platform,
    integrity,
    soakBypass: opts.soakBypass,
    versionDate: opts.versionDate,
    clearSoakBypass: opts.clearSoakBypass,
    origin: opts.origin,
    repository: opts.repository,
    binaryName: opts.binaryName,
    setPlatforms: resolved.platforms,
  })
  if (!found) {
    logger.error(`Tool "${name}" not found in any target manifest.`)
    return 1
  }
  reportStagedEdits(staged, name, opts.apply ? 'edit' : 'would edit')
  if (!opts.apply) {
    writeScriptStdout('\nDry run. Pass --apply to write.\n')
    return anyProblem ? 1 : 0
  }
  for (let i = 0, { length } = staged; i < length; i += 1) {
    const { editable, target, updated } = staged[i]!
    editable.update({
      tools: { ...editable.content.tools, [name]: updated as unknown as Tool },
    })
    await editable.save({ sort: false })
    writeScriptStdout(`Wrote ${relPath(target)}\n`)
  }
  return anyProblem ? 1 : 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'set fields on an existing external-tools entry surgically across manifests',
  help: `Usage: node scripts/vowen/external-tools/edit.mts <name> [flags]
  --description <text>  set the human blurb
  --note <text>         set the notes list (repeatable)
  --version <v>         set the pinned version string
  --platform <key>      platform whose integrity to set (with --integrity/--sha)
  --integrity <sri>     SRI integrity for the named platform
  --sha <hex>           raw sha-512 hex digest, converted to SRI
  --origin <kind>       set the origin kind (system, gh-asset, npm, manager)
  --repository <slug>   set the source repository (github:owner/repo)
  --binary-name <n>     set the installed binary name
  --set-platform <key>=<asset>  add or replace a platform, hashing the real
                        asset for its integrity (repeatable; needs
                        --repository and --tag/--version)
  --tag <t>             release tag when it differs from the version
  --soak-bypass <v>=<pub>=<rem>  set the soakBypass block
  --version-date <YYYY-MM-DD>    set the versionDate field
  --clear-soak-bypass   drop the soakBypass block
  --target <file>       limit the edit to one manifest file
  --apply               write the edit (default is a dry run)`,
  json: 'result',
}

// Guarded so importing this module, the unit test, doesn't run the CLI.
if (import.meta.main) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
