#!/usr/bin/env node
/*
 * @file Code-is-law backing for the onboarding skill's CI step (step 18 of
 *   `.claude/skills/vowen/onboarding-vowen-member/SKILL.md`). The skill
 *   DESCRIBES the local-CI path; this check ENFORCES it so the prose can't
 *   drift from reality:
 *
 *   - `ci:local` shape — if package.json declares a `ci:local` script, it must be
 *     the canonical local-ci command. A repo that dropped a flag (or the whole
 *     script) in a bad cascade would otherwise run a different / no local CI
 *     than the skill + the cascaded `agent-ci-local.test.mts` assume.
 *   - local-ci Dockerfile identity — `.github/local-ci.Dockerfile` is
 *     OPTIONAL_IDENTICAL (opt-in; byte-identical to the template WHEN present).
 *     A drifted copy would bake a different pnpm than CI uses. Only enforced
 *     when a template copy is reachable (the keel, or a checkout that
 *     vendored it); a downstream repo without the template skips that half.
 *     Scope: the repo this runs in (check --all is per-repo). Exit codes: 0 —
 *     the ci:local script, and Dockerfile, if present, are canonical; 1 —
 *     drift.
 */

import { getScriptLogger } from '../process/script-output.mts'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from '@fleet/lib-stable/debug/output'

import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

// Single source of truth, mirrored in the scripts manifest
// (scripts/repo/commit-cascade/manifest/scripts.mts) + the cascaded
// agent-ci-local.test.mts. Keep all three in lock-step.
const LOCAL_CI =
  'node scripts/vowen/ci/local/run.mts run --all --quiet --github-token --pause-on-failure'

const LOCAL_CI_DOCKERFILE = '.github/local-ci.Dockerfile'

export function ciLocalScript(repoDir: string): string | undefined {
  const pkgPath = path.join(repoDir, 'package.json')
  if (!existsSync(pkgPath)) {
    return undefined
  }
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
    scripts?: Record<string, string> | undefined
  }
  return pkg.scripts?.['ci:local']
}

// The reachable canonical Dockerfile: prefer the in-repo template (the
// keel), else undefined, a downstream repo can't compare without it.
export function templateDockerfilePath(repoDir: string): string | undefined {
  // The canonical seed lives under template/base/universal/ (not the old top-level
  // template/); a stale template/.github/... probe returned undefined for the
  // keel, so the byte-identity check below was silently skipped.
  const inTemplate = path.join(
    repoDir,
    'template',
    'base',
    'universal',
    LOCAL_CI_DOCKERFILE,
  )
  return existsSync(inTemplate) ? inTemplate : undefined
}

export async function main(): Promise<void> {
  const errors: string[] = []

  // 1. ci:local script shape, when declared.
  const ciLocal = ciLocalScript(REPO_ROOT)
  if (ciLocal !== undefined && ciLocal !== LOCAL_CI) {
    errors.push(
      `package.json scripts.ci:local must be the canonical local-ci command.\n` +
        `    saw:    ${JSON.stringify(ciLocal)}\n` +
        `    wanted: ${JSON.stringify(LOCAL_CI)}\n` +
        `    Fix: restore the canonical command (it cascades from the scripts manifest).`,
    )
  }

  // 2. local-ci Dockerfile byte-identity (when both the repo copy + a template
  //    reference exist).
  const repoDockerfile = path.join(REPO_ROOT, LOCAL_CI_DOCKERFILE)
  const templateDockerfile = templateDockerfilePath(REPO_ROOT)
  if (existsSync(repoDockerfile) && templateDockerfile) {
    const repoText = readFileSync(repoDockerfile, 'utf8')
    const templateText = readFileSync(templateDockerfile, 'utf8')
    if (repoText !== templateText) {
      errors.push(
        `${LOCAL_CI_DOCKERFILE} drifted from template/${LOCAL_CI_DOCKERFILE}.\n` +
          `    It's OPTIONAL_IDENTICAL — byte-identical when present.\n` +
          `    Fix: re-copy it from the template, or remove it to opt out.`,
      )
    }
  }

  if (errors.length) {
    logger.error(`ci-local-is-canonical: ${errors.length} finding(s):`)
    for (let i = 0, { length } = errors; i < length; i += 1) {
      logger.error(`  ${errors[i]!}`)
    }
    process.exitCode = 1
    return
  }

  debugNs(
    'keel:check',
    'ci:local (and local-ci Dockerfile, if present) is canonical.',
  )
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks that the ci:local script and local-ci Dockerfile are canonical',
  help: 'Usage: node scripts/vowen/check/ci-local-is-canonical.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
