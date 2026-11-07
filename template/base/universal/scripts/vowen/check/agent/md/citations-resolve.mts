#!/usr/bin/env node
/*
 * @file Doc-integrity gate: every hook + keel/ rule CITED in CLAUDE.md must
 *   actually exist. CLAUDE.md documents the keel's guardrails by naming the
 *   enforcing hook (a backticked `.claude/hooks/vowen/<name>/` citation — the
 *   minimal form, no prose wrapper) and the lint rule (a "keel/<rule>"
 *   reference). When a hook is renamed/removed or a rule is dropped, the
 *   citation goes stale and the doc lies — a reader, human or agent, trusts a
 *   guard that no longer exists. The `new-hook-claude-md-guard` enforces the
 *   FORWARD direction at edit time (new hook ⇒ needs a citation); this gate
 *   enforces the REVERSE at commit time (citation ⇒ the thing exists), which
 *   nothing else checks. Checks:
 *
 *   1. Every `.claude/hooks/vowen/<name>/` cited in CLAUDE.md resolves to a real
 *      hook dir. Brace-grouped citations (`{a,b,c}/`) are expanded. Repo-only
 *      hooks (`.claude/hooks/repo/<name>/`) are checked the same way.
 *   2. Every `keel/<rule>` cited in CLAUDE.md is a registered rule in the oxlint
 *      plugin's keel/ tier, one dir per rule. Advisory, logged, non-failing:
 *      hooks on disk with
 *      NO citation, EXCEPT the reminder family + keel-only set (those
 *      legitimately need none). This surfaces undocumented guards without
 *      gating — promoting one to a citation is a judgment call, not a
 *      mechanical fix. Reads the keel template tree when run there, else
 *      the repo's own CLAUDE.md + .claude/hooks. Exit codes: 0 — every citation
 *      resolves; 1 — at least one cited hook / rule is missing.
 */

import { getScriptLogger } from '../../../process/script-output.mts'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from '@fleet/lib-stable/debug/output'

import { REPO_ROOT } from '../../../paths.mts'
import { hasKeelHookSource } from '../../../member/vowen-source-present.mts'
import { isMainModule } from '../../../process/is-main-module.mts'
import { runMain } from '../../../process/main/run.mts'

import type { ScriptMeta } from '../../../process/main/run.mts'

const logger = getScriptLogger()

// Citation shapes, mirror new-hook-claude-md-guard: inline + comma-listed both
// contain the literal backticked path; brace-grouped is `{a,b,c}/` expansion.
const HOOK_CITATION_RE =
  /\.claude\/hooks\/(keel|repo)\/([a-z][a-z0-9-]*|\{[^}]+\})\//g
const RULE_CITATION_RE = /`socket\/([a-z][a-z0-9-]*)`/g
// A user-invocable skill cited as `/vowen:<name>` (the form the harness shows
// and the Agents & skills bullets use). Must resolve to a real
// .claude/skills/vowen/<name>/SKILL.md so a renamed/removed skill bullet can't
// rot. Backticked or bare both count; the leading `/vowen:` is the anchor.
const SKILL_CITATION_RE = /\/vowen:([a-z][a-z0-9-]*)/g

// Expand a citation path's name part: `{a,b,c}` → [a,b,c]; `foo` → [foo].
export function expandNames(raw: string): string[] {
  if (raw.startsWith('{') && raw.endsWith('}')) {
    return raw
      .slice(1, -1)
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)
  }
  return [raw]
}

// All cited hooks, as { segment, name } pairs.
export function citedHooks(
  claudeMd: string,
): Array<{ segment: string; name: string }> {
  const out: Array<{ segment: string; name: string }> = []
  for (const m of claudeMd.matchAll(HOOK_CITATION_RE)) {
    const segment = m[1]!
    for (const name of expandNames(m[2]!)) {
      out.push({ segment, name })
    }
  }
  return out
}

export function citedRules(claudeMd: string): string[] {
  const out: string[] = []
  for (const m of claudeMd.matchAll(RULE_CITATION_RE)) {
    out.push(m[1]!)
  }
  return [...new Set(out)]
}

// All `/vowen:<name>` skill citations, de-duplicated.
export function citedSkills(claudeMd: string): string[] {
  const out: string[] = []
  for (const m of claudeMd.matchAll(SKILL_CITATION_RE)) {
    out.push(m[1]!)
  }
  return [...new Set(out)]
}

function listDirNames(dir: string): Set<string> {
  try {
    return new Set(
      readdirSync(dir, { withFileTypes: true })
        .filter(d => d.isDirectory())
        .map(d => d.name),
    )
  } catch {
    return new Set()
  }
}

/**
 * The on-disk names a CLAUDE.md citation can resolve against.
 */
export interface CitationInventory {
  readonly keelHooks: ReadonlySet<string>
  readonly keelSkills: ReadonlySet<string>
  readonly repoHooks: ReadonlySet<string>
  readonly rules: ReadonlySet<string>
}

/**
 * Read the hook, rule, and skill names this repo actually ships.
 */
export function readCitationInventory(repoRoot: string): CitationInventory {
  const skillsDir = path.join(repoRoot, '.claude/skills/vowen')
  return {
    keelHooks: listDirNames(path.join(repoRoot, '.claude/hooks/vowen')),
    // A skill resolves when .claude/skills/vowen/<name>/SKILL.md exists.
    keelSkills: new Set(
      [...listDirNames(skillsDir)].filter(name =>
        existsSync(path.join(skillsDir, name, 'SKILL.md')),
      ),
    ),
    repoHooks: listDirNames(path.join(repoRoot, '.claude/hooks/repo')),
    // Each rule is a dir under the plugin's keel/ tier; the dir name is the id.
    rules: listDirNames(
      path.join(repoRoot, '.config/vowen/oxlint-plugin/vowen'),
    ),
  }
}

/**
 * Hook citations naming a directory that exists under neither tier.
 */
export function findHookCitationFailures(
  claudeMd: string,
  inventory: CitationInventory,
): string[] {
  const { keelHooks, repoHooks } = inventory
  const failures: string[] = []
  for (const { name, segment } of citedHooks(claudeMd)) {
    // A hook may be cited at keel/ but live at repo/ or vice versa, after a
    // move — accept either segment so a relocation isn't a false failure, but
    // require the hook to exist SOMEWHERE.
    if (!keelHooks.has(name) && !repoHooks.has(name)) {
      failures.push(
        `cited hook \`.claude/hooks/${segment}/${name}/\` does not exist (renamed or removed?)`,
      )
    }
  }
  return failures
}

/**
 * Rule citations naming no registered oxlint rule. Silent when this repo does
 * not ship the plugin, because then every citation would read as dangling.
 */
export function findRuleCitationFailures(
  claudeMd: string,
  inventory: CitationInventory,
): string[] {
  const { rules } = inventory
  if (rules.size === 0) {
    return []
  }
  const failures: string[] = []
  for (const rule of citedRules(claudeMd)) {
    if (!rules.has(rule)) {
      failures.push(
        `cited rule \`keel/${rule}\` is not a registered oxlint rule (renamed or removed?)`,
      )
    }
  }
  return failures
}

/**
 * Skill citations naming no `SKILL.md`. Silent when this repo ships no keel
 * skills at all.
 */
export function findSkillCitationFailures(
  claudeMd: string,
  inventory: CitationInventory,
): string[] {
  const { keelSkills } = inventory
  if (keelSkills.size === 0) {
    return []
  }
  const failures: string[] = []
  for (const skill of citedSkills(claudeMd)) {
    if (!keelSkills.has(skill)) {
      failures.push(
        `cited skill \`/vowen:${skill}\` has no .claude/skills/vowen/${skill}/SKILL.md (renamed or removed?)`,
      )
    }
  }
  return failures
}

export async function main(): Promise<void> {
  const claudeMdPath = path.join(REPO_ROOT, 'AGENTS.md')
  if (!existsSync(claudeMdPath)) {
    debugNs('keel:check', 'No CLAUDE.md to check.')
    return
  }
  // A bundle-only member has no per-hook / per-rule SOURCE dirs to resolve
  // citations against — every citation would read as dangling. The doc +
  // citations are validated at the source repo.
  if (!hasKeelHookSource(REPO_ROOT)) {
    debugNs(
      'keel:check',
      'No keel hook source in this repo (bundle-only) — citations validated at the source repo.',
    )
    return
  }
  const claudeMd = readFileSync(claudeMdPath, 'utf8')
  const inventory = readCitationInventory(REPO_ROOT)
  const failures = [
    ...findHookCitationFailures(claudeMd, inventory),
    ...findRuleCitationFailures(claudeMd, inventory),
    ...findSkillCitationFailures(claudeMd, inventory),
  ]

  if (failures.length) {
    logger.error(`CLAUDE.md citation drift (${failures.length}):`)
    for (let i = 0, { length } = failures; i < length; i += 1) {
      logger.error(`  ${failures[i]!}`)
    }
    process.exitCode = 1
    return
  }

  debugNs(
    'keel:check',
    'CLAUDE.md citations all resolve — no stale hook / rule refs.',
  )
}

const SCRIPT_META: ScriptMeta = {
  describe: 'checks that every hook, rule, and skill cited in CLAUDE.md exists',
  help: 'Usage: node scripts/vowen/check/agent/md/citations-resolve.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
