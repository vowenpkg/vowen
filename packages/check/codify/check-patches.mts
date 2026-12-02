#!/usr/bin/env node
/**
 * @file Enforce patch-file hygiene across `patches/`,
 *   `template/base/universal/patches/`, and `pnpm-workspace.yaml`:
 *
 *   - Every `.patch` file must be a non-empty valid unified diff (`--- `, `+++ `,
 *     and `@@ ` hunk header).
 *   - Must not leak personal home paths (`/Users/<real>/` or `/home/<real>/`).
 *   - Must not contain Git merge conflict markers.
 *   - Validate pnpm v12.30+ `patchedDependencies` entries (string or object
 *     `path`, `unused: error|warn|ignore`, `fixes: [GHSA-...]`) and static
 *     `configDependencies` `include: [patchedDependencies]` integrity pins.
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import { openCleanBlobScope } from './blob-cache.mts'
import {
  GHSA_ID_RE,
  VALID_PATCHED_UNUSED_MODES,
  isLocalIncludePath,
  parseWorkspacePatchConfig,
} from './pnpm-workspace-patches.mts'
import type { ParsedWorkspacePatch } from './pnpm-workspace-patches.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import {
  collectFiles,
  getActiveRepoFileIndex,
  hasRepoFile,
  readTextCached,
  toPosix,
} from './shared.mts'

export interface PatchViolation {
  file: string
  rule:
    | 'patch-empty-or-invalid'
    | 'patch-personal-path'
    | 'patch-conflict-marker'
    | 'patch-missing-file'
    | 'patch-invalid-unused'
    | 'patch-invalid-advisory-id'
    | 'patch-config-dep-unverified'
  message: string
}

export interface PatchesSummary {
  ok: boolean
  checkedPatches: number
  violations: PatchViolation[]
}

const PERSONAL_PATH_RE = /\/(?:Users|home)\/([a-zA-Z0-9._-]+)\//gu
const ALLOWED_USERS = new Set([
  'user',
  'username',
  'runner',
  'vscode',
  'codespace',
  'jdoe',
])
const CONFLICT_RE = /^(?:<<<<<<< |>>>>>>> )/mu

export function checkPatchContent(
  relPath: string,
  text: string,
): PatchViolation[] {
  const violations: PatchViolation[] = []
  const hasDiffHeaders =
    text.includes('--- ') && text.includes('+++ ') && text.includes('@@ ')
  if (!text.trim() || !hasDiffHeaders) {
    violations.push({
      file: relPath,
      rule: 'patch-empty-or-invalid',
      message: `Patch "${relPath}" is empty or missing unified diff headers (--- / +++ / @@).`,
    })
  }
  if (
    (text.includes('<<<<<<< ') || text.includes('>>>>>>> ')) &&
    CONFLICT_RE.test(text)
  ) {
    violations.push({
      file: relPath,
      rule: 'patch-conflict-marker',
      message: `Patch "${relPath}" contains unresolved Git merge conflict markers.`,
    })
  }
  if (text.includes('/Users/') || text.includes('/home/')) {
    PERSONAL_PATH_RE.lastIndex = 0
    let match = PERSONAL_PATH_RE.exec(text)
    while (match !== null) {
      const user = (match[1] ?? '').toLowerCase()
      if (!ALLOWED_USERS.has(user)) {
        violations.push({
          file: relPath,
          rule: 'patch-personal-path',
          message: `Patch "${relPath}" leaks personal home path "${match[0]}".`,
        })
        break
      }
      match = PERSONAL_PATH_RE.exec(text)
    }
  }
  return violations
}

function validateDeclaredPatchEntry(
  rootDir: string,
  configRelPath: string,
  configDir: string,
  patch: ParsedWorkspacePatch,
  violations: PatchViolation[],
): void {
  if (!patch.patchPath) {
    violations.push({
      file: configRelPath,
      rule: 'patch-missing-file',
      message: `patchedDependencies["${patch.spec}"] object entry is missing a "path" field.`,
    })
  } else {
    const resolvedPatch = path.resolve(configDir, patch.patchPath)
    if (!existsSync(resolvedPatch)) {
      const displayPath = toPosix(path.relative(rootDir, resolvedPatch))
      violations.push({
        file: displayPath,
        rule: 'patch-missing-file',
        message: `patchedDependencies["${patch.spec}"] references missing patch file "${patch.patchPath}".`,
      })
    }
  }
  if (
    patch.unused !== undefined &&
    !VALID_PATCHED_UNUSED_MODES.has(patch.unused)
  ) {
    violations.push({
      file: configRelPath,
      rule: 'patch-invalid-unused',
      message: `patchedDependencies["${patch.spec}"].unused "${patch.unused}" must be "error", "warn", or "ignore".`,
    })
  }
  if (!patch.fixesSpecified) {
    return
  }
  if (patch.fixes.length === 0) {
    violations.push({
      file: configRelPath,
      rule: 'patch-invalid-advisory-id',
      message: `patchedDependencies["${patch.spec}"].fixes must declare at least one GHSA advisory ID.`,
    })
  }
  for (const advisory of patch.fixes) {
    if (!GHSA_ID_RE.test(advisory)) {
      violations.push({
        file: configRelPath,
        rule: 'patch-invalid-advisory-id',
        message: `patchedDependencies["${patch.spec}"].fixes entry "${advisory}" is not a valid GHSA advisory ID.`,
      })
    }
  }
}

export function checkWorkspacePatchDeclarations(
  rootDir = REPO_ROOT,
  configRelPath = 'pnpm-workspace.yaml',
  visited: Set<string> = new Set(),
): PatchViolation[] {
  const absConfig = path.resolve(rootDir, configRelPath)
  if (visited.has(absConfig) || !hasRepoFile(rootDir, configRelPath)) {
    return []
  }
  visited.add(absConfig)
  const parsed = parseWorkspacePatchConfig(
    readTextCached(rootDir, configRelPath),
  )
  const configDir = path.dirname(absConfig)
  const resolvedRoot = path.resolve(rootDir)
  const violations: PatchViolation[] = []
  const depByName = new Map(parsed.configDeps.map(dep => [dep.name, dep]))
  const patchIncludedNames = new Set<string>()
  for (const dep of parsed.configDeps) {
    if (dep.includes.includes('patchedDependencies')) {
      patchIncludedNames.add(dep.name)
    }
  }
  for (const inc of parsed.topLevelIncludes) {
    if (!inc.includes.includes('patchedDependencies')) {
      continue
    }
    if (isLocalIncludePath(inc.name)) {
      const localAbs = path.resolve(configDir, inc.name)
      const relToRoot = path.relative(resolvedRoot, localAbs)
      const escapesRoot =
        relToRoot.startsWith('..') || path.isAbsolute(relToRoot)
      if (escapesRoot || !existsSync(localAbs)) {
        violations.push({
          file: configRelPath,
          rule: 'patch-missing-file',
          message: `include entry "${inc.name}" references a missing or out-of-repo patch config file.`,
        })
      } else {
        violations.push(
          ...checkWorkspacePatchDeclarations(
            rootDir,
            toPosix(relToRoot),
            visited,
          ),
        )
      }
      continue
    }
    patchIncludedNames.add(inc.name)
  }
  for (const name of patchIncludedNames) {
    const dep = depByName.get(name)
    if (!dep || !dep.hasIntegrity) {
      violations.push({
        file: configRelPath,
        rule: 'patch-config-dep-unverified',
        message: `configDependencies entry "${name}" includes patchedDependencies without a pinned integrity hash (+sha512-... or +sha256-...).`,
      })
    }
  }
  if (parsed.invalidRules) {
    violations.push({
      file: configRelPath,
      rule: 'patch-invalid-unused',
      message:
        'patchedDependencies.rules must be a mapping of package specs to patch entries.',
    })
  }
  if (parsed.defaultUnused) {
    if (!parsed.hasRules) {
      violations.push({
        file: configRelPath,
        rule: 'patch-invalid-unused',
        message:
          'patchedDependencies.unused requires patchedDependencies.rules; move patch entries under patchedDependencies.rules.',
      })
    }
    if (!VALID_PATCHED_UNUSED_MODES.has(parsed.defaultUnused.value)) {
      violations.push({
        file: configRelPath,
        rule: 'patch-invalid-unused',
        message: `patchedDependencies.unused "${parsed.defaultUnused.value}" must be "error", "warn", or "ignore".`,
      })
    }
  }
  for (const patch of parsed.patches) {
    if (parsed.hasRules && !patch.inRules) {
      violations.push({
        file: configRelPath,
        rule: 'patch-invalid-unused',
        message: `patchedDependencies["${patch.spec}"] must be nested under patchedDependencies.rules when patchedDependencies.rules is used.`,
      })
    }
    validateDeclaredPatchEntry(
      rootDir,
      configRelPath,
      configDir,
      patch,
      violations,
    )
  }
  return violations
}

export function checkPatches(
  rootDir = REPO_ROOT,
  relRoots: readonly string[] = [
    'patches',
    'template/base/universal/patches',
    'packages/security-patches/patches',
  ],
): PatchesSummary {
  const index = getActiveRepoFileIndex(rootDir)
  const files: string[] = []
  for (const relRoot of relRoots) {
    const absRoot = path.resolve(rootDir, relRoot)
    if (!index && !existsSync(absRoot)) {
      continue
    }
    collectFiles(rootDir, absRoot, rel => rel.endsWith('.patch'), files, true)
  }
  const unique = [...new Set(index ? files : files.map(toPosix))].toSorted()
  const cleanScope = openCleanBlobScope(rootDir, index, 'patches')
  const violations: PatchViolation[] = []
  for (const relFile of unique) {
    if (cleanScope?.isClean(relFile)) {
      continue
    }
    const hits = checkPatchContent(relFile, readTextCached(rootDir, relFile))
    if (hits.length === 0) {
      cleanScope?.markClean(relFile)
    } else {
      violations.push(...hits)
    }
  }
  cleanScope?.flush()
  violations.push(...checkWorkspacePatchDeclarations(rootDir))
  const secConfigRel = 'packages/security-patches/patches/config.yaml'
  if (hasRepoFile(rootDir, secConfigRel)) {
    violations.push(...checkWorkspacePatchDeclarations(rootDir, secConfigRel))
  }
  return {
    ok: violations.length === 0,
    checkedPatches: unique.length,
    violations,
  }
}

export function runCheckPatchesCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkPatches(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Patches check passed (${summary.checkedPatches} patch file(s) verified).`,
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] ${v.file}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Validate patches/ unified diff integrity, pnpm v12.30+ patchedDependencies metadata, and configDependencies patch integrity',
  help: 'Usage: node check-patches.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckPatchesCli, meta)
}
