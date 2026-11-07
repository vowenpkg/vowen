#!/usr/bin/env node
/*
 * @file Every check registered in check.mts / _shared/check-steps*.mts must exist — in the worktree
 *   AND in the git index. A pathspec-scoped commit (cascade sync, `git
 *   commit --only`) can split an atomic change: the check.mts registration
 *   lands while the new check file stays untracked, and HEAD is broken for
 *   everyone until a follow-up commit (this happened — a cascade swept a
 *   staged registration whose check file wasn't in its pathspec). The
 *   runtime failure inside `check --all` is loud but LATE: it fires after
 *   the split commit lands and starts propagating. This gate moves the
 *   signal to the actor creating the split — the index pass reads the
 *   STAGED check.mts (`git show :<path>`) and requires every registration
 *   it names to resolve in the index, so a pre-commit `check` run (or any
 *   local run with the split staged) fails before the commit exists.
 *   Covers the keel's own copy and template/base/universal/'s seed copy, each
 *   against its own tree. A REVERSE pass also fires: every keel check file
 *   must be WIRED into a runner (check-steps / package.json / workflow) or on
 *   the deferred allowlist — catching the inert-enforcer class (a tested check
 *   that no runner invokes, so it runs never). Exit codes: 0 — every
 *   registration resolves + every check is wired; 1 — a dangling registration
 *   or an unwired check.
 */

import { getScriptLogger } from '../process/script-output.mts'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from '@fleet/lib-stable/debug/output'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { gitSync } from '../git/exec.mts'

import { REPO_ROOT } from '../paths.mts'
import { OFF_RUNNER_CHECKS } from './checks-are-wired.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

// Registered checks appear as 'scripts/vowen/check/<name>.mts' string
// literals inside run() calls; repo-owned checks are discovered from
// scripts/repo/check/ at runtime and never registered by literal, so this
// is the complete registration surface.
// oxlint-disable-next-line keel/require-regex-comment -- documented above
const REGISTRATION_RE = /'(scripts\/vowen\/check\/[\w-]+\.mts)'/g

// Any reference to a keel check path, quoted or bare — used by the reverse
// gate to decide a check is WIRED into some runner (check-steps, package.json
// script, workflow, git-hook), not just the quoted check-steps registration.
// oxlint-disable-next-line keel/require-regex-comment -- documented above
const CHECK_PATH_RE = /scripts\/vowen\/check\/[\w-]+\.mts/g

// `preflight.mts` names a check through a helper that takes the BARE filename,
// so the full-path regex above cannot see it. Measured: all seven checks the
// reverse gate called orphaned were wired here, invisibly.
// oxlint-disable-next-line keel/require-regex-comment -- documented above
const CHECK_HELPER_RE = /keelCheckScript\(\s*'([\w-]+\.mts)'/g

// A registered check can compose other checks through static sibling imports.
// oxlint-disable-next-line keel/require-regex-comment -- documented above
const RELATIVE_CHECK_IMPORT_RE =
  /^[ \t]*import[^\r\n]*from\s+['"]\.\/([\w-]+\.mts)['"]/gm

/**
 * Every check path a check.mts source registers, deduplicated in order.
 */
export function extractRegisteredCheckPaths(source: string): string[] {
  const seen = new Set<string>()
  for (const m of source.matchAll(REGISTRATION_RE)) {
    seen.add(m[1]!)
  }
  return [...seen]
}

/**
 * Registrations whose check file the given resolver cannot find. Pure so
 * the worktree, index, and unit-test passes share one implementation.
 */
export function findDanglingRegistrations(
  registered: string[],
  resolves: (relPath: string) => boolean,
): string[] {
  return registered.filter(p => !resolves(p))
}

function gitShowStaged(relPath: string): string | undefined {
  const res = gitSync(['show', `:${relPath}`], {
    cwd: REPO_ROOT,
  })
  return res.status === 0 ? String(res.stdout) : undefined
}

function gitIndexPaths(): Set<string> | undefined {
  const res = gitSync(['ls-files', '--cached'], {
    cwd: REPO_ROOT,
  })
  return res.status === 0
    ? new Set(String(res.stdout).split(/\r?\n/).filter(Boolean))
    : undefined
}

// Where a tree's step modules live, newest layout first. Both spellings are
// read because the gate runs against two trees at once and a member can be a
// cascade behind the keel on the rename.
const STEP_MODULE_DIRS: ReadonlyArray<{
  readonly dir: string
  readonly prefix: string
}> = [
  { dir: 'scripts/vowen/checks', prefix: 'categories' },
  // `steps`, not `steps-`: the aggregate is `steps.mts` and the domain modules
  // are `steps-<domain>.mts`, so the prefix has to cover both spellings.
  { dir: 'scripts/vowen/checks', prefix: 'steps' },
  { dir: 'scripts/vowen/_shared', prefix: 'check-steps' },
]

// The registration surface of one tree: check.mts plus every step module.
// Discovered by prefix so a future domain split is covered without editing this
// gate. Measured: the modules moved from `_shared/check-steps*.mts` to
// `checks/steps-*.mts`, this list kept reading the old path only, and five
// wired checks read as orphaned — the gate reported the exact inert-enforcer
// class it exists to catch.
export function registrationSources(
  repoRoot: string,
  treePrefix: string,
): string[] {
  const out = [`${treePrefix}scripts/vowen/check.mts`]
  for (let i = 0, { length } = STEP_MODULE_DIRS; i < length; i += 1) {
    const { dir, prefix } = STEP_MODULE_DIRS[i]!
    const abs = path.join(repoRoot, treePrefix, dir)
    if (!existsSync(abs)) {
      continue
    }
    for (const f of readdirSync(abs)) {
      if (f.startsWith(prefix) && f.endsWith('.mts')) {
        out.push(`${treePrefix}${dir}/${f}`)
      }
    }
  }
  return out
}

// Checks that need a PUBLISHED artifact to assert anything, so no pre-publish
// runner can invoke them: `check --all` runs against source, and the version
// they audit does not exist on the registry until the publish pipeline finishes.
// Named for that reason rather than a generic "deferred" bucket — a bucket hides
// WHY, and the reverse gate has to stay loud about the ACCIDENTALLY-orphaned
// enforcer (the class that let publishable-version-is-prerelease-hint sit inert)
// while staying quiet about a category that cannot be wired pre-publish.
//
// A check exempted for any OTHER reason gets its own named section here, not a
// line in this one. That keeps each exemption's rationale readable at the
// declaration instead of buried in a per-entry string.
export const POST_PUBLISH_CHECKS: Readonly<Record<string, string>> = {
  __proto__: null,
} as unknown as Record<string, string>

// Checks that exist and pass standalone but cannot join check --all yet
// because the artifact kind(s) they would newly cover have no real gate to
// cite. artifact-gates-are-real found .claude/hooks/repo and
// .claude/skills/repo uncovered (host-owned, never cascaded — no keel hook
// gate scans them today), and artifact-gates.test.mts already asserts every
// table group has a non-empty gates list, so an honest empty-gates entry
// isn't a legal fix either. Wiring it in as-is would just move the same
// false-positive keel-wide. Un-exempt once a repo-hook structural gate
// exists to name.
export const UNCOVERED_KIND_CHECKS: Readonly<Record<string, string>> = {
  __proto__: null,
  'scripts/vowen/check/artifact-gates-are-real.mts':
    'flags .claude/hooks/repo and .claude/skills/repo as uncovered artifact kinds with no gate to name yet',
} as unknown as Record<string, string>

/**
 * Every check the reverse gate exempts, merged from the named sections above.
 * One reader, so a new section is picked up by adding it here.
 */
// A check whose matchers are known-wrong: wiring it would red-gate the keel
// on findings it cannot measure in either direction. Un-exempt once repaired.
export const PENDING_REPAIR_CHECKS: Readonly<Record<string, string>> = {
  __proto__: null,
  'scripts/vowen/check/declared-flags-have-callers.mts':
    'doc exemption misses `--flag <arg>` and buildInvocationNames matches a bare basename, so its 687 findings are unreliable both ways',
  'scripts/vowen/check/dry-run-surfaces-are-destructive.mts':
    'the entitled-surfaces data drifted both ways — stale entries name deleted files and ~28 surfaces carry --dry-run unentitled — so wiring it red-gates the keel on unreviewed judgments; repair the data, then wire it',
} as unknown as Record<string, string>

export const OFF_RUNNER_CHECK_PATHS: Readonly<Record<string, string>> =
  Object.fromEntries(
    Object.entries(OFF_RUNNER_CHECKS).map(([name, reason]) => [
      `scripts/vowen/check/${name}`,
      reason,
    ]),
  )

export const EXEMPT_CHECKS: Readonly<Record<string, string>> = {
  __proto__: null,
  ...POST_PUBLISH_CHECKS,
  ...UNCOVERED_KIND_CHECKS,
  ...PENDING_REPAIR_CHECKS,
  ...OFF_RUNNER_CHECK_PATHS,
} as unknown as Record<string, string>

// Every keel check file that exists in a tree, as `<treePrefix>scripts/vowen/
// check/<name>.mts` rel paths — the reverse gate's inventory.
export function listKeelCheckFiles(
  repoRoot: string,
  treePrefix: string,
): string[] {
  const dir = path.join(repoRoot, treePrefix, 'scripts/vowen/check')
  if (!existsSync(dir)) {
    return []
  }
  return readdirSync(dir)
    .filter(f => f.endsWith('.mts'))
    .map(f => `${treePrefix}scripts/vowen/check/${f}`)
}

// Check files that no runner references and that aren't on the deferred
// allowlist — the inert enforcers. `wired` is the set of check rel paths named
// anywhere a runner would invoke them (check-steps + check.mts + package.json +
// workflows + git-hooks); `deferred` is the reason-annotated allowlist. Pure.
export function findUnregisteredChecks(
  checkFiles: readonly string[],
  wired: ReadonlySet<string>,
  deferred: Readonly<Record<string, string>>,
): string[] {
  return checkFiles.filter(f => {
    const bare = normalizePath(f).replace(/^template\/base\/universal\//, '')
    return !wired.has(bare) && !Object.hasOwn(deferred, bare)
  })
}

function addReferencedCheckPaths(source: string, wired: Set<string>): void {
  for (const match of source.matchAll(CHECK_PATH_RE)) {
    wired.add(match[0])
  }
  addHelperCheckPaths(source, wired)
}

function addHelperCheckPaths(source: string, wired: Set<string>): void {
  for (const match of source.matchAll(CHECK_HELPER_RE)) {
    wired.add(`scripts/vowen/check/${match[1]}`)
  }
}

function addComposedCheckPaths(
  repoRoot: string,
  treePrefix: string,
  wired: Set<string>,
): void {
  const pending = [...wired]
  const inspected = new Set<string>()
  while (pending.length > 0) {
    const rel = pending.pop()!
    if (inspected.has(rel)) {
      continue
    }
    inspected.add(rel)
    const abs = path.join(repoRoot, treePrefix, rel)
    if (!existsSync(abs)) {
      continue
    }
    const source = readFileSync(abs, 'utf8')
    const composed = new Set<string>()
    addHelperCheckPaths(source, composed)
    for (const referenced of composed) {
      if (!wired.has(referenced)) {
        wired.add(referenced)
        pending.push(referenced)
      }
    }
    for (const match of source.matchAll(RELATIVE_CHECK_IMPORT_RE)) {
      const imported = normalizePath(path.join(path.dirname(rel), match[1]!))
      if (!wired.has(imported)) {
        wired.add(imported)
        pending.push(imported)
      }
    }
  }
}

// Every keel-check rel path (bare, treePrefix-stripped) referenced by a runner
// in `treePrefix`: the check-steps/check.mts registrations PLUS package.json
// scripts and CI workflows, where standalone checks are invoked. A check named
// in any of these is WIRED.
export function collectWiredChecks(
  repoRoot: string,
  treePrefix: string,
): Set<string> {
  const files = registrationSources(repoRoot, treePrefix).map(p =>
    path.join(repoRoot, p),
  )
  const pkg = path.join(repoRoot, treePrefix, 'package.json')
  if (existsSync(pkg)) {
    files.push(pkg)
  }
  // Preflight is a runner: it invokes standalone checks that would false-fire
  // or cost too much inside `check --all`, and it is where the balancer,
  // generated-artifact, and publish-surface gates actually run.
  files.push(path.join(repoRoot, treePrefix, 'scripts/vowen/preflight.mts'))
  // A git hook is a runner: `.git-hooks/vowen/pre-push.mts` and its `_shared/`
  // gate modules invoke standalone checks at the push boundary, which is the
  // right home for a gate that would false-fire inside `check --all`.
  const hookDirs = [
    path.join(repoRoot, treePrefix, '.git-hooks/vowen'),
    path.join(repoRoot, treePrefix, '.git-hooks/_shared'),
  ]
  for (let i = 0, { length } = hookDirs; i < length; i += 1) {
    const dir = hookDirs[i]!
    if (!existsSync(dir)) {
      continue
    }
    for (const f of readdirSync(dir)) {
      if (f.endsWith('.mts')) {
        files.push(path.join(dir, f))
      }
    }
  }
  const wfDir = path.join(repoRoot, treePrefix, '.github/workflows')
  if (existsSync(wfDir)) {
    for (const f of readdirSync(wfDir)) {
      if (f.endsWith('.yaml') || f.endsWith('.yml')) {
        files.push(path.join(wfDir, f))
      }
    }
  }
  const wired = new Set<string>()
  for (let i = 0, { length } = files; i < length; i += 1) {
    const abs = files[i]!
    if (!existsSync(abs)) {
      continue
    }
    addReferencedCheckPaths(readFileSync(abs, 'utf8'), wired)
  }
  addComposedCheckPaths(repoRoot, treePrefix, wired)
  return wired
}

export async function main(): Promise<void> {
  // Each tree (the repo's own + template/base/universal/'s seed) resolves its
  // registrations against itself.
  const copies = ['', 'template/base/universal/'].flatMap(treePrefix =>
    registrationSources(REPO_ROOT, treePrefix).map(checkMts => ({
      __proto__: null,
      checkMts,
      treePrefix,
    })),
  )
  const errors: string[] = []
  const indexPaths = gitIndexPaths()
  for (let i = 0, { length } = copies; i < length; i += 1) {
    const copy = copies[i]!
    const abs = path.join(REPO_ROOT, copy.checkMts)
    if (!existsSync(abs)) {
      continue
    }
    // Worktree pass: what a plain `check --all` run executes.
    const worktree = findDanglingRegistrations(
      extractRegisteredCheckPaths(readFileSync(abs, 'utf8')),
      rel => existsSync(path.join(REPO_ROOT, copy.treePrefix, rel)),
    )
    for (const rel of worktree) {
      errors.push(
        `${copy.checkMts} registers ${copy.treePrefix}${rel}, which does not exist.\n` +
          `    Fix: add the check file, or remove the registration — they move together.`,
      )
    }
    // Index pass: what committing RIGHT NOW would publish. Catches the
    // split before the commit exists instead of after it propagates.
    const staged = gitShowStaged(copy.checkMts)
    if (staged !== undefined && indexPaths) {
      const index = findDanglingRegistrations(
        extractRegisteredCheckPaths(staged),
        rel => indexPaths.has(`${copy.treePrefix}${rel}`),
      )
      for (const rel of index) {
        errors.push(
          `${copy.checkMts} (staged) registers ${copy.treePrefix}${rel}, which is not in the git index.\n` +
            `    Committing now splits an atomic change and breaks HEAD's \`check --all\`.\n` +
            `    Fix: \`git add ${copy.treePrefix}${rel}\` so the registration and the check land together.`,
        )
      }
    }
  }
  // Reverse pass: every keel check file must be WIRED into a runner (or on the
  // deferred allowlist). The forward pass catches registered→missing; this
  // catches exists→unwired — the inert-enforcer class that let a tested check
  // (publishable-version-is-prerelease-hint) sit in the tree running never.
  // Scoped to the ROOT tree only: that's the real runtime (its package.json is
  // the GENERATED one that invokes standalone checks); template/base/universal/'s
  // package.json is a minimal seed, so a package.json-invoked check would
  // false-positive there. The template check files are cascaded copies of the
  // root's, so root coverage is authoritative.
  const orphaned = findUnregisteredChecks(
    listKeelCheckFiles(REPO_ROOT, ''),
    collectWiredChecks(REPO_ROOT, ''),
    EXEMPT_CHECKS,
  )
  for (const rel of orphaned) {
    errors.push(
      `${rel} is a check file no runner invokes (not in check-steps, package.json, a workflow, or a git hook).\n` +
        `    It runs NEVER — a tested enforcer that's policy on paper.\n` +
        `    Fix: register it in a _shared/check-steps*.mts, a package.json script,\n` +
        `    or a .git-hooks/ gate; or, when no runner CAN invoke it, add it to the\n` +
        `    matching exempt section here (POST_PUBLISH_CHECKS, or a new named one).`,
    )
  }
  if (errors.length) {
    logger.error(`check-registrations-resolve: ${errors.length} finding(s):`)
    for (let i = 0, { length } = errors; i < length; i += 1) {
      logger.error(`  ${errors[i]!}`)
    }
    process.exitCode = 1
    return
  }
  debugNs(
    'keel:check',
    'every registered check resolves in the worktree and the index.',
  )
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks that every registered check resolves and every check file is wired into a runner',
  help: 'Usage: node scripts/vowen/check/check-registrations-resolve.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
