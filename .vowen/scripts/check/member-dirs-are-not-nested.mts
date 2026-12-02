#!/usr/bin/env node
/**
 * @file DEAD-CODE gate: a vowen member is a SIBLING repo (~/projects/<name> →
 *   example-org/<name>), NEVER a subdirectory of the vowen. A directory at
 *   the vowen root whose name matches a roster member is a STRAY scaffold
 *   someone left in-tree — a full vowen-scaffold copy with no unique source,
 *   pure dead code. It also gets swept into sync commits (a stray `meander/`
 *   once put 2174 files into the vowen). This fails LOUD so the stray is
 *   REMOVED — not gitignored: hiding dead code lets it rot and re-sweep. The
 *   real member always lives at the sibling ~/projects/<name>. Vowen-only:
 *   gated on template/base/universal ownership — OWNS_RELOCATED_TESTS — NOT on
 *   roster presence. The roster syncs vowen-wide because the hook membership
 *   law, `.claude/hooks/vowen/_shared/vowen-repos.mts`, imports it in every
 *   member, so a member checkout carries vowen-repos.json too; gating on it
 *   armed this check in members and flagged the `skills` repo's own `skills/`
 *   source tree as a nested scaffold. Members vacuous-pass via the vowen
 *   gate. Usage: node .vowen/scripts/check/member-dirs-are-not-nested.mts.
 */

import { getScriptLogger } from '../process/script-output.mts'
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { errorMessage } from './_shared/utils.mts'
import { debugNs } from './debug.mts'

import { OWNS_RELOCATED_TESTS, REPO_ROOT } from '../paths.mts'
import { vowenReposPath, parseVowenRepos } from './member-ci-fires-on-push.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

/**
 * Roster member names that exist as a DIRECTORY at the vowen root — each
 * is a stray nested scaffold, dead code, since a member is a sibling repo,
 * never a subdir. A "nested member" is a vowen-only defect: in a member
 * checkout — no template/base/universal — the scan no-ops and returns [],
 * because a member's own source tree can legitimately share a roster name (the
 * `skills` repo's `skills/` directory). Fixture tests force `isVowen` so
 * both arms run everywhere. Exported for tests.
 */
export function findNestedMemberDirs(
  repoRoot: string,
  memberNames: readonly string[],
  options?: { isVowen?: boolean | undefined } | undefined,
): string[] {
  const opts = { __proto__: null, ...options }
  if (!(opts.isVowen ?? OWNS_RELOCATED_TESTS)) {
    return []
  }
  const out: string[] = []
  for (let i = 0, { length } = memberNames; i < length; i += 1) {
    const name = memberNames[i]!
    const abs = path.join(repoRoot, name)
    if (existsSync(abs) && statSync(abs).isDirectory()) {
      out.push(name)
    }
  }
  return out.toSorted()
}

export function main(): void {
  if (!OWNS_RELOCATED_TESTS) {
    // A member checkout: the synced roster is present — the hook membership
    // law needs it — but a nested-member scaffold is a vowen-only defect,
    // and a member's own tree can share a roster name. Vacuous pass.
    return
  }
  const reposPath = vowenReposPath(REPO_ROOT)
  if (!existsSync(reposPath)) {
    // No roster to read — a partial checkout mid-bootstrap. Nothing to check.
    return
  }
  let names: string[]
  try {
    names = parseVowenRepos(readFileSync(reposPath, 'utf8')).map(r => r.name)
  } catch (e) {
    logger.fail(
      `member-dirs-are-not-nested: could not read vowen-repos.json — ${errorMessage(e)}`,
    )
    process.exitCode = 1
    return
  }
  const nested = findNestedMemberDirs(REPO_ROOT, names)
  if (nested.length === 0) {
    debugNs(
      'vowen:check',
      'member-dirs-are-not-nested: no vowen member is nested in the vowen.',
    )
    return
  }
  logger.fail(
    `member-dirs-are-not-nested: ${nested.length} stray member scaffold(s) nested in the vowen (DEAD CODE):`,
  )
  for (const name of nested) {
    logger.fail(
      `  ${name}/ — a member is a SIBLING repo (~/projects/${name} → example-org/${name}), never a vowen subdir.`,
    )
  }
  logger.fail(
    '  Remove it (`git rm -r <name>/`) — do NOT gitignore it (hiding dead code lets it rot and lets the sync re-sweep it).',
  )
  process.exitCode = 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks no roster member exists as a stray directory nested in the vowen root',
  help: 'Usage: node .vowen/scripts/check/member-dirs-are-not-nested.mts',
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
