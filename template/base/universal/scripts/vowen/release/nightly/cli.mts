/**
 * @file CI planner for a one-package npm or one-crate Cargo nightly release.
 */

import { appendFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'

import { getEnvValue } from '@fleet/lib-stable/env/rewire'

import { REPO_ROOT } from '../../paths.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import { getScriptArgs, getScriptLogger } from '../../process/script-output.mts'
import { readPublishableCargoPackages } from '../../registry/cargo/shared.mts'
import { resolveNpmWorkspaceLayout } from '../../registry/npm/workspace.mts'
import {
  NIGHTLY_PLAN_DEPS,
  nightlyTargetFromManifest,
  planNightlyRelease,
} from './plan.mts'

import type { ScriptMeta } from '../../process/main/run.mts'
import type { ScriptResult } from '../../process/script-result.mts'
import type { NightlyEcosystem } from './plan.mts'

const logger = getScriptLogger()

export async function nightlySubject(
  ecosystem: NightlyEcosystem,
): Promise<{ name: string; version: string }> {
  if (ecosystem === 'npm') {
    const layout = resolveNpmWorkspaceLayout(REPO_ROOT)
    if (
      layout.kind !== 'single' ||
      !layout.subject?.name ||
      layout.subject.private === true ||
      layout.subject.redirected ||
      existsSync(path.join(REPO_ROOT, 'scripts/repo/bump.mts'))
    ) {
      throw new Error(
        'Npm nightly requires one canonical package bump. Where: workspace. Saw a private, redirected, multi-package, or repo-specific bump layout; wanted one root package. Fix: add layout-specific nightly tests before enabling this repo.',
      )
    }
    return { name: layout.subject.name, version: layout.versionSource.version }
  }
  const packages = await readPublishableCargoPackages(REPO_ROOT)
  if (packages.length !== 1) {
    throw new Error(
      `Cargo nightly requires one publishable crate. Where: workspace. Saw ${packages.length}; wanted 1. Fix: add ordered prerelease dependency handling before enabling this repo.`,
    )
  }
  return { name: packages[0]!.name, version: packages[0]!.version }
}

export async function main(): Promise<ScriptResult> {
  const { values } = parseArgs({
    args: getScriptArgs(),
    options: {
      ecosystem: { type: 'string' },
      target: { type: 'string' },
    },
    allowPositionals: false,
    strict: true,
  })
  const ecosystem = values.ecosystem
  if (ecosystem !== 'cargo' && ecosystem !== 'npm') {
    throw new Error(
      `Invalid nightly ecosystem. Where: --ecosystem. Saw ${ecosystem ?? 'none'}; wanted npm or cargo. Fix: select one registry.`,
    )
  }
  const subject = await nightlySubject(ecosystem)
  const targetVersion =
    values.target ?? nightlyTargetFromManifest(subject.version)
  const decision = await planNightlyRelease(
    {
      date: new Date().toISOString().slice(0, 10).replaceAll('-', ''),
      ecosystem,
      manifestVersion: subject.version,
      name: subject.name,
      targetVersion,
    },
    NIGHTLY_PLAN_DEPS,
  )
  const output = getEnvValue('GITHUB_OUTPUT')
  if (output) {
    appendFileSync(output, `skip=${decision.version ? 'false' : 'true'}\n`)
    appendFileSync(output, `version=${decision.version ?? ''}\n`)
  }
  logger.info(
    decision.version
      ? `Nightly ${decision.version} is ready.`
      : decision.reason,
  )
  return {
    exitCode: 0,
    data: {
      ecosystem,
      name: subject.name,
      reason: decision.reason,
      skip: decision.version === undefined,
      version: decision.version,
    },
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'plans one npm or Cargo nightly after registry and source-tree checks',
  help: `Usage: pnpm run release:nightly:plan --ecosystem npm|cargo [--target X.Y.Z] [--json]

Reads the registry and the prior published v-version tag. Skips unchanged trees.
Writes skip and version outputs for GitHub Actions. Does not reserve or publish.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
