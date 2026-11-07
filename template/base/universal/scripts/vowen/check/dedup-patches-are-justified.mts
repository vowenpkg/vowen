/*
 * @file Code-as-law for pnpm compatibility patches (see
 *   docs/vowen/agents.md/pnpm-patching.md). A pnpm patch is opaque (a diff
 *   against minified vendor code) and high-trust, it rewrites a dependency.
 *   What a patch fixes is an API CONTRACT — the version itself is handled
 *   separately by `overrides:` / the update. So every `patchedDependencies`
 *   entry must be JUSTIFIED on its own terms:
 *     1. a rationale comment naming the API contract it restores, and for whom,
 *     2. the referenced .patch file exists,
 *     3. the patched `<pkg>@<ver>` is actually RESOLVED in pnpm-lock.yaml — i.e.
 *        the patch applies to something real, not a phantom version (a patch
 *        for an unresolved version is dead weight).
 *   Deliberately NOT coupled to a force/override: a patch's job is the contract,
 *   not the version requirement. A contract patch can be justified whether the
 *   version arrived via an override-force, a security bump, or natural
 *   resolution. Self-contained (reads pnpm-workspace.yaml + pnpm-lock.yaml), so
 *   it cascades + runs identically everywhere. Vacuously passes with no patches.
 */

import { getScriptLogger } from '../process/script-output.mts'
import { existsSync, readFileSync } from 'node:fs'
import process from 'node:process'
import path from 'node:path'

import { patchReferenceHasOwner } from '../patches/ownership.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()
const WORKSPACE = 'pnpm-workspace.yaml'
const LOCKFILE = 'pnpm-lock.yaml'

export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export interface DedupPatchesOptions {
  cwd?: string | undefined
}

// Is `<pkg>@<ver>` a resolved package key in the lockfile? Package keys look
// like `  'isexe@4.0.0':` or `  'isexe@4.0.0(peer@x)':`; a patch targets the
// bare pkg@ver, so match that prefix optionally followed by a peer suffix.
export function resolvedInLockfile(
  spec: string,
  options?: DedupPatchesOptions | undefined,
): boolean {
  const { cwd = '.' } = { __proto__: null, ...options } as DedupPatchesOptions
  const lockfile = path.resolve(cwd, LOCKFILE)
  if (!existsSync(lockfile)) {
    return true
  }
  const lock = readFileSync(lockfile, 'utf8')
  const re = new RegExp(`^ {2}'?${escapeRegExp(spec)}(?:'|@|\\(|:)`, 'm')
  return re.test(lock)
}

function checkPatchOwnership(config: {
  patchPath: string
  spec: string
  findings: string[]
}): void {
  const { patchPath, spec, findings } = config
  if (!patchReferenceHasOwner({ patchPath, spec })) {
    findings.push(
      `Patch ownership is invalid at ${patchPath}. Expected the declared keel patch or a repo-owned patch under patches/repo/. Update patchedDependencies to its canonical owner.`,
    )
  }
}

export function main(options?: DedupPatchesOptions | undefined): void {
  const { cwd = '.' } = { __proto__: null, ...options } as DedupPatchesOptions
  const workspace = path.resolve(cwd, WORKSPACE)
  if (!existsSync(workspace)) {
    return
  }
  const lines = readFileSync(workspace, 'utf8').split(/\r?\n/)
  const start = lines.findIndex(
    line => line.trimEnd() === 'patchedDependencies:',
  )
  if (start === -1) {
    logger.log('No patchedDependencies — nothing to justify.')
    return
  }
  const findings: string[] = []
  let pendingComment = false
  for (let i = start + 1, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    if (/^[a-zA-Z]/.test(line)) {
      break
    }
    const trimmed = line.trim()
    if (trimmed === '') {
      continue
    }
    if (trimmed.startsWith('#')) {
      pendingComment = true
      continue
    }
    // Match a YAML map line `  '<spec>': '<value>'`: group 1 = the key
    // spec, optionally quoted, group 2 = the value, patch path, each
    // stopping at a quote, inline `#` comment, or whitespace.
    const m = /^\s+'?([^':]+?)'?\s*:\s*'?([^'#\s]+)'?/.exec(line)
    if (!m) {
      pendingComment = false
      continue
    }
    const spec = m[1]!.trim()
    const patchPath = m[2]!.trim()
    checkPatchOwnership({ patchPath, spec, findings })
    if (!pendingComment) {
      findings.push(
        `patchedDependencies['${spec}'] has no rationale comment. Add a ` +
          `comment above it naming the API contract the patch restores and ` +
          `the consumer that needs it (see docs/vowen/agents.md/pnpm-patching.md).`,
      )
    }
    if (!existsSync(path.resolve(cwd, patchPath))) {
      findings.push(
        `patchedDependencies['${spec}'] references a missing patch file ` +
          `'${patchPath}'. Restore the file or remove the entry.`,
      )
    }
    if (!resolvedInLockfile(spec, { cwd })) {
      findings.push(
        `patchedDependencies['${spec}'] patches a version not resolved in ` +
          `${LOCKFILE} — the patch is inapplicable (dead weight). Drop it, or ` +
          `fix the pkg@version it targets to one that actually resolves.`,
      )
    }
    pendingComment = false
  }
  if (findings.length > 0) {
    for (let i = 0, { length } = findings; i < length; i += 1) {
      logger.fail(`${findings[i]!}`)
    }
    logger.error('')
    logger.error(
      `${findings.length} unjustified pnpm patch entr${findings.length === 1 ? 'y' : 'ies'}.`,
    )
    process.exitCode = 1
    return
  }
  logger.log('All pnpm patch entries are justified.')
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks every pnpm patch entry is justified and resolves in the lockfile',
  help: 'Usage: node scripts/vowen/check/dedup-patches-are-justified.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
