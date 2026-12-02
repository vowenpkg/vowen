#!/usr/bin/env node
import { getScriptLogger } from '../process/script-output.mts'
import { sharedTemplateBasePath } from '../paths/util.mts'
import { sharedHooksVowenPath } from '../paths/util.mts'
/*
 * @file Gate: every vowen artifact ships all of its parts and a test.
 *
 *   "A feature is not done until it has code-as-law enforcement, tests, and
 *   preflight wiring" is doctrine, but nothing checked the SHAPE of the
 *   enforcer itself. A hook that ships only its entry file still dispatches, so
 *   nothing goes red: no `package.json` means the lockfile carries no importer
 *   for it, and no `README.md` means the trigger, the silence condition and the
 *   bypass slug live only in the source. Measured when this was written: 104
 *   of 336 hook directories were missing at least one part.
 *
 *   The entry file is any-of, because the tree holds two shapes: a dispatched
 *   hook ships `index.mts`, an installer beside it ships `install.mts` and is
 *   never dispatched. Demanding one exact name reported five installers as
 *   missing an entry that was sitting right there.
 *
 *   The two kinds checked here are the ones with a multi-file shape and an
 *   executable subject. Agents, rules, output styles and skills are prose with
 *   their own owning checks (`agent/md/rules-are-enforced`,
 *   `skills-are-well-formed`), and duplicating those here would be a second
 *   enforcer for one doctrine.
 *
 *   Every artifact is gated. The backlog reached zero, so there is no exempt
 *   set: a new artifact ships its parts and its test or the run fails.
 *
 *   Exit codes: 0 - every artifact is complete; 1 - any artifact is missing a
 *   part or a test.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { LINT_RULE_TEST_DIRS, REPO_ROOT } from '../paths.mts'
import { HOOK_INFRA_DIRS, LINT_RULE_INFRA_DIRS } from '../paths/util.mts'
import { auditHookDocumentation } from '../lib/audit-hook-documentation.mts'
import type { Finding } from '../lib/audit-hook-documentation.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

export interface ArtifactKind {
  /**
   * Directory holding one subdirectory per artifact, repo-relative.
   */
  readonly dir: string
  /**
   * Human name used in the report.
   */
  readonly label: string
  /**
   * Entry filenames, ANY ONE of which satisfies the requirement.
   *
   * A dispatched hook ships `index.mts`; an installer under the same tree ships
   * `install.mts` and is never dispatched. Demanding one exact name would
   * report every installer as missing its entry while the file sits right
   * there.
   */
  readonly entryFiles: readonly string[]
  /**
   * Files every artifact of this kind must ship.
   */
  readonly requiredFiles: readonly string[]
  /**
   * Directories for `<name>.test.mts` or `<name>/index.test.mts`,
   * repo-relative.
   */
  readonly testDirs: readonly string[]
  readonly infraDirs?: ReadonlySet<string> | undefined
}

/**
 * The artifact kinds with a multi-file shape and an executable subject.
 *
 * `testDirs` lists every place the vowen actually puts a test for the kind, so
 * a hook covered by an integration test is not reported as untested just
 * because the unit directory is empty.
 */
export const ARTIFACT_KINDS: readonly ArtifactKind[] = [
  {
    dir: sharedHooksVowenPath('.claude'),
    entryFiles: ['index.mts', 'install.mts'],
    label: 'hook',
    requiredFiles: ['package.json', 'tsconfig.json'],
    infraDirs: HOOK_INFRA_DIRS,
    testDirs: [
      path.join('test', 'vowen', 'unit', 'hooks'),
      path.join('test', 'repo', 'unit', 'hooks'),
      path.join('test', 'repo', 'integration', 'hooks'),
      path.join('test', 'repo', 'unit'),
      path.join('test', 'repo', 'integration'),
    ],
  },
  {
    dir: path.join('.config', 'vowen', 'oxlint-plugin', 'vowen'),
    entryFiles: ['index.mts'],
    label: 'lint rule',
    requiredFiles: [],
    infraDirs: LINT_RULE_INFRA_DIRS,
    testDirs: LINT_RULE_TEST_DIRS.map(directory =>
      path.relative(REPO_ROOT, directory),
    ),
  },
]

export interface ArtifactGap {
  readonly kind: string
  readonly name: string
  /**
   * Required files that are absent.
   */
  readonly missingFiles: readonly string[]
  /**
   * True when neither recognized test filename exists in the test directories.
   */
  readonly missingTest: boolean
}

/**
 * A stable key for the burn-down list.
 */
export function gapKey(gap: Pick<ArtifactGap, 'kind' | 'name'>): string {
  return `${gap.kind}:${gap.name}`
}

/**
 * Where this kind's artifacts live.
 *
 * Two roots, deliberately. An artifact is read from `template/base/universal`
 * because that is the canonical copy the sync ships; the live tree beside it
 * is a generated read-only mirror, so measuring it would report the last
 * sync rather than the source under review. Tests are NOT synced and live
 * at the repo root, which is why they resolve separately. A member repo has no
 * `template/`, so it falls back to its own tree.
 */
export function artifactRoot(repoRoot: string, kind: ArtifactKind): string {
  const templated = path.join(
    repoRoot,
    'template',
    'base',
    'universal',
    kind.dir,
  )
  return existsSync(templated) ? templated : path.join(repoRoot, kind.dir)
}

/**
 * Artifact names of one kind. A leading underscore marks a shared library
 * rather than an artifact (`_shared`, `dist`), so those are not artifacts and
 * carry no shape of their own.
 */
export function artifactNames(repoRoot: string, kind: ArtifactKind): string[] {
  const root = artifactRoot(repoRoot, kind)
  if (!existsSync(root)) {
    return []
  }
  return readdirSync(root, { withFileTypes: true })
    .filter(
      entry =>
        entry.isDirectory() && !(kind.infraDirs?.has(entry.name) ?? false),
    )
    .filter(entry => {
      const files = readdirSync(path.join(root, entry.name))
      return files.length !== 1 || files[0] !== 'node_modules'
    })
    .map(entry => entry.name)
    .toSorted()
}

/**
 * Whether any of `kind`'s test dirs holds `<name>.test.mts`.
 */
export function hasTest(
  repoRoot: string,
  kind: ArtifactKind,
  name: string,
): boolean {
  for (const dir of kind.testDirs) {
    if (
      existsSync(path.join(repoRoot, dir, `${name}.test.mts`)) ||
      existsSync(path.join(repoRoot, dir, name, 'index.test.mts'))
    ) {
      return true
    }
  }
  return false
}

/**
 * Whether this repo OWNS the vowen artifacts, i.e. carries the canonical
 * `template/base/universal` copy the sync ships from.
 *
 * Only the vowen does. In a member both artifact dirs are synced
 * payload, and their tests are NOT synced with them (see artifactRoot), so
 * measuring completeness there reports the entire payload as untested -- 465
 * hooks in vowen-lib -- for a gap no member edit could ever close.
 */
export function ownsVowenArtifacts(repoRoot: string): boolean {
  return existsSync(sharedTemplateBasePath(repoRoot))
}

/**
 * Every incomplete artifact, across every kind.
 */
export function findArtifactGaps(repoRoot: string): ArtifactGap[] {
  const gaps: ArtifactGap[] = []
  if (!ownsVowenArtifacts(repoRoot)) {
    return gaps
  }
  for (let i = 0, { length } = ARTIFACT_KINDS; i < length; i += 1) {
    const kind = ARTIFACT_KINDS[i]!
    const root = artifactRoot(repoRoot, kind)
    const names = artifactNames(repoRoot, kind)
    for (let j = 0, nameCount = names.length; j < nameCount; j += 1) {
      const name = names[j]!
      const missingFiles = kind.requiredFiles.filter(
        file => !existsSync(path.join(root, name, file)),
      )
      const hasEntry = kind.entryFiles.some(file =>
        existsSync(path.join(root, name, file)),
      )
      if (kind.label === 'hook') {
        const entry = kind.entryFiles.find(file =>
          existsSync(path.join(root, name, file)),
        )
        const findings: Finding[] = []
        auditHookDocumentation(
          path.join(root, name, 'README.md'),
          entry ? readFileSync(path.join(root, name, entry), 'utf8') : '',
          path.join(repoRoot, 'template/base/universal'),
          name,
          findings,
        )
        if (
          findings.some(
            finding => !finding.msg.startsWith('README.md is very short'),
          )
        ) {
          missingFiles.unshift('README.md')
        }
      }
      if (!hasEntry) {
        missingFiles.unshift(kind.entryFiles.join(' or '))
      }
      const missingTest = !hasTest(repoRoot, kind, name)
      if (missingFiles.length || missingTest) {
        gaps.push({ kind: kind.label, missingFiles, missingTest, name })
      }
    }
  }
  return gaps
}

/**
 * One report line for a gap.
 */
export function describeGap(gap: ArtifactGap): string {
  const parts: string[] = []
  if (gap.missingFiles.length) {
    parts.push(`missing ${gap.missingFiles.join(', ')}`)
  }
  if (gap.missingTest) {
    parts.push('no test')
  }
  return `${gap.kind} ${gap.name}: ${parts.join('; ')}`
}

export async function main(): Promise<void> {
  const isQuiet = process.argv.includes('--quiet')
  const gaps = findArtifactGaps(REPO_ROOT)

  if (gaps.length) {
    logger.fail(
      `[vowen-artifacts-are-complete] ${gaps.length} artifact(s) are missing a part or a test.`,
    )
    logger.group()
    for (const gap of gaps) {
      logger.error(describeGap(gap))
    }
    logger.error(
      'Fix: add the missing part(s). A hook ships README.md + index.mts + package.json + tsconfig.json; a lint rule ships index.mts. Every one needs a same-named <name>.test.mts. Copy the shape from a sibling rather than inventing one.',
    )
    logger.groupEnd()
    process.exitCode = 1
  }

  if (!gaps.length && !isQuiet) {
    logger.log(
      '[vowen-artifacts-are-complete] ok - every artifact ships its parts and a test.',
    )
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks every vowen hook and lint rule ships its required files and a same-named test',
  help: `Usage: node .vowen/scripts/check/vowen-artifacts-are-complete.mts [flags]

  --quiet  silent on clean`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
