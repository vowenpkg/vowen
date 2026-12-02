#!/usr/bin/env node
/**
 * @file Canonical cross-repo and catalog dependency-bump CLI: resolves latest
 *   stable version, publish timestamp, and native `optionalDependencies`
 *   family, updates `.config/pnpm-workspace.vowen.yaml` (catalog + dated
 *   `minimumReleaseAgeExclude`), and optionally updates local Vowen-adopted
 *   sibling repos (`pnpm-workspace.yaml`/`package.json` pins, soak excludes,
 *   `:peer` overrides, legacy `peerDependencyRules.allowedVersions`,
 *   `pnpm install`, and verification).
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { NPM_REGISTRY_URL } from '../../../.vowen/scripts/constants/npm-registry.mts'
import { httpJson } from '../../../.vowen/scripts/http-request.mts'
import { REPO_ROOT } from '../../../.vowen/scripts/paths.mts'
import { isMainModule } from '../../../.vowen/scripts/process/is-main-module.mts'
import { runMain } from '../../../.vowen/scripts/process/main/run.mts'
import type { ScriptMeta } from '../../../.vowen/scripts/process/main/run.mts'
import {
  CANONICAL_WORKSPACE_REL,
  discoverAdoptedRepos,
} from '../../vowen/adopted.mts'
import {
  findAheadCanonicalPin,
  parseCatalogHolds,
  resolveReleaseFromPackument,
  updateCanonicalWorkspaceYaml,
} from './bump-helpers.mts'
import type { NpmPackument, ResolvedDepRelease } from './bump-helpers.mts'
import { planAndApplyRepoUpdates } from './bump-repo.mts'
import type { CommandRunner, RepoBumpPlan } from './bump-repo.mts'

export type { CommandRunner, RepoBumpPlan }

export interface SkippedRepoBump {
  readonly repo: string
  readonly dir: string
  readonly reason: 'ahead' | 'patched'
  readonly detail: string
}

export interface DepBumpSummary {
  readonly ok: boolean
  readonly mode: 'check' | 'apply'
  readonly release: ResolvedDepRelease
  readonly canonicalChanged: boolean
  readonly rootChangedFiles: readonly string[]
  readonly adopted: readonly RepoBumpPlan[]
  readonly skippedAdopted: readonly SkippedRepoBump[]
  readonly error?: string | undefined
}

export type PackumentFetcher = (pkg: string) => Promise<NpmPackument>

function defaultCommandRunner(
  bin: string,
  args: readonly string[],
  cwd: string,
): { readonly status: number; readonly output: string } {
  const res = spawnSync(bin, [...args], { cwd, encoding: 'utf8' })
  return {
    status: res.status ?? 1,
    output: `${res.stdout ?? ''}${res.stderr ?? ''}`.trim(),
  }
}

export async function fetchNpmPackument(pkg: string): Promise<NpmPackument> {
  const encoded = encodeURIComponent(pkg).replaceAll('%40', '@')
  return await httpJson<NpmPackument>(`${NPM_REGISTRY_URL}/${encoded}`, {
    headers: { accept: 'application/json' },
    timeout: 30_000,
  })
}

function updateCanonicalCatalogFile(
  rootDir: string,
  release: ResolvedDepRelease,
  apply: boolean,
  allowDowngrade: boolean,
): { readonly changed: boolean; readonly error?: string | undefined } {
  const canonicalPath = path.join(rootDir, CANONICAL_WORKSPACE_REL)
  if (!existsSync(canonicalPath)) {
    return { changed: false }
  }
  const rawCanonical = readFileSync(canonicalPath, 'utf8')
  const heldVersion = parseCatalogHolds(rawCanonical)[release.pkg]
  if (heldVersion && heldVersion !== release.version) {
    return {
      changed: false,
      error: `Refusing to bump "${release.pkg}" to ${release.version}: held at ${heldVersion} in ${CANONICAL_WORKSPACE_REL} catalogHolds.`,
    }
  }
  if (!allowDowngrade) {
    const aheadCanonical = findAheadCanonicalPin(
      rawCanonical,
      release.pkg,
      release.version,
    )
    if (aheadCanonical) {
      return {
        changed: false,
        error: `Refusing to downgrade "${release.pkg}" in ${CANONICAL_WORKSPACE_REL} from ${aheadCanonical} to ${release.version} (pass --force to override).`,
      }
    }
  }
  const nextCanonical = updateCanonicalWorkspaceYaml(rawCanonical, release, {
    allowDowngrade,
  })
  if (nextCanonical === rawCanonical) {
    return { changed: false }
  }
  if (apply) {
    writeFileSync(canonicalPath, nextCanonical, 'utf8')
  }
  return { changed: true }
}

function runAdoptedRepoBumps(options: {
  readonly rootDir: string
  readonly baseDir: string | undefined
  readonly release: ResolvedDepRelease
  readonly apply: boolean
  readonly skipInstall: boolean
  readonly skipVerify: boolean
  readonly allowDowngrade: boolean
  readonly allowPatched: boolean
  readonly runCommand: CommandRunner
}): {
  readonly adoptedPlans: RepoBumpPlan[]
  readonly skippedAdopted: SkippedRepoBump[]
} {
  const adoptedPlans: RepoBumpPlan[] = []
  const skippedAdopted: SkippedRepoBump[] = []
  const repos = discoverAdoptedRepos({
    baseDir: options.baseDir ?? path.dirname(options.rootDir),
    excludeDir: options.rootDir,
  })
  for (const repo of repos) {
    const plan = planAndApplyRepoUpdates({
      repoName: repo.name,
      repoDir: repo.dir,
      release: options.release,
      apply: options.apply,
      skipInstall: options.skipInstall,
      skipVerify: options.skipVerify,
      allowDowngrade: options.allowDowngrade,
      allowPatched: options.allowPatched,
      runCommand: options.runCommand,
    })
    if (plan.touchedFiles.length > 0 || plan.error) {
      adoptedPlans.push(plan)
    } else if (plan.skippedReason) {
      skippedAdopted.push({
        repo: repo.name,
        dir: repo.dir,
        reason: plan.skippedReason,
        detail: plan.skippedDetail ?? plan.skippedReason,
      })
    }
  }
  return { adoptedPlans, skippedAdopted }
}

export async function runDepBump(options: {
  readonly pkg: string
  readonly version?: string | undefined
  readonly apply?: boolean | undefined
  readonly adopted?: boolean | undefined
  readonly force?: boolean | undefined
  readonly allowDowngrade?: boolean | undefined
  readonly allowPatched?: boolean | undefined
  readonly rootDir?: string | undefined
  readonly baseDir?: string | undefined
  readonly today?: string | undefined
  readonly skipInstall?: boolean | undefined
  readonly skipVerify?: boolean | undefined
  readonly fetchPackument?: PackumentFetcher | undefined
  readonly runCommand?: CommandRunner | undefined
}): Promise<DepBumpSummary> {
  const rootDir = path.resolve(options.rootDir ?? REPO_ROOT)
  const apply = options.apply === true
  const allowDowngrade =
    options.allowDowngrade === true || options.force === true
  const allowPatched = options.allowPatched === true || options.force === true
  const mode = apply ? 'apply' : 'check'
  const runCommand = options.runCommand ?? defaultCommandRunner
  const packument = await (options.fetchPackument ?? fetchNpmPackument)(
    options.pkg,
  )
  const release = resolveReleaseFromPackument({
    pkg: options.pkg,
    requestedVersion: options.version,
    packument,
    today: options.today,
  })

  const canonicalRes = updateCanonicalCatalogFile(
    rootDir,
    release,
    apply,
    allowDowngrade,
  )
  if (canonicalRes.error) {
    return {
      ok: false,
      mode,
      release,
      canonicalChanged: false,
      rootChangedFiles: [],
      adopted: [],
      skippedAdopted: [],
      error: canonicalRes.error,
    }
  }

  const rootPlan = planAndApplyRepoUpdates({
    repoName: path.basename(rootDir),
    repoDir: rootDir,
    release,
    apply,
    skipInstall: options.skipInstall === true,
    skipVerify: options.skipVerify === true,
    allowDowngrade,
    allowPatched,
    runCommand,
  })

  const { adoptedPlans, skippedAdopted } = options.adopted
    ? runAdoptedRepoBumps({
        rootDir,
        baseDir: options.baseDir,
        release,
        apply,
        skipInstall: options.skipInstall === true,
        skipVerify: options.skipVerify === true,
        allowDowngrade,
        allowPatched,
        runCommand,
      })
    : { adoptedPlans: [], skippedAdopted: [] }

  const firstError =
    rootPlan.error ?? adoptedPlans.find(plan => plan.error)?.error
  return {
    ok: firstError === undefined,
    mode,
    release,
    canonicalChanged: canonicalRes.changed,
    rootChangedFiles: rootPlan.touchedFiles,
    adopted: adoptedPlans,
    skippedAdopted,
    ...(firstError ? { error: firstError } : {}),
  }
}

const VALUE_FLAGS = new Set(['--base-dir', '--today'])
const BOOL_FLAGS = new Set([
  '--adopted',
  '--apply',
  '--check',
  '--force',
  '--json',
  '--skip-install',
  '--skip-verify',
])

function parseBumpCliArgs(args: readonly string[]): {
  readonly positionals: string[]
  readonly values: Record<string, string>
  readonly unknownFlag?: string | undefined
} {
  const positionals: string[] = []
  const values: Record<string, string> = {}
  for (let i = 0, { length } = args; i < length; i += 1) {
    const arg = args[i]!
    if (VALUE_FLAGS.has(arg)) {
      if (i + 1 < length) {
        values[arg] = args[i + 1]!
        i += 1
      }
      continue
    }
    const eq = arg.indexOf('=')
    if (eq > 0 && VALUE_FLAGS.has(arg.slice(0, eq))) {
      values[arg.slice(0, eq)] = arg.slice(eq + 1)
      continue
    }
    if (BOOL_FLAGS.has(arg)) {
      continue
    }
    if (arg.startsWith('-')) {
      return { positionals, values, unknownFlag: arg }
    }
    positionals.push(arg)
  }
  return { positionals, values }
}

function printBumpSummary(summary: DepBumpSummary, jsonMode: boolean): void {
  if (jsonMode) {
    console.log(JSON.stringify(summary, null, 2))
    return
  }
  if (!summary.ok) {
    console.error(summary.error)
    return
  }
  const verb = summary.mode === 'apply' ? 'Applied' : 'Planned'
  console.log(
    `${verb} ${summary.release.pkg}@${summary.release.version} (published ${summary.release.publishedDate}, ${summary.release.nativeOptionalDeps.length} native optionalDep(s), soakExclude=${summary.release.needsSoakExclude}).`,
  )
  if (summary.canonicalChanged) {
    console.log(`  - ${CANONICAL_WORKSPACE_REL}`)
  }
  for (const file of summary.rootChangedFiles) {
    console.log(`  - ${file}`)
  }
  for (const repo of summary.adopted) {
    console.log(`  - [adopted:${repo.repo}] ${repo.touchedFiles.join(', ')}`)
  }
  for (const skipped of summary.skippedAdopted) {
    console.log(
      `  - [skipped:${skipped.repo}] ${skipped.reason} (${skipped.detail})`,
    )
  }
}

export async function runDepBumpCli(
  args: readonly string[] = process.argv.slice(2),
  rootDir = REPO_ROOT,
): Promise<number> {
  const jsonMode = args.includes('--json')
  const emitError = (message: string): number => {
    if (jsonMode) {
      console.log(JSON.stringify({ ok: false, error: message }, null, 2))
    } else {
      console.error(message)
    }
    return 1
  }
  const parsed = parseBumpCliArgs(args)
  if (parsed.unknownFlag) {
    return emitError(
      `Unknown flag "${parsed.unknownFlag}".\n${SCRIPT_META.help}`,
    )
  }
  if (args.includes('--check') && args.includes('--apply')) {
    return emitError('Cannot pass both --check and --apply.')
  }
  const [pkg, version] = parsed.positionals
  if (!pkg) {
    return emitError(SCRIPT_META.help)
  }

  let summary: DepBumpSummary
  try {
    summary = await runDepBump({
      pkg,
      version,
      apply: args.includes('--apply'),
      adopted: args.includes('--adopted'),
      force: args.includes('--force'),
      rootDir,
      baseDir: parsed.values['--base-dir'],
      today: parsed.values['--today'],
      skipInstall: args.includes('--skip-install'),
      skipVerify: args.includes('--skip-verify'),
    })
  } catch (error) {
    return emitError(error instanceof Error ? error.message : String(error))
  }

  printBumpSummary(summary, jsonMode)
  return summary.ok ? 0 : 1
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'Bump a dependency version across the Vowen canonical catalog, dated soak excludes, and local Vowen-adopted sibling repos',
  help: 'Usage: node scripts/update/dep/bump.mts <pkg> [version] [--adopted] [--check|--apply] [--force] [--base-dir <dir>] [--skip-install] [--skip-verify] [--json]',
  json: 'native',
  intents: [
    'bump dependency version across vowen and adopted projects',
    'bump typescript version across vowen and adopted projects',
    'update dependency version in catalog and soak excludes',
    'update catalog dependency and soak excludes',
    'bump pnpm version across workspace',
    'bump package version and native soak excludes',
  ],
  replaces: ['pnpm update', 'pnpm up'],
}

if (isMainModule(import.meta.url)) {
  runMain(() => runDepBumpCli(process.argv.slice(2)), SCRIPT_META)
}
