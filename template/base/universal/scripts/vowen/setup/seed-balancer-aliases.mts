#!/usr/bin/env node
/*
 * @file `setup:balancer-aliases` — seed the offload tier aliases into an
 *   opted-in repo's `.claude/settings.local.json`.
 *
 *   The model-fallback hook now persists routing PER-REPO, to the gitignored
 *   `settings.local.json`, and it only heals a tier whose value is already one
 *   of the managed offload models. A freshly opted-in repo has an empty local
 *   file, so `managedTiers` is empty and offload never engages. This step
 *   writes the ideal aliases once, giving the hook managed values to heal from.
 *
 *   OPT-IN GATED. Only a repo whose committed `.claude/settings.json` carries
 *   `env.AI_BALANCER_ENABLED` truthy is seeded; a connectors repo is left
 *   untouched so its plain login keeps loading. IDEMPOTENT and NON-CLOBBERING:
 *   a tier the operator already set (to the ideal, a healed rung, or a value of
 *   their own) is left alone; only an ABSENT key is written. No secret is ever
 *   written here — the Fireworks key lives in the keychain, never the tree.
 *
 *   Usage: node scripts/vowen/setup/seed-balancer-aliases.mts [--check]
 */

import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import process from 'node:process'

import { envAsBoolean } from '@fleet/lib-stable/env/boolean'
import { getScriptLogger } from '../process/script-output.mts'

import { isPlainObject } from '@fleet/lib-stable/objects/predicates'

import {
  idealSeedEnv,
  modelPickerRows,
  repoSettingsLocalPath,
} from '../../../.claude/hooks/vowen/model-fallback/index.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'
import { sharedClaudeSettingsJsonPath } from '../paths/util.mts'

const logger = getScriptLogger()

/**
 * Whether the repo's committed settings opt in to balancer routing. Read from
 * the tracked `.claude/settings.json` (never `process.env`, which a plain
 * `node` run does not carry the Claude Code `env` block into).
 */
export function repoOptsIntoBalancer(repoRoot: string): boolean {
  try {
    const settings: unknown = JSON.parse(
      readFileSync(sharedClaudeSettingsJsonPath(repoRoot), 'utf8'),
    )
    if (!isPlainObject(settings)) {
      return false
    }
    const env = settings['env']
    return isPlainObject(env) && envAsBoolean(env['AI_BALANCER_ENABLED'])
  } catch {
    return false
  }
}

/**
 * The keys the seed would add, given a repo-local env already on disk. A key
 * already present is NOT reseeded, so a healed or hand-set alias survives.
 */
export function pendingSeedKeys(
  localEnv: Record<string, unknown>,
  seed: Record<string, string> = idealSeedEnv(),
): string[] {
  const out: string[] = []
  const keys = Object.keys(seed)
  for (let i = 0, { length } = keys; i < length; i += 1) {
    const key = keys[i]!
    if (!(key in localEnv)) {
      out.push(key)
    }
  }
  return out
}

/**
 * Seed the ideal aliases into `<repoRoot>/.claude/settings.local.json` when the
 * repo opts in. Returns the keys written, or an empty list when the repo does
 * not opt in or every key is already present. `check` reports without writing.
 */
export function setupBalancerAliases(
  repoRoot: string,
  options?: { check?: boolean | undefined } | undefined,
): string[] {
  const opts = { __proto__: null, ...options } as {
    check?: boolean | undefined
  }
  if (!repoOptsIntoBalancer(repoRoot)) {
    return []
  }
  const localPath = repoSettingsLocalPath(repoRoot)
  let doc: Record<string, unknown> = {}
  if (existsSync(localPath)) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(localPath, 'utf8'))
      if (isPlainObject(parsed)) {
        doc = parsed
      }
    } catch {
      // A hand-corrupted local file is the operator's to fix; refuse to
      // overwrite it wholesale.
      return []
    }
  }
  const envRaw = doc['env']
  const localEnv: Record<string, unknown> = isPlainObject(envRaw) ? envRaw : {}
  if (
    'AI_BALANCER_ENABLED' in localEnv &&
    !envAsBoolean(localEnv['AI_BALANCER_ENABLED'])
  ) {
    return []
  }
  const seed = idealSeedEnv()
  const pending = pendingSeedKeys(localEnv, seed)
  // A provider rung names a model id Claude Code's catalog does not carry, and
  // an unrecognized tier value is refused before dispatch. The rows declare
  // each one with `behavesAs`, so the ladder's own ideals stay selectable.
  const seedsPicker = !isPlainObject(doc['modelPicker'])
  if (seedsPicker) {
    pending.push('modelPicker')
  }
  if (pending.length === 0 || opts.check) {
    return pending
  }
  for (let i = 0, { length } = pending; i < length; i += 1) {
    const key = pending[i]!
    const value = seed[key]
    if (value !== undefined) {
      localEnv[key] = value
    }
  }
  if (seedsPicker) {
    doc['modelPicker'] = { options: modelPickerRows() }
  }
  doc['env'] = localEnv
  const scratch = `${localPath}.${process.pid}.tmp`
  writeFileSync(scratch, `${JSON.stringify(doc, null, 2)}\n`, 'utf8')
  renameSync(scratch, localPath)
  return pending
}

export function main(): void {
  const check = process.argv.includes('--check')
  const pending = setupBalancerAliases(REPO_ROOT, { check })
  if (pending.length === 0) {
    // Silent: not opted in, or already seeded — the ordinary path.
    return
  }
  logger.log(
    check
      ? `setup:balancer-aliases: ${String(pending.length)} alias(es) would be seeded into .claude/settings.local.json.`
      : `setup:balancer-aliases: seeded ${String(pending.length)} alias(es) into .claude/settings.local.json.`,
  )
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'seed the offload tier aliases into an opted-in repo settings.local.json',
  help: `Usage: node scripts/vowen/setup/seed-balancer-aliases.mts [--check]

Seeds the ideal ANTHROPIC_DEFAULT_*_MODEL aliases into the gitignored
.claude/settings.local.json when the repo opts in via env.AI_BALANCER_ENABLED.
Non-clobbering: only absent keys are written. --check reports without writing.`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
