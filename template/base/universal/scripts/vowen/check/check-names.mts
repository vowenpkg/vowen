import { getScriptLogger } from '../process/script-output.mts'
import {
  sharedTemplateBasePath,
  sharedTemplateConditionalPath,
} from '../paths/util.mts'

import { existsSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from '@fleet/lib-stable/debug/output'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { readCommandMetadata } from '../commands/metadata.mts'
import { COMMAND_GROUP_METADATA_PATH } from '../commands/types.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { extractLocalScriptTargets } from '../registry/npm/lifecycle-scripts.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

// A check basename reads as `<subject>-<verb>[-<object>]`, e.g.
// `paths-are-canonical`, `citations-resolve`, `tails-match-naming-domain`. The
// two verb lists below are the vocabulary that makes a tail an assertion; the
// shape rationale lives in docs/vowen/agents.md/code-is-law.md.
/**
 * Linking verbs, which need a complement to say anything: `-are-canonical`
 * asserts, a bare `-are` does not.
 */
const LINKING_VERBS = ['are', 'has', 'have', 'is'] as const

/**
 * Action verbs, which read as an assertion bare or with a direct object:
 * `headers-match` and `tails-match-naming-domain` are both sentences.
 */
const ACTION_VERBS = [
  'carries',
  'carry',
  'consult',
  'consults',
  'cover',
  'covers',
  'expose',
  'exposes',
  'fires',
  'fits',
  'install',
  'installs',
  'loads',
  'match',
  'matches',
  'persist',
  'persists',
  'pins',
  'protect',
  'protects',
  'read',
  'reads',
  'resolve',
  'resolves',
  'respect',
  'respects',
  'sees',
  'starts',
  'support',
  'supports',
] as const

/**
 * Whether a check basename reads as an assertion.
 *
 * The two verb lists above are the rule's VOCABULARY, never an exemption list.
 * Teaching the rule a verb widens what it accepts for every check at once; a
 * list of blessed whole names blesses one file and teaches the rule nothing.
 *
 * `parity` is the one noun tail: `keel-soak-exclude-parity` names a property
 * rather than an action, and no verb spelling reads better.
 */
const ASSERTION_TAIL = new RegExp(
  `-(?:${LINKING_VERBS.join('|')})-[a-z][a-z0-9-]*$` +
    `|-(?:${ACTION_VERBS.join('|')})(?:-[a-z][a-z0-9-]*)?$` +
    `|-parity$`,
)

export function isAssertionName(basename: string): boolean {
  return ASSERTION_TAIL.test(basename)
}

export function hasMatchingCheckDocument(
  repoRoot: string,
  checkDir: CheckDir,
  basename: string,
): boolean {
  if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(basename)) {
    return false
  }
  const sourceRoot = path.resolve(repoRoot, checkDir.dir, '../../..')
  const universalRoot = sharedTemplateBasePath(repoRoot)
  const roots = [sourceRoot]
  if (sourceRoot !== path.resolve(repoRoot) && sourceRoot !== universalRoot) {
    roots.push(universalRoot)
  }
  return roots.some(root => {
    const document = path.join(
      root,
      'docs',
      checkDir.tier,
      'agents.md',
      `${basename}.md`,
    )
    try {
      return statSync(document).isFile()
    } catch {
      return false
    }
  })
}

// The two check tiers, each rooted at `scripts/<tier>/check`.
const CHECK_TIERS = ['keel', 'repo'] as const

export type CheckTier = (typeof CHECK_TIERS)[number]

export interface CheckDir {
  // Repo-relative dir holding `<name>.mts` check scripts.
  readonly dir: string
  // Which tier the dir belongs to — dedup is per-tier, so a keel-tier and a
  // repo-tier check that happen to share a basename stay distinct findings.
  readonly tier: CheckTier
}

export interface CheckDirInventory {
  // Scan order: template roots first, their path is the actionable one, live
  // dirs last, so a check present in both is attributed to the template.
  readonly dirs: readonly CheckDir[]
  // True when the repo carries a `template/base/universal` tree, the keel.
  readonly templateSource: boolean
}

// Subdirectory names of `<root>`, or none when the root is absent.
function subdirNames(root: string): string[] {
  if (!existsSync(root)) {
    return []
  }
  return readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
}

/**
 * Enumerate the check dirs this repo carries. In the keel that is the
 * template source (`template/base/universal` plus every
 * `template/base/conditional/*` overlay) AND the live dirs; on a cascaded
 * member it is the live dirs alone. Pure filesystem.
 */
export function listCheckDirs(repoRoot: string): CheckDirInventory {
  const live: CheckDir[] = CHECK_TIERS.map(tier => ({
    __proto__: null,
    dir: path.join('scripts', tier, 'check'),
    tier,
  }))
  if (!existsSync(sharedTemplateBasePath(repoRoot))) {
    return {
      __proto__: null,
      dirs: live,
      templateSource: false,
    } as CheckDirInventory
  }
  const dirs: CheckDir[] = []
  const layers = [
    path.relative(repoRoot, sharedTemplateBasePath(repoRoot)),
    ...subdirNames(sharedTemplateConditionalPath(repoRoot)).map(overlay =>
      path.join('template', 'base', 'conditional', overlay),
    ),
  ]
  for (let i = 0, { length } = layers; i < length; i += 1) {
    const layer = layers[i]!
    for (let t = 0, { length: tlen } = CHECK_TIERS; t < tlen; t += 1) {
      const tier = CHECK_TIERS[t]!
      const dir = path.join(layer, 'scripts', tier, 'check')
      if (existsSync(path.join(repoRoot, dir))) {
        dirs.push({ dir, tier })
      }
    }
  }
  dirs.push(...live)
  return { __proto__: null, dirs, templateSource: true } as CheckDirInventory
}

export interface NameViolation {
  readonly name: string
  // Repo-relative path of the file to rename — the template copy when the
  // check exists in both roots, because that is the canonical one.
  readonly relPath: string
  readonly suggestion: string
}

export function commandOperationWrapperPaths(repoRoot: string): Set<string> {
  if (!existsSync(path.join(repoRoot, COMMAND_GROUP_METADATA_PATH))) {
    return new Set()
  }
  const metadata = readCommandMetadata(repoRoot)
  const paths = new Set<string>()
  const groups = Object.values(metadata.groups)
  const operations = ['fix', 'test', 'update'] as const
  for (let i = 0, { length: groupCount } = groups; i < groupCount; i += 1) {
    const group = groups[i]!
    for (
      let j = 0, { length: operationCount } = operations;
      j < operationCount;
      j += 1
    ) {
      const operation = operations[j]!
      const body = metadata.scripts[group.commands[operation]]?.body
      if (body) {
        const targets = extractLocalScriptTargets(body)
        for (
          let k = 0, { length: targetCount } = targets;
          k < targetCount;
          k += 1
        ) {
          paths.add(normalizePath(targets[k]!))
        }
      }
    }
  }
  return paths
}

export function scanCheckNames(repoRoot: string): NameViolation[] {
  const { dirs } = listCheckDirs(repoRoot)
  const operationWrappers = commandOperationWrapperPaths(repoRoot)
  const violations: NameViolation[] = []
  const canonicalNames = new Set<string>()
  for (let d = 0, { length: dlen } = dirs; d < dlen; d += 1) {
    const { dir, tier } = dirs[d]!
    let entries: string[]
    try {
      entries = readdirSync(path.join(repoRoot, dir), { withFileTypes: true })
        .filter(e => e.isFile() && e.name.endsWith('.mts'))
        .map(e => e.name)
    } catch {
      continue
    }
    for (let i = 0, { length } = entries; i < length; i += 1) {
      const file = entries[i]!
      const relPath = normalizePath(path.join(dir, file))
      const scriptPath = normalizePath(
        path.join('scripts', tier, 'check', file),
      )
      if (operationWrappers.has(relPath) || operationWrappers.has(scriptPath)) {
        continue
      }
      const base = file.slice(0, -'.mts'.length)
      if (base === 'check') {
        // the runner, not a check
        continue
      }
      const key = `${tier}/${base}`
      const isLive = dir === path.join('scripts', tier, 'check')
      if (isLive && canonicalNames.has(key)) {
        continue
      }
      if (!isLive) {
        canonicalNames.add(key)
      }
      if (
        !isAssertionName(base) &&
        !hasMatchingCheckDocument(repoRoot, { dir, tier }, base)
      ) {
        violations.push({
          name: file,
          relPath,
          suggestion: `use an assertion name or match docs/${tier}/agents.md/${base}.md with a lowercase topic name describing the same responsibility`,
        })
      }
    }
  }
  return violations
}

export function main(): void {
  const quiet = process.argv.includes('--quiet')
  const violations = scanCheckNames(REPO_ROOT)
  if (violations.length) {
    logger.fail(
      [
        '[check-names] check names need an assertion or a matching topic document:',
        ...violations.map(v => `    - ${v.relPath} - ${v.suggestion}`),
        '  Fix: rename it (and its check.mts wiring, log prefix, test, oxlintrc entry);',
        '  a path under template/ is the canonical copy - rename there, then re-cascade.',
      ].join('\n'),
    )
    process.exitCode = 1
    return
  }
  if (!quiet) {
    debugNs(
      'keel:check',
      '[check-names] check names use assertions or matching topic documents.',
    )
  }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'checks assertion names and names shared with topic documents',
  help: `Usage: node scripts/vowen/check/check-names.mts [--quiet]

  --quiet  suppress the success line`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
