import { isWin32 } from '@fleet/lib-stable/constants/platform'
import { getScriptArgs } from './process/script-output.mts'
import { sharedConfigKeelPnpmWorkspaceKeelYamlPath } from './paths/util.mts'
/*
 * @file Keel-member health doctor. Diagnoses and (with --fix) repairs
 *   onboarding gaps that break `pnpm install` in a keel member but that the
 *   commit-cascade cascade does not catch. Steps:
 *
 *   1. Catalog-reference-without-entry (GAP 1) — a workspace package.json
 *      declares "<dep>": "catalog:" but the repo's pnpm-workspace.yaml catalog:
 *      block has no entry for <dep>. Auto-fixed when --fix is passed and the dep
 *      is a known keel catalog name; otherwise reported loud.
 *   2. Soak-window install failures (GAP 2) — after catalog fixes, `pnpm install`
 *      can still fail ERR_PNPM_NO_MATURE_MATCHING_VERSION. Reported loud with the
 *      exact annotated minimumReleaseAgeExclude fix. Never auto-applied.
 *   3. Stranded cascade artifacts (GAP 3) — local-only chore(keel): cascade
 *      commits and superseded chore/keel-<sha> worktrees. Report-only;
 *      operator runs cleanup-stranded --apply.
 *   4. Unsigned commits on default branch (GAP 5) — unpushed commits missing a
 *      valid GPG/SSH signature. Report-only; operator signs them.
 *   5. Diverged default branch (GAP 6) — local branch is behind origin (not
 *      fast-forwardable). Report-only; operator runs managing-worktrees land.
 *   6. Worktree hygiene (GAP 10) — superseded cascade worktrees present.
 *      Report-only; operator runs cleanup-stranded or git worktree remove.
 *   7. Secret scan (--probe-secrets) — committed-tree secrets via the
 *      KEEL-pinned TruffleHog (version-gated; never a system/unpinned binary,
 *      since TruffleHog has been supply-chain-compromised historically).
 *      Report-only; fails loud (tool-missing) rather than silent-clean.
 *   8. Lockfile ↔ catalog drift — a pnpm-workspace.yaml catalog entry bumped
 *      but not reflected in pnpm-lock.yaml's resolved catalogs (CI's
 *      --frozen-lockfile then fails). Always runs, cheap file reads;
 *      report-only, operator runs `pnpm install`.
 *   9. Pin-shadowed catalog entries (GAP 11) — a package.json pins a version
 *      directly while the catalog carries the same dep, so catalog bumps
 *      silently no-op. Auto-fixed to "catalog:" under --fix; deliberate
 *      off-catalog pins opt out via catalogShadowIgnore: in
 *      pnpm-workspace.yaml.
 *   10. Brewfile drift — an enrolled repo's, repo-root Brewfile present
 *      committed Brewfile out of sync with a fresh render of the current
 *      `.github/` brew install sites, which is what makes
 *      `check/brew-install-is-pinned.mts` red. Always runs (cheap file
 *      reads); auto-fixed, rewrites the Brewfile, under --fix, otherwise
 *      reported loud. A repo with no Brewfile is not enrolled — no finding.
 *   11. gh default repo ≠ origin (GAP 12) — in a fork checkout, bare gh
 *      commands resolve the fork PARENT unless `gh repo set-default` was run
 *      (workflow dispatches 404, issue/PR queries read the wrong repo). Runs
 *      with the git probes; auto-fixed under --fix by marking origin as gh's
 *      default. Pairs with check/gh-default-repo-matches-origin.mts.
 *
 *   CLI: node scripts/vowen/doctor.mts [--fix] [--probe-install]
 *        [--probe-secrets] [--await-quiescent]
 *   Exit 0 = healthy or all gaps fixed. Exit 1 = any unfixed finding.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

import { whichSync } from '@fleet/lib-stable/exe/path/which'
import { errorMessage } from '@fleet/lib-stable/errors/message'
import { globSync } from '@fleet/lib-stable/globs/match'
import { getScriptLogger } from './process/script-output.mts'

import { getFleetDlxDir as getKeelDlxDir } from '@fleet/lib-stable/paths/socket'
import {
  spawn,
  spawnSync,
} from '@fleet/lib-stable/process/spawn/child'
import { isSpawnError } from '@fleet/lib-stable/process/spawn/errors'

import { SOAK_DAYS } from './constants/soak.mts'
import {
  findBrewfileDrift,
  formatBrewfileDriftFinding,
} from './doctor/brewfile/gap.mts'
import {
  applyCatalogFixes,
  collectCatalogRefs,
  diagnoseCatalogGaps,
} from './doctor/catalog/gap.mts'
import type { DoctorFinding } from './doctor/catalog/gap.mts'
import { diagnoseApiTokenGap } from './doctor/api-token/gap.mts'
import { diagnoseTlsTrustGap } from './doctor/tls-trust/gap.mts'
import { findApiToken } from './setup/security/lib/api-token.mts'
import { runGitHygieneProbes } from './doctor/git/probes.mts'
import { runDoctorHookProbes } from './doctor-hook-probes.mts'
import type { DoctorHookOutcome } from './doctor-hook-probes.mts'
import { runDoctorResourceProbes } from './doctor-resource-probes.mts'
import { readyToLand, runWorktreeProbes } from './doctor-worktree-probes.mts'
import { diagnoseLockfileCatalogDrift } from './doctor/lockfile-catalog/gap.mts'
import {
  applyPinShadowFixes,
  diagnosePinShadowGaps,
} from './doctor/pin-shadow/gap.mts'
import {
  formatSecretFindings,
  formatToolMissingFinding,
  parseTruffleHogFindings,
} from './doctor/scan/gap.mts'
import { formatSoakFinding, parseSoakViolations } from './doctor/soak/gap.mts'
import { parseListBlock } from './lib/workspace-yaml.mts'
import { brewfilePath, findManifestBrewSites } from './update/brew-parse.mts'
import { isMainModule } from './process/is-main-module.mts'
import { writeThroughMirrorLock } from './fs/mirror-lock.mts'
import {
  probeXcodeLicense,
  xcodeLicenseFailure,
  xcodeLicenseIsAccepted,
} from './setup/xcode-license.mts'
import { runMain } from './process/main/run.mts'
import { REPO_ROOT } from './paths.mts'

import type { ScriptMeta } from './process/main/run.mts'
import type { ScriptResult } from './process/script-result.mts'
import type { runFix as RunFix } from './fix/run.mts'

const logger = getScriptLogger()

// Print a finding in the canonical four-ingredient format.
export function printFinding(f: DoctorFinding, idx: number): void {
  logger.error('')
  logger.info(`Finding ${idx + 1}:`)
  logger.info(`  What:  ${f.what}`)
  logger.info(`  Where: ${f.where}`)
  logger.info(`  Saw:   ${f.saw}`)
  logger.info(`Fix:`)
  logger.group()
  const fixLines = f.fix.split(/\r?\n/)
  for (let i = 0, { length } = fixLines; i < length; i += 1) {
    logger.info(fixLines[i]!)
  }
  logger.groupEnd()
}

// Discover workspace package.json paths via the packages: glob list.
function discoverPackageJsonPaths(config: {
  cwd: string
  workspaceYaml: string
}): string[] {
  const cfg = Object.assign(Object.create(null), config) as typeof config
  const patterns = parseListBlock(cfg.workspaceYaml, { blockKey: 'packages' })
  const includes: string[] = []
  const excludes: string[] = []
  for (const pat of patterns) {
    if (pat.startsWith('!')) {
      excludes.push(pat.slice(1).trimStart())
    } else {
      includes.push(pat)
    }
  }
  const ignorePatterns = [...excludes.map(e => `${e}/**`), '**/node_modules/**']
  const globs =
    includes.length > 0
      ? includes.map(p => `${p}/package.json`)
      : ['**/package.json']
  return globSync(globs, {
    cwd: cfg.cwd,
    absolute: true,
    ignore: ignorePatterns,
  })
}

// Read the keel-pinned TruffleHog version from the security-tools config the
// cascade ships into every member. Undefined when the config is absent (repo
// not set up) or malformed.
export function readPinnedTrufflehogVersion(cwd: string): string | undefined {
  const cfgPath = path.join(
    cwd,
    'scripts/vowen/setup/security/external-tools.json',
  )
  if (!existsSync(cfgPath)) {
    return undefined
  }
  try {
    const cfg = JSON.parse(readFileSync(cfgPath, 'utf8')) as {
      tools?:
        | { trufflehog?: { version?: string | undefined } | undefined }
        | undefined
    }
    return cfg.tools?.trufflehog?.version
  } catch {
    return undefined
  }
}

// Candidate `trufflehog` binaries under the dlx cache root (`dlxDir`), one
// directory level deep: setup-security-tools installs the pinned binary into
// `<dlxDir>/<content-hash>/trufflehog[.exe]`, which is NOT on PATH. Pure FS glob
// (no PATH, no spawn) so it's unit-testable against a fixture dir.
export function dlxToolCandidates(dlxDir: string, binName: string): string[] {
  if (!existsSync(dlxDir)) {
    return []
  }
  return globSync([`*/${binName}`], { cwd: dlxDir, absolute: true })
}

// All candidate `trufflehog` binaries, PATH first then the dlx cache. `pnpm run
// setup` lands the pinned binary in the content-hashed dlx store rather than on
// PATH, so a PATH-only probe false-reds after setup (SAFE, never false-green:
// the caller still --version-gates every candidate). Windows names it
// `trufflehog.exe`.
export function resolveTrufflehogBinaries(): string[] {
  const binName = isWin32() ? 'trufflehog.exe' : 'trufflehog'
  const out: string[] = []
  const onPath = whichSync('trufflehog', { nothrow: true })
  if (onPath && typeof onPath === 'string') {
    out.push(onPath)
  }
  for (const candidate of dlxToolCandidates(getKeelDlxDir(), binName)) {
    if (!out.includes(candidate)) {
      out.push(candidate)
    }
  }
  return out
}

// Committed-tree secret scan via the KEEL-pinned TruffleHog (never a
// system/unpinned one — TruffleHog has been supply-chain-compromised in the
// past, so the pin + version-gate is the trust boundary). Resolves the binary
// (PATH then the dlx cache), accepts only the pinned --version, then scans the
// repo's git tree. Fails LOUD, tool-missing finding, rather than silent-clean
// when the pinned binary is unavailable or the wrong version.
export async function runSecretScan(cwd: string): Promise<DoctorFinding[]> {
  const pinnedVersion = readPinnedTrufflehogVersion(cwd)
  if (!pinnedVersion) {
    return [formatToolMissingFinding()]
  }
  // PATH first, then the dlx cache; accept ONLY the keel-pinned version. An
  // unpinned or wrong-version TruffleHog is refused, never used.
  const bin = resolveTrufflehogBinaries().find(candidate => {
    const verR = spawnSync(candidate, ['--version'], {
      cwd,
      stdioString: true,
      timeout: 15_000,
    })
    const verOut = `${verR.stdout ?? ''}${verR.stderr ?? ''}`
    return verOut.includes(pinnedVersion)
  })
  if (!bin) {
    return [formatToolMissingFinding()]
  }
  let out = ''
  try {
    const r = await spawn(
      bin,
      ['git', pathToFileURL(cwd).href, '--no-update', '--json'],
      { cwd, stdioString: true, timeout: 180_000 },
    )
    out = String(r.stdout ?? '')
  } catch (e: unknown) {
    if (isSpawnError(e)) {
      // TruffleHog exits non-zero when it finds verified secrets — its stdout
      // still carries the JSONL findings, so parse it rather than bailing.
      out = String(e.stdout ?? '')
      if (!out.trim()) {
        return [
          {
            fix: 'Re-run `node scripts/vowen/doctor.mts --probe-secrets` and review the TruffleHog error above; the secret scan did not complete (NOT confirmed clean).',
            fixable: false,
            saw: `TruffleHog exited non-zero with no parseable output: ${errorMessage(e)}`,
            wanted: 'TruffleHog to complete the scan and emit JSONL findings',
            what: 'Secret scan failed to complete',
            where: 'trufflehog git file://<repo> --json',
          },
        ]
      }
    } else {
      return [formatToolMissingFinding()]
    }
  }
  return formatSecretFindings(parseTruffleHogFindings(out))
}

/**
 * One workspace package.json, as the gap diagnosers read it.
 */
export interface WorkspacePackageJson {
  content: string
  path: string
}

/**
 * GAP 1 + GAP 11: catalog references with no entry, and direct pins shadowing
 * a catalog entry. Under --fix both are rewritten in place and only the
 * findings that survive the fix are returned; `catalogFixed` says whether the
 * install probe now has something to verify.
 */
export function applyCatalogAndPinGapFixes(config: {
  cwd: string
  doFix: boolean
  keelYaml: string | undefined
  packageJsons: WorkspacePackageJson[]
  workspaceYaml: string
  workspaceYamlPath: string
}): {
  catalogFixCount: number
  catalogFixed: boolean
  findings: DoctorFinding[]
} {
  const {
    cwd,
    doFix,
    keelYaml,
    packageJsons,
    workspaceYaml,
    workspaceYamlPath,
  } = { __proto__: null, ...config } as typeof config
  const refs = collectCatalogRefs({ packageJsons, workspaceYaml })
  const { findings: gapFindings, fixes } = diagnoseCatalogGaps({
    keelYaml,
    refs,
    workspaceYaml,
  })

  const findings: DoctorFinding[] = [...gapFindings]
  let catalogFixed = false

  if (fixes.length > 0 && doFix) {
    const updated = applyCatalogFixes({ fixes, workspaceYaml })
    writeThroughMirrorLock(workspaceYamlPath, updated)
    logger.info(
      `doctor --fix: applied ${fixes.length} catalog fix(es) to pnpm-workspace.yaml`,
    )
    catalogFixed = true
    // Remove the now-fixed fixable findings from the running total.
    findings.splice(0, findings.length, ...findings.filter(f => !f.fixable))
  }

  // GAP 11: direct pins shadowing catalog entries — the pin wins over the
  // catalog, so catalog bumps silently no-op (a repo can run a stale tool
  // version while its catalog reports current). Fix rewrites the pin to
  // "catalog:"; the install probe below then refreshes the lockfile check.
  const { findings: shadowFindings, fixes: shadowFixes } =
    diagnosePinShadowGaps({ packageJsons, workspaceYaml })
  if (shadowFixes.length > 0 && doFix) {
    for (const shadowFix of shadowFixes) {
      const absPath = path.join(cwd, shadowFix.path)
      writeThroughMirrorLock(
        absPath,
        applyPinShadowFixes({
          content: readFileSync(absPath, 'utf8'),
          deps: shadowFix.deps,
        }),
      )
    }
    const depCount = shadowFixes.reduce((n, f) => n + f.deps.length, 0)
    logger.info(
      `doctor --fix: rewrote ${depCount} pin(s) to catalog: across ${shadowFixes.length} package.json file(s) — run pnpm install to refresh the lockfile`,
    )
    catalogFixed = true
    findings.push(...shadowFindings.filter(f => !f.fixable))
  } else {
    findings.push(...shadowFindings)
  }
  return { catalogFixCount: fixes.length, catalogFixed, findings }
}

/**
 * The two always-on file-drift gaps: a catalog entry the lockfile has not
 * resolved yet, and a committed Brewfile out of sync with the `.github/` brew
 * install sites. Both are cheap pure reads. --fix regenerates the Brewfile;
 * the lockfile fix is `pnpm install`, which pnpm owns.
 */
export function diagnoseWorkspaceFileDrift(config: {
  cwd: string
  doFix: boolean
  workspaceYaml: string
}): DoctorFinding[] {
  const { cwd, doFix, workspaceYaml } = {
    __proto__: null,
    ...config,
  } as typeof config
  const findings: DoctorFinding[] = []
  const lockfilePath = path.join(cwd, 'pnpm-lock.yaml')
  if (existsSync(lockfilePath)) {
    findings.push(
      ...diagnoseLockfileCatalogDrift({
        lockfileYaml: readFileSync(lockfilePath, 'utf8'),
        workspaceYaml,
      }),
    )
  }

  const rootBrewfilePath = brewfilePath(cwd)
  const brewfileContent = existsSync(rootBrewfilePath)
    ? readFileSync(rootBrewfilePath, 'utf8')
    : undefined
  const brewfileDrift = findBrewfileDrift({
    brewfileContent,
    discoveredTools: findManifestBrewSites(cwd),
    soakDays: SOAK_DAYS,
  })
  if (brewfileDrift.enrolled && brewfileDrift.drifted) {
    if (doFix) {
      writeThroughMirrorLock(rootBrewfilePath, brewfileDrift.expected)
      logger.info(
        'doctor --fix: regenerated Brewfile (was out of sync with .github brew install sites)',
      )
    } else {
      findings.push(
        formatBrewfileDriftFinding({
          brewfilePath: path.relative(cwd, rootBrewfilePath),
          expected: brewfileDrift.expected,
          soakDays: SOAK_DAYS,
        }),
      )
    }
  }
  return findings
}

/**
 * GAP 2: the lockfile-only install probe. A soak-window refusal is reported
 * per held spec; any other non-zero exit surfaces pnpm's raw output rather
 * than a guess at what went wrong.
 */
export async function probeInstallSoakWindow(): Promise<DoctorFinding[]> {
  logger.info('doctor: running pnpm install probe (lockfile-only)…')
  let probeOutput = ''
  try {
    await spawn(
      'pnpm',
      ['install', '--lockfile-only', '--no-frozen-lockfile'],
      {
        shell: isWin32(),
        stdioString: true,
      },
    )
  } catch (e: unknown) {
    // lib-spawn rejects on non-zero exit; read the full stderr + stdout so
    // soak violations beyond line 1 are not truncated.
    if (isSpawnError(e)) {
      probeOutput = `${e.stderr ?? ''}\n${e.stdout ?? ''}`.trim()
    } else {
      probeOutput = errorMessage(e)
    }
  }
  if (!probeOutput) {
    return []
  }
  const soakSpecs = parseSoakViolations(probeOutput)
  if (soakSpecs.length === 0) {
    // Non-zero pnpm exit but no soak signature — surface raw output.
    return [
      {
        what: 'pnpm install probe failed (non-soak error)',
        where: 'pnpm install --lockfile-only --no-frozen-lockfile',
        saw: `pnpm exited non-zero; output:\n${probeOutput}`,
        wanted: 'pnpm install to resolve cleanly (exit 0).',
        fix: 'Review the pnpm output above and resolve the install failure manually.',
        fixable: false,
      },
    ]
  }
  return soakSpecs.map(spec => formatSoakFinding(spec))
}

/**
 * Print every unfixed finding, and the --fix hint when auto-fixable catalog
 * fixes are still waiting.
 */
export function reportDoctorFindings(config: {
  catalogFixCount: number
  doFix: boolean
  findings: readonly DoctorFinding[]
}): void {
  const { catalogFixCount, doFix, findings } = {
    __proto__: null,
    ...config,
  } as typeof config
  if (findings.length === 0) {
    logger.info('Keel doctor: no issues found.')
    return
  }
  logger.error('')
  logger.info(`Keel doctor found ${findings.length} unfixed finding(s):`)
  for (let i = 0, { length } = findings; i < length; i += 1) {
    printFinding(findings[i]!, i)
  }
  if (!doFix && catalogFixCount > 0) {
    logger.error('')
    logger.info(
      'Run `node scripts/vowen/doctor.mts --fix` to apply the auto-fixable catalog fixes.',
    )
  }
}

export interface DoctorMainOptions {
  args?: string[] | undefined
  fromFix?: boolean | undefined
  probeXcode?: typeof probeXcodeLicense | undefined
  runFix?: typeof RunFix | undefined
  runHookProbes?: typeof runDoctorHookProbes | undefined
  runResourceProbes?: typeof runDoctorResourceProbes | undefined
  root?: string | undefined
}

export interface DiagnoseXcodeLicenseOptions {
  probe?: typeof probeXcodeLicense | undefined
}

export async function diagnoseXcodeLicense(
  options: DiagnoseXcodeLicenseOptions = {},
): Promise<DoctorFinding[]> {
  const result = await (options.probe ?? probeXcodeLicense)()
  if (!result || xcodeLicenseIsAccepted(result)) {
    return []
  }
  return [
    {
      fix: 'Run `pnpm run setup:xcode-license --accept` in a foreground terminal.',
      fixable: false,
      saw: xcodeLicenseFailure(result),
      wanted: 'the Xcode license accepted before developer tools run',
      what: 'Xcode license blocks developer tools',
      where: '/usr/bin/xcrun --find git',
    },
  ]
}

async function delegateDoctorFix(
  root: string,
  runner: typeof RunFix | undefined,
): Promise<ScriptResult> {
  const runFix = runner ?? (await import('./fix/run.mts')).runFix
  const receipt = await runFix('fix', ['--all'], { root })
  process.exitCode = receipt.exitCode
  return {
    data: { delegated: true, receipt },
    exitCode: receipt.exitCode,
  }
}

function assertDoctorArgs(argv: readonly string[]): void {
  const supportedArgs = new Set([
    '--await-quiescent',
    '--fix',
    '--from-fix',
    '--hooks',
    '--probe-install',
    '--probe-secrets',
  ])
  const unsupportedArg = argv.find(arg => !supportedArgs.has(arg))
  if (unsupportedArg) {
    throw new Error(`Unknown doctor argument: ${unsupportedArg}`)
  }
}

function readDoctorWorkspace(
  cwd: string,
): { path: string; yaml: string } | undefined {
  const workspaceYamlPath = path.join(cwd, 'pnpm-workspace.yaml')
  if (!existsSync(workspaceYamlPath)) {
    logger.error(
      [
        'What:  pnpm-workspace.yaml not found',
        `Where: ${workspaceYamlPath}`,
        'Saw:   file absent — doctor must run from a repo root',
        'Fix:   cd to the repo root and re-run node scripts/vowen/doctor.mts',
      ].join('\n'),
    )
    process.exitCode = 1
    return undefined
  }
  return {
    path: workspaceYamlPath,
    yaml: readFileSync(workspaceYamlPath, 'utf8'),
  }
}

async function runOptionalDoctorProbes(config: {
  catalogFixed: boolean
  cwd: string
  doProbeInstall: boolean
  doProbeSecrets: boolean
  findings: DoctorFinding[]
}): Promise<void> {
  const { catalogFixed, cwd, doProbeInstall, doProbeSecrets, findings } = config
  if (catalogFixed || doProbeInstall) {
    findings.push(...(await probeInstallSoakWindow()))
  }
  if (doProbeSecrets) {
    findings.push(...(await runSecretScan(cwd)))
  }
}

function finishDoctor(findings: readonly DoctorFinding[]): ScriptResult {
  const exitCode = findings.length > 0 ? 1 : 0
  if (exitCode > 0) {
    process.exitCode = exitCode
  }
  return { data: { findings }, exitCode }
}

export async function main(
  options: DoctorMainOptions = {},
): Promise<ScriptResult> {
  const argv = options.args ?? getScriptArgs()
  const cwd = options.root ?? REPO_ROOT
  const hookResult = doctorHooksResult({ argv, cwd, options })
  if (hookResult) {
    return hookResult
  }
  if (argv.includes('--resources')) {
    const result = await (options.runResourceProbes ?? runDoctorResourceProbes)(
      {
        args: argv,
        repoRoot: cwd,
      },
    )
    process.exitCode = result.exitCode
    return result
  }
  assertDoctorArgs(argv)
  const doFix = argv.includes('--fix')
  const fromFix = options.fromFix === true || argv.includes('--from-fix')
  const doProbeInstall = argv.includes('--probe-install')
  const doProbeSecrets = argv.includes('--probe-secrets')
  if (doFix && !fromFix) {
    return delegateDoctorFix(cwd, options.runFix)
  }
  if (!(await readyToLand(argv, cwd))) {
    process.exitCode = 1
    return { data: { findings: [], status: 'not-ready' }, exitCode: 1 }
  }

  // Read pnpm-workspace.yaml — required; fail loud if unreadable.
  const workspace = readDoctorWorkspace(cwd)
  if (!workspace) {
    return { data: { findings: [], status: 'workspace-missing' }, exitCode: 1 }
  }
  const { path: workspaceYamlPath, yaml: workspaceYaml } = workspace

  // Read the cascaded keel catalog. The loader accepts three locations,
  // first hit wins; the keel convention (cascade + guard + rules) places it
  // at .config/vowen/pnpm-workspace.vowen.yaml — the others are transition
  // fallbacks so a member mid-wave keeps working.
  const keelYamlCandidates = [
    sharedConfigKeelPnpmWorkspaceKeelYamlPath(cwd),
    sharedConfigKeelPnpmWorkspaceKeelYamlPath(cwd),
    path.join(cwd, 'pnpm-workspace.vowen.yaml'),
  ]
  const keelYamlPath = keelYamlCandidates.find(p => existsSync(p))
  const keelYaml = keelYamlPath
    ? readFileSync(keelYamlPath, 'utf8')
    : undefined

  // Enumerate workspace package.jsons.
  const pkgPaths = discoverPackageJsonPaths({ cwd, workspaceYaml })
  // Always include the root package.json.
  const rootPkgPath = path.join(cwd, 'package.json')
  const allPkgPaths = existsSync(rootPkgPath)
    ? [rootPkgPath, ...pkgPaths.filter(p => p !== rootPkgPath)]
    : pkgPaths

  const packageJsons = allPkgPaths.map(p => ({
    __proto__: null,
    content: readFileSync(p, 'utf8'),
    path: path.relative(cwd, p),
  }))

  // GAP 1 + GAP 11: catalog references without an entry, and pins shadowing
  // a catalog entry.
  const {
    catalogFixCount,
    catalogFixed,
    findings: gapFindings,
  } = applyCatalogAndPinGapFixes({
    cwd,
    doFix,
    keelYaml,
    packageJsons,
    workspaceYaml,
    workspaceYamlPath,
  })
  const allFindings: DoctorFinding[] = [...gapFindings]
  allFindings.push(...(await diagnoseTlsTrustGap({ fix: doFix })))

  // The always-on file-drift gaps: lockfile ↔ catalog, and Brewfile ↔ the
  // `.github/` brew install sites.
  allFindings.push(...diagnoseWorkspaceFileDrift({ cwd, doFix, workspaceYaml }))

  allFindings.push(
    ...(await diagnoseXcodeLicense({
      probe: options.probeXcode ?? probeXcodeLicense,
    })),
  )

  // GAP 3/5/6/10: cheap, read-only Git hygiene probes run in every Git repo.
  allFindings.push(...runGitHygieneProbes({ cwd, doFix }))
  allFindings.push(...(await runWorktreeProbes({ cwd, doFix })))

  // GAP: the sfw firewall needs a Keel API token; the shared lib resolves
  // env → keychain → 1Password by the keel tag convention.
  const apiTokenProbe = await findApiToken()
  allFindings.push(
    ...diagnoseApiTokenGap({
      envPresent: apiTokenProbe.source === 'env',
      keychainResolved: apiTokenProbe.source === 'keychain',
      onePasswordResolved: apiTokenProbe.source === 'one-password',
    }),
  )

  // Optional probes remain opt-in because they spawn external tools.
  await runOptionalDoctorProbes({
    catalogFixed,
    cwd,
    doProbeInstall,
    doProbeSecrets,
    findings: allFindings,
  })

  reportDoctorFindings({ catalogFixCount, doFix, findings: allFindings })
  return finishDoctor(allFindings)
}

function doctorHooksResult(config: {
  readonly argv: readonly string[]
  readonly cwd: string
  readonly options: DoctorMainOptions
}): ScriptResult | undefined {
  const { argv, cwd, options } = Object.assign(
    { __proto__: null },
    config,
  ) as typeof config
  if (!argv.includes('--hooks')) {
    return undefined
  }
  if (argv.some(arg => arg !== '--hooks')) {
    throw new Error('doctor --hooks cannot be combined with other flags')
  }
  const hooks = (options.runHookProbes ?? runDoctorHookProbes)({
    repoRoot: cwd,
  })
  const exitCode = doctorHookExitCode(hooks.outcome)
  process.exitCode = exitCode
  return { data: { hooks }, exitCode }
}

function doctorHookExitCode(outcome: DoctorHookOutcome): 0 | 1 {
  return outcome === 'bundle-missing' || outcome === 'identity-missing' ? 1 : 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'diagnoses and optionally repairs keel-member onboarding gaps that break pnpm install',
  help: `Usage: node scripts/vowen/doctor.mts [flags]

  --fix              apply the auto-fixable repairs (catalog entries, pin shadows, Brewfile, gh default repo)
  --probe-install    also probe for soak-window install failures
  --probe-secrets    also run the pinned TruffleHog committed-tree secret scan
  --await-quiescent  wait for the repo to settle before diagnosing a moving tree
  --hooks            inspect authorization record metadata without running hooks
  --resources       inspect host memory and stale keel processes only
  --resources --fix clean up confirmed stale processes
  --budget-ms N     bound resource inspection and cleanup time`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
