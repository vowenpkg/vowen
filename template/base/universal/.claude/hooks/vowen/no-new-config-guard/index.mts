#!/usr/bin/env node
// Claude Code PreToolUse hook — no-new-config-guard.
//
// BLOCKS creating a NEW config-DATA file (.json / .yaml / .yml / .toml) under a
// `.config/` directory. Per-repo config flows through ONE per-member settings
// file — `.config/repo/keel.json` (the "keel settings", schema
// `scripts/vowen/vowen-schema.mts`) — as a section that each script
// reads via the schema. New single-purpose config files (contrast.json,
// docker-prebakes.json, keel-settings.json, …) fragment that config,
// drift, and blur the keel/repo tier — add a section to the keel settings
// and extend its schema instead.
//
// Only CREATION is blocked; editing an existing config is always fine. Only
// config DATA (.json/.yaml/.yml/.toml) — tooling CODE configs (`*.config.mts`,
// oxlint-plugin sources, vitest configs) are exempt. The keel settings +
// its schema are allowlisted.
//
// Bypass: `Allow new-config bypass` typed verbatim in a recent user turn (for a
// genuinely-needed new keel-wide config with no home in the settings).
//
// Fails open on hook bugs (exit 0 + stderr log).

import { existsSync } from 'node:fs'
import path from 'node:path'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import {
  chickenAndEggStandDown,
  isTemplateAuthored,
} from '../_shared/chicken-and-egg.mts'
import { isEphemeralPath } from '../_shared/ephemeral-path.mts'
import { isKeelTarget } from '../_shared/vowen-context.mts'
import { block, defineHook, editGuard, runHook } from '../_shared/guard.mts'

// The sanctioned per-member config home + its schema. Everything else new under
// `.config/` is blocked. `.vowen.json`, root dotfile alternative
// is matched by basename too.
const ALLOWED_BASENAMES: ReadonlySet<string> = new Set([
  '.vowen.json',
  // A workspace-member manifest, not config data — every oxlint-plugin rule
  // dir under `.config/vowen/oxlint-plugin/` carries one so pnpm treats the
  // rule as a workspace member.
  'package.json',
  'keel-schema.json',
  'keel.json',
  // `.config/repo/tsconfig.check.json` — the member-owned half of the
  // type-check config chain (compilerOptions.paths for a member's own
  // package aliases). Seeded empty in every member; `.config/vowen/
  // tsconfig.check.json` extends it unconditionally, so it is a required
  // per-member file, not a fragmenting new config.
  'tsconfig.check.json',
])

// Config-DATA extensions. Code configs (`.mts`/`.mjs`/`.ts`) are tooling, exempt.
const CONFIG_DATA_EXT = /\.(?:json|toml|ya?ml)$/

/**
 * Whether the path sits in a canonical template tree, where the manifest
 * rather than this guard governs which config files exist. Named export
 * because the guard's tests pin it; the shared detector makes the decision.
 */
export function isTemplateAuthoredConfig(absPath: string): boolean {
  return isTemplateAuthored(absPath)
}

export function isNewConfigViolation(absPath: string): boolean {
  // A path the keel itself governs is not a scattered per-member config, and
  // blocking one leaves its own remediation unreachable. This rule's subject
  // is a member tree growing an ad-hoc `.config/` file.
  if (isEphemeralPath(absPath) || chickenAndEggStandDown(absPath)) {
    return false
  }
  // One normalization for every separator-sensitive test below.
  const norm = normalizePath(absPath)
  // Only config DATA under a `.config/` directory, at any depth.
  if (!CONFIG_DATA_EXT.test(norm) || !norm.includes('/.config/')) {
    return false
  }
  return !ALLOWED_BASENAMES.has(path.basename(norm))
}

export function emitBlock(filePath: string): string {
  return [
    'no-new-config-guard: this creates a new standalone config file - per-repo config lives in ONE settings file, not scattered .config/ files.',
    `where: ${filePath}`,
    'fix: add a section to the keel settings file and extend its schema (`scripts/vowen/vowen-schema.mts`) instead of creating a new file.',
  ].join('\n')
}

export const check = editGuard((filePath, content, payload) => {
  void content
  if (!isNewConfigViolation(filePath)) {
    return undefined
  }
  if (!isKeelTarget(payload)) {
    return undefined
  }
  // Only block CREATION — editing an existing config file is fine.
  if (existsSync(filePath)) {
    return undefined
  }
  return block(emitBlock(filePath))
})

export const hook = defineHook({
  bypass: ['new-config'],
  bypassOptional: true,
  check,
  event: 'PreToolUse',
  matcher: ['Edit', 'Write', 'MultiEdit'],
  type: 'guard',
})

void runHook(hook, import.meta.url)
