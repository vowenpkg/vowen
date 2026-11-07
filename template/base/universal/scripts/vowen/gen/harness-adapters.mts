#!/usr/bin/env node
import { migrateRuleFile } from './harness-adapters/rule-file-migration.mts'
/**
 * @file Generate the cross-harness rule adapters for a keel repo so the repo's
 *   CLAUDE.md governs every AI host, not just Claude Code. Each host reads its
 *   rules from a host-named path; this emits a thin adapter at each. Adapters
 *   are MEMBER-GENERATED, run per-repo, per-platform, and gitignored, NOT
 *   tracked. Why member-side: a tracked symlink is checked out as a plain text
 *   file on Windows (without `core.symlinks` + privilege), so it would hold the
 *   literal target path instead of the rules. Generating on the member's own OS
 *   yields a real symlink on mac/linux and a regular pointer file on Windows.
 *   Plain-markdown hosts (AGENTS.md, Windsurf, Cline, Copilot) get a relative
 *   symlink to ./CLAUDE.md, pointer-file fallback on Windows. Cursor + Kiro
 *   need frontmatter, so they get a small generated file pointing at CLAUDE.md
 *   (no content copied — DRY). Usage: node
 *   scripts/vowen/gen/harness-adapters.mts [--check], no flag, create/repair
 *   the adapters in place. --check report drift (missing / wrong target /
 *   stale) without writing; exit 1 if any. Used by the check-only twin.
 */

import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
} from 'node:fs'
import path from 'node:path'
import {
  ADAPTERS,
  POINTER_BODY,
  renderAdapterCopy,
} from './harness-adapters/catalog.mts'
import type { Adapter } from './harness-adapters/catalog.mts'
import {
  findAgentAdapterDrift,
  writeAgentAdapters,
} from './harness-adapters/agents.mts'
import {
  findOpenCodeRuleInstructionDrift,
  writeOpenCodeRuleInstructions,
} from './harness-adapters/instructions.mts'
import process from 'node:process'

import { readOpencodeShellAskRules } from '../setup/opencode/run.mts'
import { strictDeleteSync } from '../fs/strict.mts'
import { getScriptLogger } from '../process/script-output.mts'

import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { writeThroughMirrorLock } from '../fs/mirror-lock.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

// The canonical rule file every adapter points at.
const RULES_FILE = 'AGENTS.md'

export { ADAPTERS } from './harness-adapters/catalog.mts'
export type { Adapter } from './harness-adapters/catalog.mts'

// Relative POSIX symlink target from the adapter's directory to CLAUDE.md.
// e.g. `.windsurf/rules/socket.md` -> `../../CLAUDE.md`; `AGENTS.md` ->
// `CLAUDE.md`.
export function symlinkTarget(dest: string): string {
  const fromDir = path.posix.dirname(dest)
  return path.posix.relative(fromDir, RULES_FILE)
}

function renderCopiedAdapter(
  adapter: Extract<Adapter, { kind: 'copy' }>,
): string {
  return renderAdapterCopy(adapter, readFileSync(adapter.src, 'utf8'))
}

// Create, or repair, one adapter, idempotently. Symlink hosts get a real
// symlink; on Windows without symlink privilege (`EPERM`/`ENOSYS`) they fall
// back to a regular pointer file so the adapter still works.
export function writeAdapter(repoRoot: string, adapter: Adapter): void {
  migrateRuleFile(repoRoot)
  const destAbs = path.join(repoRoot, adapter.dest)
  mkdirSync(path.dirname(destAbs), { recursive: true })
  // Remove any existing form first, symlink, file, or stale, so re-runs are
  // idempotent across a symlink <-> pointer-file flip.
  strictDeleteSync(destAbs, { base: repoRoot })
  if (adapter.kind === 'file') {
    writeThroughMirrorLock(destAbs, adapter.content)
    return
  }
  if (adapter.kind === 'copy') {
    writeThroughMirrorLock(destAbs, renderCopiedAdapter(adapter))
    return
  }
  const target = symlinkTarget(adapter.dest)
  try {
    symlinkSync(target, destAbs)
  } catch (e) {
    // Windows without symlink privilege throws EPERM (ENOSYS on some
    // filesystems); fall back to a regular pointer file so the adapter works.
    const code = (e as { code?: unknown | undefined } | null)?.code
    if (code === 'ENOSYS' || code === 'EPERM') {
      writeThroughMirrorLock(destAbs, POINTER_BODY)
      return
    }
    throw e
  }
}

export function toPosix(p: string): string {
  return normalizePath(p)
}

// Report adapters that are missing, point at the wrong target, or whose
// generated content is stale. A symlink host is in sync if it is a symlink to
// the expected target OR, Windows fallback, a regular file holding POINTER_BODY.
export function findDrift(repoRoot: string): string[] {
  const drift: string[] = []
  for (let i = 0, { length } = ADAPTERS; i < length; i += 1) {
    const adapter = ADAPTERS[i]!
    const destAbs = path.join(repoRoot, adapter.dest)
    if (!existsSync(destAbs)) {
      drift.push(`missing adapter: ${adapter.dest}`)
      continue
    }
    if (adapter.kind === 'file') {
      if (readFileSync(destAbs, 'utf8') !== adapter.content) {
        drift.push(`stale adapter content: ${adapter.dest}`)
      }
      continue
    }
    if (adapter.kind === 'copy') {
      if (readFileSync(destAbs, 'utf8') !== renderCopiedAdapter(adapter)) {
        drift.push(`stale adapter content: ${adapter.dest}`)
      }
      continue
    }
    const stats = lstatSync(destAbs)
    if (stats.isSymbolicLink()) {
      const got = toPosix(readlinkSync(destAbs))
      const want = symlinkTarget(adapter.dest)
      if (got !== want) {
        drift.push(
          `wrong symlink target: ${adapter.dest} -> ${got} (want ${want})`,
        )
      }
    } else if (readFileSync(destAbs, 'utf8') !== POINTER_BODY) {
      drift.push(
        `adapter is neither a symlink nor the pointer fallback: ${adapter.dest}`,
      )
    }
  }
  return drift
}

/**
 * Write every cross-harness adapter into `repoRoot`, answering how many landed.
 *
 * Split out of `main` so a caller that is not a CLI — `prepare`, which runs
 * this on every install — shares the write loop instead of re-implementing it,
 * and does not inherit `main`'s `--check` argv sniffing. Answers 0 when the
 * repo has no rules file to adapt, which is the no-op a member hits before its
 * payload is fetched.
 */
export function writeAllAdapters(repoRoot: string): number {
  migrateRuleFile(repoRoot)
  if (!existsSync(path.join(repoRoot, RULES_FILE))) {
    return 0
  }
  for (let i = 0, { length } = ADAPTERS; i < length; i += 1) {
    writeAdapter(repoRoot, ADAPTERS[i]!)
  }
  writeOpencodePermissions(repoRoot)
  const report = writeAgentAdapters(repoRoot)
  const instructionReport = writeOpenCodeRuleInstructions(repoRoot)
  report.unavailable.forEach(item => {
    logger.log(
      `[gen/harness-adapters] ${item.target} agent ${item.name} unavailable: ${item.reason}`,
    )
  })
  instructionReport.scopedRules.forEach(rule => {
    logger.log(
      `[gen/harness-adapters] ${rule.source} remains task-scoped; ${rule.paths.join(', ')} has no exact OpenCode instruction-loading equivalent.`,
    )
  })
  if (instructionReport.skipped) {
    logger.log(
      '[gen/harness-adapters] OpenCode rule instructions skipped because opencode.json is preserved.',
    )
  }
  return ADAPTERS.length + report.outputs.length
}

/**
 * The shell rules that make a tree-removing command PAUSE for the operator.
 *
 * WHY THIS EXISTS. A checkout of this keel was deleted mid-session more than
 * once. The log named the reason: OpenCode evaluated `rm -rf keel`
 * and answered `allow`, because the repo shipped no rules and an unmatched
 * action defaults to the host's own policy. The keel's Bash guard blocks the
 * same command, but it can only run once the payload is on disk, and the
 * command that removes the payload is the one that outruns it.
 *
 * `ask` rather than `deny`: removing a tree is legitimate work, and a rule the
 * operator cannot satisfy gets deleted rather than obeyed. A pause is the
 * point.
 *
 * Each resource is wrapped in `*` because a shell resource is the COMPLETE raw
 * command string and a pattern must match all of it, so a bare `rm -rf *` would
 * miss `cd somewhere && rm -rf target`. The last matching rule wins, so these
 * sit after any allow the member configures.
 */
export const OPENCODE_SHELL_ASK_RULES: readonly string[] =
  readOpencodeShellAskRules()

function migrateOpencodePermissions(
  config: Record<string, unknown>,
  permission: Record<string, unknown>,
): void {
  // OpenCode 1 requires this shape; OpenCode 2 normalizes it on load.
  // Preserve ordered native rules when converting previously generated files.
  if (Array.isArray(config['permissions'])) {
    for (const rule of config['permissions']) {
      if (
        !isPlainObject(rule) ||
        typeof rule['action'] !== 'string' ||
        typeof rule['resource'] !== 'string' ||
        !['allow', 'ask', 'deny'].includes(String(rule['effect']))
      ) {
        throw new TypeError(
          'Cannot migrate opencode.json permissions: expected action, resource, and effect. Repair the permission rule before regenerating adapters.',
        )
      }
      const action =
        rule['action'] === 'shell'
          ? 'bash'
          : rule['action'] === 'subagent'
            ? 'task'
            : rule['action']
      if (
        (action === '*' && Object.keys(permission).some(key => key !== '*')) ||
        (action !== '*' && /[?*]/.test(action))
      ) {
        throw new TypeError(
          'Cannot migrate opencode.json permissions: wildcard action ordering cannot be preserved. Convert these rules to explicit tool permissions first.',
        )
      }
      const previous = permission[action]
      const resources: Record<string, unknown> = isPlainObject(previous)
        ? { __proto__: null, ...previous }
        : typeof previous === 'string'
          ? { __proto__: null, '*': previous }
          : { __proto__: null }
      delete resources[rule['resource']]
      resources[rule['resource']] = rule['effect']
      permission[action] = resources
    }
    delete config['permissions']
  }
}

function deniesAllResources(value: unknown): boolean {
  return value === 'deny' || (isPlainObject(value) && value['*'] === 'deny')
}

/**
 * Merge the ask-rules into the member's `opencode.json`, preserving every other
 * field.
 *
 * Malformed files remain untouched so regeneration cannot discard user rules.
 */
export function writeOpencodePermissions(repoRoot: string): void {
  const configPath = path.join(repoRoot, 'opencode.json')
  const parsed: unknown = existsSync(configPath)
    ? JSON.parse(readFileSync(configPath, 'utf8'))
    : {}
  if (!isPlainObject(parsed)) {
    throw new TypeError(
      'Cannot update opencode.json: expected an object. Repair the config before regenerating adapters.',
    )
  }
  const config: Record<string, unknown> = { ...parsed }
  config['$schema'] ??= 'https://opencode.ai/config.json'
  const permission: Record<string, unknown> = isPlainObject(
    config['permission'],
  )
    ? { __proto__: null, ...config['permission'] }
    : typeof config['permission'] === 'string'
      ? { __proto__: null, '*': config['permission'] }
      : { __proto__: null }
  migrateOpencodePermissions(config, permission)
  const previousBash = permission['bash']
  if (
    !deniesAllResources(permission['*']) &&
    !deniesAllResources(previousBash)
  ) {
    const bash: Record<string, unknown> = isPlainObject(previousBash)
      ? { __proto__: null, ...previousBash }
      : typeof previousBash === 'string'
        ? { __proto__: null, '*': previousBash }
        : { __proto__: null }
    const defaults: Record<string, unknown> = { __proto__: null }
    for (let i = 0, { length } = OPENCODE_SHELL_ASK_RULES; i < length; i += 1) {
      const resource = OPENCODE_SHELL_ASK_RULES[i]!
      if (!Object.hasOwn(bash, resource)) {
        defaults[resource] = 'ask'
      }
    }
    // OpenCode uses the last matching rule. Existing decisions retain their
    // order after keel defaults, including broad denials and selective allows.
    permission['bash'] = { ...defaults, ...bash }
  }
  config['permission'] = permission
  const ordered: Record<string, unknown> = {}
  const keys = Object.keys(config).toSorted()
  for (let i = 0, { length } = keys; i < length; i += 1) {
    const key = keys[i]!
    ordered[key] = config[key]
  }
  writeThroughMirrorLock(configPath, `${JSON.stringify(ordered, null, 2)}\n`)
}

export function main(): void {
  const checkOnly = process.argv.includes('--check')
  if (!checkOnly) {
    migrateRuleFile(REPO_ROOT)
  }
  if (!existsSync(path.join(REPO_ROOT, RULES_FILE))) {
    logger.log(`[gen/harness-adapters] no ${RULES_FILE} — nothing to adapt.`)
    return
  }
  if (checkOnly) {
    const drift = [
      ...findDrift(REPO_ROOT),
      ...findAgentAdapterDrift(REPO_ROOT),
      ...findOpenCodeRuleInstructionDrift(REPO_ROOT),
    ]
    if (drift.length > 0) {
      logger.fail(
        `[gen/harness-adapters] ${drift.length} adapter(s) drifted — run \`node scripts/vowen/gen/harness-adapters.mts\`:`,
      )
      for (let i = 0, { length } = drift; i < length; i += 1) {
        logger.fail(`  ${drift[i]}`)
      }
      process.exitCode = 1
      return
    }
    logger.success(
      `[gen/harness-adapters] ${ADAPTERS.length} cross-harness adapters in sync.`,
    )
    return
  }
  logger.success(
    `[gen/harness-adapters] wrote ${writeAllAdapters(REPO_ROOT)} cross-harness adapters.`,
  )
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'generate the cross-harness rule adapters that point every AI host at CLAUDE.md',
  help: `Usage: node scripts/vowen/gen/harness-adapters.mts [flags]
  --check  report adapter drift without writing; exit 1 if any`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
