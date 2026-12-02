#!/usr/bin/env node
/**
 * @file Enforce `pnpm-workspace.yaml` hygiene when present: block duplicate
 *   `packages:` entries, parent-directory traversal (`../`), plaintext
 *   `http://` URLs, Git merge conflict markers, unverified `configDependencies`
 *   entries (missing integrity hash or invalid static `include:` fields), and
 *   invalid pnpm v12.30+ `patchedDependencies` metadata (`unused` mode and
 *   `fixes` GHSA advisory IDs).
 */

import {
  DEPRECATED_CONFIG_DEP_INCLUDES,
  GHSA_ID_RE,
  VALID_CONFIG_DEP_INCLUDES,
  VALID_PATCHED_UNUSED_MODES,
  VALID_VIRTUAL_STORE_TYPES,
  parseWorkspacePatchConfig,
} from './pnpm-workspace-patches.mts'
import type {
  ParsedConfigDep,
  ParsedTopLevelInclude,
  ParsedWorkspacePatch,
  ParsedWorkspacePatchConfig,
} from './pnpm-workspace-patches.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface PnpmWorkspaceViolation {
  line: number
  rule:
    | 'workspace-duplicate-package'
    | 'workspace-parent-traversal'
    | 'workspace-plaintext-url'
    | 'workspace-conflict-marker'
    | 'workspace-config-dep-missing-integrity'
    | 'workspace-invalid-config-dep-include'
    | 'workspace-invalid-patched-unused'
    | 'workspace-invalid-patch-fixes'
    | 'workspace-invalid-virtual-store-type'
    | 'workspace-conflicting-virtual-store'
  message: string
}

export interface PnpmWorkspaceWarning {
  line: number
  rule:
    | 'workspace-deprecated-global-virtual-store'
    | 'workspace-deprecated-peer-dependency-rules'
    | 'workspace-deprecated-pnpm13-setting'
    | 'workspace-deprecated-override-var'
  message: string
}

export interface PnpmWorkspaceSummary {
  ok: boolean
  present: boolean
  violations: PnpmWorkspaceViolation[]
  warnings: PnpmWorkspaceWarning[]
}

const PLAINTEXT_URL_RE = /http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu
const CONFLICT_RE = /^(?:<<<<<<< |>>>>>>> )/u

function validateIncludeList(
  name: string,
  line: number,
  includes: readonly string[],
  label: string,
  violations: PnpmWorkspaceViolation[],
): void {
  if (includes.length === 0) {
    violations.push({
      line,
      rule: 'workspace-invalid-config-dep-include',
      message: `${label} entry "${name}" has an empty static include list.`,
    })
  }
  for (const field of includes) {
    if (!VALID_CONFIG_DEP_INCLUDES.has(field)) {
      violations.push({
        line,
        rule: 'workspace-invalid-config-dep-include',
        message: `${label} entry "${name}" includes unsupported static field "${field}".`,
      })
    }
  }
}

function validateConfigDep(
  dep: ParsedConfigDep,
  violations: PnpmWorkspaceViolation[],
): void {
  if (!dep.hasIntegrity) {
    violations.push({
      line: dep.line,
      rule: 'workspace-config-dep-missing-integrity',
      message: `configDependencies entry "${dep.name}" must pin an integrity hash (+sha512-... or +sha256-...).`,
    })
  }
  if (!dep.includeSpecified) {
    return
  }
  validateIncludeList(
    dep.name,
    dep.includeLine ?? dep.line,
    dep.includes,
    'configDependencies',
    violations,
  )
}

function validateTopLevelInclude(
  inc: ParsedTopLevelInclude,
  violations: PnpmWorkspaceViolation[],
): void {
  if (/(?:^|\/)\.\.(?:\/|$)/u.test(inc.name) || inc.name.startsWith('/')) {
    violations.push({
      line: inc.line,
      rule: 'workspace-parent-traversal',
      message: `include path "${inc.name}" traverses outside the repository root.`,
    })
  }
  validateIncludeList(inc.name, inc.line, inc.includes, 'include', violations)
}

function validatePatchEntry(
  patch: ParsedWorkspacePatch,
  violations: PnpmWorkspaceViolation[],
): void {
  if (
    patch.unused !== undefined &&
    !VALID_PATCHED_UNUSED_MODES.has(patch.unused)
  ) {
    violations.push({
      line: patch.unusedLine ?? patch.line,
      rule: 'workspace-invalid-patched-unused',
      message: `patchedDependencies["${patch.spec}"].unused "${patch.unused}" must be "error", "warn", or "ignore".`,
    })
  }
  if (!patch.fixesSpecified) {
    return
  }
  const fixLine = patch.fixesLine ?? patch.line
  if (patch.fixes.length === 0) {
    violations.push({
      line: fixLine,
      rule: 'workspace-invalid-patch-fixes',
      message: `patchedDependencies["${patch.spec}"].fixes must list at least one GHSA advisory ID.`,
    })
  }
  for (const advisory of patch.fixes) {
    if (!GHSA_ID_RE.test(advisory)) {
      violations.push({
        line: fixLine,
        rule: 'workspace-invalid-patch-fixes',
        message: `patchedDependencies["${patch.spec}"].fixes entry "${advisory}" is not a valid GHSA advisory ID (expected GHSA-xxxx-xxxx-xxxx).`,
      })
    }
  }
}

function validatePatchConfig(
  parsed: ParsedWorkspacePatchConfig,
  violations: PnpmWorkspaceViolation[],
): void {
  for (const dep of parsed.configDeps) {
    validateConfigDep(dep, violations)
  }
  for (const inc of parsed.topLevelIncludes) {
    validateTopLevelInclude(inc, violations)
  }
  if (parsed.invalidRules) {
    violations.push({
      line: parsed.invalidRules.line,
      rule: 'workspace-invalid-patched-unused',
      message:
        'patchedDependencies.rules must be a mapping of package specs to patch entries.',
    })
  }
  if (parsed.defaultUnused) {
    if (!parsed.hasRules) {
      violations.push({
        line: parsed.defaultUnused.line,
        rule: 'workspace-invalid-patched-unused',
        message:
          'patchedDependencies.unused requires patchedDependencies.rules; move patch entries under patchedDependencies.rules.',
      })
    }
    if (!VALID_PATCHED_UNUSED_MODES.has(parsed.defaultUnused.value)) {
      violations.push({
        line: parsed.defaultUnused.line,
        rule: 'workspace-invalid-patched-unused',
        message: `patchedDependencies.unused "${parsed.defaultUnused.value}" must be "error", "warn", or "ignore".`,
      })
    }
  }
  for (const patch of parsed.patches) {
    if (parsed.hasRules && !patch.inRules) {
      violations.push({
        line: patch.line,
        rule: 'workspace-invalid-patched-unused',
        message: `patchedDependencies["${patch.spec}"] must be nested under patchedDependencies.rules when patchedDependencies.rules is used.`,
      })
    }
    validatePatchEntry(patch, violations)
  }
}

function parseScalarSettingValue(raw: string): string {
  const colonIdx = raw.indexOf(':')
  if (colonIdx === -1) {
    return ''
  }
  const rest = raw
    .slice(colonIdx + 1)
    .replace(/\s+#.*$/u, '')
    .trim()
  return rest.replace(/^['"]|['"]$/gu, '')
}

const PNPM13_REMOVED_SETTINGS: ReadonlySet<string> = new Set([
  'allowBuilds',
  'onlyBuiltDependencies',
  'onlyBuiltDependenciesFile',
  'neverBuiltDependencies',
  'ignoredBuiltDependencies',
  'auditConfig',
  'auditLevel',
  'catalogPrune',
  'cleanupUnusedCatalogs',
  'dedupePeerDependents',
  'dedupePeers',
  'ignoredOptionalDependencies',
  'namedRegistries',
  'nodeExperimentalPackageMap',
  'nodePackageMapType',
  'projectScopedOptionalPeers',
  'registrySupportsTimeField',
  'sideEffectsCacheReadonly',
  'updateConfig',
  'warnUnusedOverrides',
  'useBetaCli',
  'enablePnp',
  'npmPath',
  'unsafePerm',
  'scriptsPrependNodePath',
])

export function checkPnpmWorkspaceWarnings(
  text: string,
): PnpmWorkspaceWarning[] {
  const warnings: PnpmWorkspaceWarning[] = []
  const lines = text.split(/\r?\n/u)
  let inOverrides = false
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const raw = lines[index]!
    const trimmed = raw.trim()
    if (!trimmed || trimmed.startsWith('#') || CONFLICT_RE.test(trimmed)) {
      continue
    }
    if (/^[a-zA-Z0-9_-]+\s*:/u.test(raw)) {
      inOverrides = /^overrides\s*:/u.test(raw)
    } else if (inOverrides && /^\s+[^:#\s][^:]*:\s*['"]?\$[a-zA-Z0-9_-]+['"]?/u.test(raw)) {
      warnings.push({
        line: index + 1,
        rule: 'workspace-deprecated-override-var',
        message:
          'Override "$..." variable references are removed in pnpm 13; use explicit version ranges or "catalog:" instead.',
      })
    }
    if (/^enableGlobalVirtualStore\s*:/u.test(raw)) {
      const value = parseScalarSettingValue(raw).toLowerCase()
      const replacement = value === 'false' ? 'project' : 'global'
      warnings.push({
        line: index + 1,
        rule: 'workspace-deprecated-global-virtual-store',
        message: `enableGlobalVirtualStore is deprecated and removed in pnpm 13; replace with "virtualStoreType: ${replacement}".`,
      })
    } else if (/^peerDependencyRules\s*:/u.test(raw)) {
      warnings.push({
        line: index + 1,
        rule: 'workspace-deprecated-peer-dependency-rules',
        message:
          'peerDependencyRules is deprecated and removed in pnpm 13; migrate rules to top-level overrides using ":peer" selectors.',
      })
    } else {
      const topKeyMatch = /^([a-zA-Z0-9_-]+)\s*:/u.exec(raw)
      const topKey = topKeyMatch?.[1]
      if (topKey && PNPM13_REMOVED_SETTINGS.has(topKey)) {
        warnings.push({
          line: index + 1,
          rule: 'workspace-deprecated-pnpm13-setting',
          message: `${topKey} is removed in pnpm 13; migrate to pnpm 13-aligned settings (such as permissions: for build approvals).`,
        })
      }
    }
  }
  const parsed = parseWorkspacePatchConfig(text)
  for (const dep of parsed.configDeps) {
    for (const field of dep.includes) {
      if (DEPRECATED_CONFIG_DEP_INCLUDES.has(field)) {
        warnings.push({
          line: dep.includeLine ?? dep.line,
          rule: 'workspace-deprecated-peer-dependency-rules',
          message: `configDependencies entry "${dep.name}" includes deprecated field "${field}"; prefer "overrides" with ":peer" selectors for pnpm 13 compatibility.`,
        })
      }
    }
  }
  for (const inc of parsed.topLevelIncludes) {
    for (const field of inc.includes) {
      if (DEPRECATED_CONFIG_DEP_INCLUDES.has(field)) {
        warnings.push({
          line: inc.line,
          rule: 'workspace-deprecated-peer-dependency-rules',
          message: `include entry "${inc.name}" includes deprecated field "${field}"; prefer "overrides" with ":peer" selectors for pnpm 13 compatibility.`,
        })
      }
    }
  }
  return warnings
}

export function checkPnpmWorkspaceText(text: string): PnpmWorkspaceViolation[] {
  const violations: PnpmWorkspaceViolation[] = []
  const lines = text.split(/\r?\n/u)
  const seenPackages = new Set<string>()
  let inPackages = false
  let enableGlobalVirtualStoreLine: number | undefined
  let virtualStoreTypeLine: number | undefined

  for (let index = 0, { length } = lines; index < length; index += 1) {
    const raw = lines[index]!
    const trimmed = raw.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    if (CONFLICT_RE.test(trimmed)) {
      violations.push({
        line: index + 1,
        rule: 'workspace-conflict-marker',
        message: 'Unresolved Git merge conflict marker in pnpm-workspace.yaml.',
      })
      continue
    }
    if (PLAINTEXT_URL_RE.test(trimmed)) {
      violations.push({
        line: index + 1,
        rule: 'workspace-plaintext-url',
        message:
          'Plaintext http:// URL in pnpm-workspace.yaml is forbidden; use https://.',
      })
    }
    if (/^[a-zA-Z0-9_-]+\s*:/u.test(raw)) {
      inPackages = /^packages\s*:/u.test(raw)
      if (/^enableGlobalVirtualStore\s*:/u.test(raw)) {
        enableGlobalVirtualStoreLine = index + 1
      } else if (/^virtualStoreType\s*:/u.test(raw)) {
        virtualStoreTypeLine = index + 1
        const storeType = parseScalarSettingValue(raw)
        if (!VALID_VIRTUAL_STORE_TYPES.has(storeType)) {
          violations.push({
            line: index + 1,
            rule: 'workspace-invalid-virtual-store-type',
            message: `virtualStoreType "${storeType}" must be "global" or "project".`,
          })
        }
      }
      continue
    }
    if (inPackages && trimmed.startsWith('- ')) {
      const entry = trimmed
        .slice(2)
        .trim()
        .replace(/^['"]|['"]$/gu, '')
      if (/(?:^|\/)\.\.(?:\/|$)/u.test(entry)) {
        violations.push({
          line: index + 1,
          rule: 'workspace-parent-traversal',
          message: `Workspace package pattern "${entry}" traverses outside the repository root.`,
        })
      }
      if (seenPackages.has(entry)) {
        violations.push({
          line: index + 1,
          rule: 'workspace-duplicate-package',
          message: `Duplicate workspace package entry "${entry}" in pnpm-workspace.yaml.`,
        })
      } else {
        seenPackages.add(entry)
      }
    }
  }

  if (
    enableGlobalVirtualStoreLine !== undefined &&
    virtualStoreTypeLine !== undefined
  ) {
    violations.push({
      line: virtualStoreTypeLine,
      rule: 'workspace-conflicting-virtual-store',
      message:
        'Do not set both virtualStoreType and legacy enableGlobalVirtualStore; remove enableGlobalVirtualStore.',
    })
  }

  validatePatchConfig(parseWorkspacePatchConfig(text), violations)
  return violations
}

export function checkPnpmWorkspace(rootDir = REPO_ROOT): PnpmWorkspaceSummary {
  if (!hasRepoFile(rootDir, 'pnpm-workspace.yaml')) {
    return { ok: true, present: false, violations: [], warnings: [] }
  }
  const text = readTextCached(rootDir, 'pnpm-workspace.yaml')
  const violations = checkPnpmWorkspaceText(text)
  const warnings = checkPnpmWorkspaceWarnings(text)
  return {
    ok: violations.length === 0,
    present: true,
    violations,
    warnings,
  }
}

export function runCheckPnpmWorkspaceCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkPnpmWorkspace(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else {
    for (const w of summary.warnings) {
      console.error(
        `WARN [${w.rule}] pnpm-workspace.yaml:${w.line}: ${w.message}`,
      )
    }
    if (summary.ok) {
      console.log(
        summary.present
          ? 'pnpm-workspace.yaml check passed.'
          : 'pnpm-workspace.yaml check passed (no pnpm-workspace.yaml present).',
      )
    } else {
      for (const v of summary.violations) {
        console.error(
          `FAIL [${v.rule}] pnpm-workspace.yaml:${v.line}: ${v.message}`,
        )
      }
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Validate pnpm-workspace.yaml packages, URLs, configDependencies integrity/include, and patchedDependencies unused/fixes metadata',
  help: 'Usage: node check-pnpm-workspace.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckPnpmWorkspaceCli, meta)
}
