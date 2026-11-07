import {
  scriptStdio,
  writeScriptStderr,
  writeScriptStdout,
} from './process/script-output.mts'
import {
  sharedNodeModulesBinTazePath,
  sharedTemplateBaseConfigKeelPnpmWorkspaceKeelYamlPath,
  sharedTemplateBasePnpmWorkspaceYamlPath,
} from './paths/util.mts'
/**
 * Update: soak-aware taze passes apply the keel's maturity policy.
 *
 * Pass 1: ordinary third-party dependencies use the keel default soak.
 * Pass 2: JavaScript build and lint tools use their category soak.
 * Pass 3: MCP servers and tooling use their category soak.
 * Pass 4: keel-owned scopes use no cooldown.
 *
 * The full policy rides CLI flags: taze only discovers a root-level
 * `taze.config.<ext>`, never `.config/vowen/taze.config.mts`, so the config
 * file documents the policy while the flag lists in
 * scripts/vowen/constants/taze-passes.mts enforce it — including
 * `--include-locked`, without which taze silently skips every exact catalog
 * pin. See that module for the per-flag rationale.
 *
 * The lockfile is refreshed after the package pins update. The remaining
 * update stages run after the taze passes.
 *
 * This is a reference script. Consuming repos can drop it into their own
 * scripts/ dir and wire it in via a `"update": "node scripts/vowen/update.mts"`
 * package.json entry.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { strictDeleteSync } from './fs/strict.mts'
import { getScriptArgs, getScriptLogger } from './process/script-output.mts'

import { spawn } from '@fleet/lib-stable/process/spawn/child'
import { isObject } from '@fleet/lib-stable/objects/predicates'
import { errorMessage } from '@fleet/lib-stable/errors/message'

import {
  TAZE_PASS_JAVASCRIPT_BUILD_ARGS,
  TAZE_PASS_MCP_ARGS,
  TAZE_PASS_KEEL_ARGS,
  TAZE_PASS_THIRD_PARTY_ARGS,
} from './constants/taze-passes.mts'
import {
  KEEL_CATALOG_YAML,
  PNPM_WORKSPACE_YAML,
  REPO_ROOT,
  resolveOverridePinManifestPath,
} from './paths.mts'
import { ADMIN_UPDATE_TOOLCHAIN_PACKAGES } from './constants/vowen-scopes.mts'
import { isMainModule } from './process/is-main-module.mts'
import { writeThroughMirrorLock } from './fs/mirror-lock.mts'
import { runMain } from './process/main/run.mts'
import { parseArgs } from './util/parse-args.mts'
import { pnpmCommandEnv, reconcilePnpm } from './update/pnpm.mts'
import {
  formatUpdateCategoryHelp,
  getUpdateSoakDays,
  UPDATE_CATEGORIES,
} from './update/categories.mts'
import { recordCategorySoakExclusions } from './update/admin-soak.mts'
import { parseCatalogBlock } from './lib/workspace-yaml.mts'
import { catalogsForDowngradeCheck } from './lib/catalog-diff.mts'
import {
  applyCatalogPinFloor,
  findKeelPinDowngrades,
} from './lib/catalog-pin-floor.mts'
import { applyStableAliasReconcile } from './lib/stable-alias.mts'
import { collectPackumentFailures } from './lib/taze-output.mts'
import { scanRepoForTelemetry } from './lib/telemetry-scan.mts'
import {
  applyKeelPinLockstep,
  applyOverridePinLockstep,
} from './update/vowen-pins.mts'
import {
  findStalePatchKeysInFile,
  formatStalePatchKeysError,
} from './update/patched-deps.mts'
import {
  parsePnpmPatchTempDir,
  reKeyStalePatches,
  runPatchPort,
} from './update/patch-rekey.mts'

import type { ScriptMeta } from './process/main/run.mts'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'

// Canonical homes of the keel-owned pins (keel-only; absent in member
// repos, where the lockstep appliers skip them): the keel catalog template
// and the commit-cascade override-pin manifest.
const TEMPLATE_KEEL_CATALOG_YAML =
  sharedTemplateBaseConfigKeelPnpmWorkspaceKeelYamlPath(REPO_ROOT)
const OVERRIDE_PIN_MANIFEST = resolveOverridePinManifestPath(REPO_ROOT)

const logger = getScriptLogger()

export interface RunResult {
  readonly ok: boolean
  readonly output: string
}

// taze's version lookups use Node's fetch, which ignores the HTTP(S)_PROXY
// env the Keel Firewall wrapper injects — while the firewall blocks direct
// egress, so every lookup dies. NODE_USE_ENV_PROXY routes fetch through the
// proxy (Node >= 24) and NODE_EXTRA_CA_CERTS trusts the firewall's CA (sfw
// already exports it for git). No-ops when no firewall is active.
function tazeEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_USE_ENV_PROXY: '1' }
  const firewallCa = getEnvValue('GIT_PROXY_SSL_CAINFO')
  if (firewallCa && !env['NODE_EXTRA_CA_CERTS']) {
    env['NODE_EXTRA_CA_CERTS'] = firewallCa
  }
  return env
}

async function run(
  cmd: string,
  args: string[],
  options: { quiet?: boolean | undefined } = {},
): Promise<RunResult> {
  let env = tazeEnv()
  if (cmd === 'pnpm') {
    const manager = await reconcilePnpm()
    cmd = manager.binPath
    args = ['--config.pm-on-fail=warn', ...args]
    env = pnpmCommandEnv(env)
  }
  try {
    const result = await spawn(cmd, args, {
      env,
      stdio: scriptStdio(['inherit', 'pipe', 'pipe']),
      stdioString: true,
    })
    if (!options.quiet) {
      writeScriptStdout(result.stdout ?? '')
      writeScriptStderr(result.stderr ?? '')
    }
    return {
      ok: true,
      output: `${result.stdout ?? ''}\n${result.stderr ?? ''}`,
    }
  } catch (e) {
    const err = isObject(e) ? e : {}
    const stdout = typeof err['stdout'] === 'string' ? err['stdout'] : ''
    const stderr = typeof err['stderr'] === 'string' ? err['stderr'] : ''
    if (!options.quiet) {
      writeScriptStdout(stdout)
      writeScriptStderr(stderr)
    }
    process.exitCode =
      typeof err['code'] === 'number' && err['code'] !== 0 ? err['code'] : 1
    return { ok: false, output: `${stdout}\n${stderr}` }
  }
}

// Regenerate pnpm-lock.yaml against the catalog the taze passes rewrote.
async function resyncLockfile(): Promise<boolean> {
  const { ok } = await run('pnpm', ['install', '--fix-lockfile'])
  if (!ok) {
    process.exitCode = process.exitCode || 1
  }
  return ok
}

interface Step {
  readonly args: string[]
  readonly cmd: string
  readonly category?: 'javascript-build' | 'mcp-tooling' | undefined
  readonly tazePass: boolean
}

const steps: Step[] = [
  // Pass 1 — third-party deps, soak-gated. The arg list lives in
  // constants/taze-passes.mts so the integration tests exercise the exact
  // invocation this script spawns; see that module for the per-flag rationale.
  {
    args: [...TAZE_PASS_THIRD_PARTY_ARGS],
    cmd: sharedNodeModulesBinTazePath(REPO_ROOT),
    tazePass: true,
  },
  {
    args: [...TAZE_PASS_JAVASCRIPT_BUILD_ARGS],
    category: 'javascript-build',
    cmd: sharedNodeModulesBinTazePath(REPO_ROOT),
    tazePass: true,
  },
  // Pass 3 — MCP servers and tooling use the 1-day category soak.
  {
    args: [...TAZE_PASS_MCP_ARGS],
    category: 'mcp-tooling',
    cmd: sharedNodeModulesBinTazePath(REPO_ROOT),
    tazePass: true,
  },
  // Pass 4 — Keel deps, no cooldown.
  {
    args: [...TAZE_PASS_KEEL_ARGS],
    cmd: sharedNodeModulesBinTazePath(REPO_ROOT),
    tazePass: true,
  },
  // The lockfile resync (`pnpm install`) runs AFTER the `-stable` alias
  // reconcile below — a Keel bump moves the base version, and the
  // matching `<name>-stable` alias must track it before the lockfile is
  // regenerated, else the lockfile pins the alias to the stale build.
  {
    // The model-map metadata step: re-derive each service's defaultModel from
    // its own models block, so every consumer reads a generated name and never
    // a hand-typed one. The parked statusline seat is the consumer this was
    // added for. Deterministic, no restamp.
    args: [
      path.join(REPO_ROOT, 'scripts/vowen/update-model-pricing.mts'),
      '--derive-defaults',
    ],
    cmd: process.execPath,
    tazePass: false,
  },
]

/**
 * The injected dependencies reKeyStalePatches needs, in ONE place. The full
 * update run and `--patches-only` both take them from here, so a repair path
 * can never drift from the path that normally performs the re-key.
 */
function patchReKeyDeps(): Parameters<typeof reKeyStalePatches>[1] {
  return {
    detectStaleAfter: () => findStalePatchKeysInFile(PNPM_WORKSPACE_YAML),
    log: message => logger.info(message),
    portPatch: context => runPatchPort(context),
    readFile: relPath => readFileSync(path.join(REPO_ROOT, relPath), 'utf8'),
    removeFile: relPath => {
      strictDeleteSync(path.join(REPO_ROOT, relPath), {
        where: 'update.mts reKeyStalePatches removeFile',
      })
    },
    runPnpmInstall: async () => {
      const result = await run('pnpm', ['install', '--fix-lockfile'])
      return { __proto__: null, ok: result.ok, output: result.output }
    },
    runPnpmPatch: async spec => {
      const result = await run('pnpm', ['patch', spec])
      return {
        __proto__: null,
        ok: result.ok,
        output: result.output,
        tempDir: parsePnpmPatchTempDir(result.output),
      }
    },
    runPnpmPatchCommit: async ({ tempDir, patchesDir }) => {
      const result = await run('pnpm', [
        'patch-commit',
        tempDir,
        '--patches-dir',
        patchesDir,
      ])
      return { __proto__: null, ok: result.ok, output: result.output }
    },
    skipAi: getEnvValue('SKIP_AI_FIX') === '1',
    writeFile: (relPath, content) => {
      writeThroughMirrorLock(path.join(REPO_ROOT, relPath), content)
    },
  }
}

/**
 * `--patches-only`: re-key any stale `patchedDependencies` key and stop. A
 * patched dep's pin can move from OUTSIDE this engine — the cascade bumps
 * catalog entries on its own path — leaving the key on the old version, so the
 * next install dies with ERR_PNPM_UNUSED_PATCH. This is the same re-key the
 * full run performs, reachable without bumping every ecosystem, which is not
 * something a patch repair should require.
 */
export async function runPatchesOnlyRekey(): Promise<void> {
  const stale = findStalePatchKeysInFile(PNPM_WORKSPACE_YAML)
  if (stale.length === 0) {
    logger.success('update: every patchedDependencies key matches its pin.')
    return
  }
  const outcome = await reKeyStalePatches(stale, patchReKeyDeps())
  if (!outcome.ok) {
    logger.fail(
      formatStalePatchKeysError(findStalePatchKeysInFile(PNPM_WORKSPACE_YAML)),
    )
    process.exitCode = 1
    return
  }
  for (let i = 0, { length } = outcome.rekeyed; i < length; i += 1) {
    const r = outcome.rekeyed[i]!
    logger.success(
      `update: auto-re-keyed '${r.name}' patch ${r.oldVersion} → ${r.newVersion} (${r.newPatchPath}).`,
    )
  }
  await resyncLockfile()
}

/**
 * The taze passes plus the model-map step, in order, stopping at the first
 * failure. Returns every package whose version lookup failed twice — taze
 * reports those on stdout and still exits 0.
 */
export async function runTazePasses(): Promise<Set<string>> {
  const uncheckedPackages = new Set<string>()
  for (let i = 0, { length } = steps; i < length; i += 1) {
    const step = steps[i]!
    const previousPins = step.category
      ? parseCatalogBlock(readFileSync(PNPM_WORKSPACE_YAML, 'utf8'))
      : undefined
    let { ok, output } = await run(step.cmd, step.args)
    if (ok && step.tazePass && collectPackumentFailures(output).length > 0) {
      // One retry absorbs a transient blip; a persistent failure set is a real
      // outage, or a blocked endpoint, and must not pass silently.
      logger.warn(
        'update: taze reported version-lookup failures; retrying the pass once…',
      )
      ;({ ok, output } = await run(step.cmd, step.args))
    }
    if (!ok) {
      break
    }
    const categoryCode = await recordUpdatedCategorySoak(step, previousPins)
    if (categoryCode !== 0) {
      process.exitCode = categoryCode
      break
    }
    if (step.tazePass) {
      for (const pkg of collectPackumentFailures(output)) {
        uncheckedPackages.add(pkg)
      }
    }
  }
  return uncheckedPackages
}

async function recordUpdatedCategorySoak(
  step: Step,
  previousPins: Record<string, string> | undefined,
): Promise<number> {
  if (!step.category || !previousPins) {
    return 0
  }
  const category = UPDATE_CATEGORIES.find(
    candidate => candidate.id === step.category,
  )
  if (!category) {
    throw new Error(`Unknown update category: ${step.category}`)
  }
  const currentPins = parseCatalogBlock(
    readFileSync(PNPM_WORKSPACE_YAML, 'utf8'),
  )
  const updatedTargets: string[] = []
  for (let i = 0, { length } = category.targets; i < length; i += 1) {
    const target = category.targets[i]!
    if (
      previousPins[target] !== undefined &&
      currentPins[target] !== undefined &&
      previousPins[target] !== currentPins[target]
    ) {
      updatedTargets.push(target)
    }
  }
  return updatedTargets.length > 0
    ? await recordCategorySoakExclusions(updatedTargets, REPO_ROOT)
    : 0
}

interface TazePreviewPackage {
  readonly name?: string | undefined
  readonly resolved?:
    | ReadonlyArray<{
        readonly currentVersion?: string | undefined
        readonly name?: string | undefined
        readonly targetVersion?: string | undefined
        readonly update?: boolean | undefined
        readonly error?: string | undefined
      }>
    | undefined
}

function parseTazePreview(output: string): readonly TazePreviewPackage[] {
  const start = output.indexOf('{')
  const end = output.lastIndexOf('}')
  if (start < 0 || end < start) {
    throw new Error('taze preview did not return JSON')
  }
  const value: unknown = JSON.parse(output.slice(start, end + 1))
  if (!isObject(value) || !Array.isArray(value['packages'])) {
    throw new Error('taze preview returned an invalid package list')
  }
  return value['packages'] as readonly TazePreviewPackage[]
}

async function readTazePreview(
  step: Step,
): Promise<readonly TazePreviewPackage[] | undefined> {
  const args = step.args.filter(argument => argument !== '--write')
  const result = await run(step.cmd, [...args, '--json', '--all'], {
    quiet: true,
  })
  if (!result.ok) {
    logger.fail('update:check could not complete the dependency preview.')
    process.exitCode = 1
    return undefined
  }
  try {
    return parseTazePreview(result.output)
  } catch (error) {
    logger.fail(
      `update:check could not read taze results: ${errorMessage(error)}`,
    )
    process.exitCode = 1
    return undefined
  }
}

function collectTazePreviewResults(
  packages: readonly TazePreviewPackage[],
  updates: string[],
  failures: Set<string>,
): void {
  for (let i = 0, { length } = packages; i < length; i += 1) {
    const pkg = packages[i]!
    for (const dependency of pkg.resolved ?? []) {
      if (dependency.error) {
        failures.add(dependency.name ?? pkg.name ?? 'unknown package')
      } else if (dependency.update) {
        updates.push(
          `${dependency.name ?? 'unknown'} ${dependency.currentVersion ?? '?'} → ${dependency.targetVersion ?? '?'}`,
        )
      }
    }
  }
}

/**
 * Read-only package update preview. Never runs `pnpm install` or a writer pass.
 */
export async function runUpdateCheck(): Promise<void> {
  const updates: string[] = []
  const failures = new Set<string>()
  for (let i = 0, { length } = steps; i < length; i += 1) {
    const step = steps[i]!
    if (!step.tazePass) {
      continue
    }
    const packages = await readTazePreview(step)
    if (!packages) {
      return
    }
    collectTazePreviewResults(packages, updates, failures)
  }
  if (failures.size) {
    logger.fail(
      `update:check could not resolve ${failures.size} dependency version(s): ${[...failures].toSorted().join(', ')}.`,
    )
    process.exitCode = 1
    return
  }
  if (updates.length) {
    logger.info(`Updates available: ${updates.length} package update(s).`)
    const sortedUpdates = updates.toSorted()
    for (let i = 0, { length } = sortedUpdates; i < length; i += 1) {
      logger.info(`  ${sortedUpdates[i]!}`)
    }
    return
  }
  logger.success('No package updates available.')
}

/**
 * Fail-loud gate: taze exits 0 even when version lookups fail, which reads as
 * "everything is current" while those packages were never checked at all.
 */
export function failOnUncheckedPackages(
  uncheckedPackages: ReadonlySet<string>,
): void {
  if (process.exitCode !== 1 && uncheckedPackages.size > 0) {
    const list = [...uncheckedPackages].toSorted()
    logger.fail(
      `update: taze could not check ${list.length} package(s) for updates ` +
        '(version lookups failed after a retry).',
    )
    logger.error(
      '  Where: taze version resolution (registry packument fetch via the single-registry patch, hard request timeout).',
    )
    logger.error(
      '  Saw: lookup timeouts/failures; wanted: every dependency checked against its latest soaked version.',
    )
    logger.error(
      '  Fix: check registry egress (and that the taze single-registry patch applied — `pnpm install`), then re-run `pnpm run update`.',
    )
    for (let i = 0, { length } = list; i < length; i += 1) {
      logger.fail(`  ${list[i]!}`)
    }
    process.exitCode = 1
  }
}

/**
 * Pass 3a.0 — keel-pin lockstep. The taze passes bump the LIVE
 * pnpm-workspace.yaml, but a keel-canonical pin's source of truth is the
 * keel template catalog + the commit-cascade override-pin manifest —
 * a live-only bump loses at the next cascade, which splices the old version
 * straight back (svgo, vite, iconv-lite, lru-cache, string-width all bounced
 * this way). Mirror every keel-owned bump into the canonical files in the
 * same wave so the update engine and the cascade agree. Only newer versions
 * mirror (the template→live direction belongs to the cascade); differing
 * drift that can't be mirrored is warned, never silently dropped.
 */
export function applyKeelPinLockstepPass(): void {
  const pinResults = applyKeelPinLockstep(PNPM_WORKSPACE_YAML, [
    KEEL_CATALOG_YAML,
    TEMPLATE_KEEL_CATALOG_YAML,
  ])
  const overrideResult = applyOverridePinLockstep(
    PNPM_WORKSPACE_YAML,
    OVERRIDE_PIN_MANIFEST,
  )
  if (overrideResult) {
    pinResults.push(overrideResult)
  }
  for (let i = 0, { length } = pinResults; i < length; i += 1) {
    const r = pinResults[i]!
    const rel = path.relative(REPO_ROOT, r.file)
    for (let j = 0, jl = r.mirrored.length; j < jl; j += 1) {
      const m = r.mirrored[j]!
      logger.info(
        `update: keel-pin lockstep ${rel} '${m.name}' ${m.canonicalValue} → ${m.liveValue} (${m.blockKey})`,
      )
    }
    for (let j = 0, jl = r.skipped.length; j < jl; j += 1) {
      const s = r.skipped[j]!
      logger.warn(
        `update: keel-pin drift NOT mirrored to ${rel} — '${s.name}' live ${s.liveValue} vs canonical ${s.canonicalValue} (${s.reason}); reconcile via the cascade.`,
      )
    }
  }
}

/**
 * Pass 2b — the pin floor, applied AFTER the keel-pin lockstep and BEFORE the
 * alias reconcile. The lockstep mirrors the canonical
 * `.config/vowen/pnpm-workspace.vowen.yaml` into the live workspace, so a
 * member whose copy predates the last Keel release names the OLDER version
 * and the mirror pulls the live pin DOWN to match it — a repo correctly
 * tracking 6.5.3 rolled back to 6.5.2 by a sync that believes it is restoring
 * canonical truth. Restoring here, ahead of the reconcile, keeps the `-stable`
 * aliases tracking the restored base rather than following it down.
 * `keel-pins-are-never-lowered` still gates this and shares the same
 * comparison — but a gate firing after the generator wrote the downgrade
 * leaves an operator hand-fixing machine output, and that hand-fix is where a
 * rollback gets committed by accident.
 */
export async function applyCatalogPinFloorPass(): Promise<void> {
  const pair = await catalogsForDowngradeCheck()
  if (!pair) {
    return
  }
  const reverted = applyCatalogPinFloor(
    PNPM_WORKSPACE_YAML,
    findKeelPinDowngrades(pair.committed, pair.proposed),
  )
  for (let i = 0, { length } = reverted; i < length; i += 1) {
    const d = reverted[i]!
    logger.warn(
      `update: refused to lower '${d.name}' ${d.committed} → ${d.proposed}; restored ${d.committed}. A Keel pin never moves down — add a catalogHolds entry if the newer release is genuinely broken.`,
    )
  }
}

/**
 * Pass 3a — reconcile `-stable` aliases, THEN resync the lockfile. A Keel update
 * moves the floating base (`@fleet/lib: 6.0.10`); the
 * pinned alias (`@fleet/lib-stable: 'npm:@fleet/lib@…'`) must
 * track it or `-stable` imports resolve the stale build. Reconcile the live
 * workspace + keel catalog source (+ their template/base/universal sources in
 * the keel) before `pnpm install` regenerates the lockfile. Enforced by
 * scripts/vowen/check/stable-aliases-match-base.mts.
 *
 * The two returned flags feed the coupling backstop that follows: whether a
 * lockfile resync was attempted, and whether the stale-patch hard gate blocked
 * one.
 */
export async function runStableAliasAndPatchPass(): Promise<{
  lockfileResyncAttempted: boolean
  patchGateBlocked: boolean
}> {
  let lockfileResyncAttempted = false
  let patchGateBlocked = false
  {
    const catalogFiles = [
      PNPM_WORKSPACE_YAML,
      KEEL_CATALOG_YAML,
      sharedTemplateBasePnpmWorkspaceYamlPath(REPO_ROOT),
      TEMPLATE_KEEL_CATALOG_YAML,
    ]
    const reconciled = applyStableAliasReconcile(catalogFiles)
    for (let i = 0, { length } = reconciled; i < length; i += 1) {
      const r = reconciled[i]!
      const rel = path.relative(REPO_ROOT, r.file)
      for (let j = 0, jl = r.changed.length; j < jl; j += 1) {
        const c = r.changed[j]!
        logger.info(
          `update: synced ${rel} '${c.alias}' ${c.aliasVersion} → ${c.baseVersion} (tracking base '${c.base}')`,
        )
      }
    }
    // Stale-patch gate: a bump that leaves a `patchedDependencies` key on the
    // old version strands the very install below (ERR_PNPM_UNUSED_PATCH) — and
    // a half-state referencing a nonexistent patch file once got committed.
    // Instead of stopping and asking a human to re-key by hand, auto re-key:
    // remove the stale key so an install can materialize NEW, `pnpm patch
    // <name>@<NEW>`, an AI port of the OLD patch's semantic intent onto the
    // possibly-refactored new code (HIGH tier — patches are often
    // security-critical), verify, then `pnpm patch-commit`. The re-key is a
    // HARD gate: only a verified, converged re-key lets the install proceed. A
    // failed/unverified port — or SKIP_AI_FIX=1 in CI/non-interactive runs —
    // restores the tree byte-identically and falls back to the exact loud
    // manual instructions, leaving the old patch in place. Never silently bump
    // past a keyed patch.
    const stalePatchKeys = findStalePatchKeysInFile(PNPM_WORKSPACE_YAML)
    if (stalePatchKeys.length > 0) {
      const outcome = await reKeyStalePatches(stalePatchKeys, patchReKeyDeps())
      if (outcome.ok) {
        for (let i = 0, { length } = outcome.rekeyed; i < length; i += 1) {
          const r = outcome.rekeyed[i]!
          logger.success(
            `update: auto-re-keyed '${r.name}' patch ${r.oldVersion} → ${r.newVersion} (${r.newPatchPath}).`,
          )
        }
        lockfileResyncAttempted = true
        await resyncLockfile()
      } else {
        // Re-key did not fully converge: fall back to the loud manual gate with
        // whatever keys are still stale as the source of truth.
        logger.fail(
          formatStalePatchKeysError(
            findStalePatchKeysInFile(PNPM_WORKSPACE_YAML),
          ),
        )
        patchGateBlocked = true
        process.exitCode = 1
      }
    } else {
      lockfileResyncAttempted = true
      await resyncLockfile()
    }
  }
  return { lockfileResyncAttempted, patchGateBlocked }
}

/**
 * Pass 4 — multi-ecosystem soak-aware plans. Beyond npm, a repo may carry Rust
 * (Cargo.toml), Go (go.mod), Docker (Dockerfile) deps, pin a Node runtime
 * version, or install tools via Homebrew — which has no soak of its own, so the
 * brew runner adds one by discovering the repo's `brew install` sites (CI +
 * scripts) and age-checking each formula/cask/tap against its tap-commit date.
 * The node runner age-checks the pinned Node release against its published
 * date the same way. Each runner self-detects its OWN manifests/sites,
 * skipping vendored trees, and APPLIES the soak-cleared updates it finds.
 * Applying is the DEFAULT because a flag you have to remember is a flag that
 * gets forgotten: the wave reported success, wrote nothing, and the repo sat
 * on stale pins while every run called itself current. Pass `--dry-run` to a
 * single runner to preview one ecosystem. A runner miss (blocked
 * proxy/registry, absent manifest, missing toolchain) is non-fatal to the npm
 * update: it warns and moves on.
 *
 * Each runner receives its configured category window. Unknown lanes keep the
 * seven-day default; the install-age floor remains seven days. Network goes
 * through tazeEnv() so it works behind the Keel Firewall, exactly like the
 * taze passes.
 */
export async function runEcosystemSoakPasses(): Promise<void> {
  // `external-tools` covers the pinned build/release binaries (pnpm, npm, uv,
  // zizmor, sfw, fff, …). They live in the external-tools.json
  // manifests rather than package.json, so no taze pass above ever sees them.
  const ecosystems = [
    'brew',
    'cargo',
    'docker',
    'external-tools',
    'go',
    // Not an ecosystem soak: prices move on the vendor's clock, so the
    // weekly wave is where a stale snapshot or a newly-billed id with no
    // rate gets named. Without it, both surface as a red release gate on
    // unrelated work, which is how kimi-fast-latest was found.
    'model-pricing',
    'node',
    'runner-images',
  ]
  for (let i = 0, { length } = ecosystems; i < length; i += 1) {
    const eco = ecosystems[i]!
    const runner = path.join(
      REPO_ROOT,
      'scripts',
      'keel',
      'update',
      `${eco}.mts`,
    )
    const usesSoak = eco !== 'model-pricing'
    const soakDays = getUpdateSoakDays(eco)
    logger.info(
      usesSoak
        ? `update/${eco}: applying soak-cleared updates (soak ${soakDays}d)…`
        : `update/${eco}: reconciling model pricing…`,
    )
    const priorExit = process.exitCode
    const { ok } = await run(process.execPath, [
      runner,
      ...(usesSoak ? ['--soak-days', String(soakDays)] : []),
    ])
    if (!ok) {
      if (eco === 'runner-images') {
        throw new Error(
          'Runner-image update failed. Where: update/runner-images. Saw unverified runner metadata; wanted advertised stable soaked labels. Fix: resolve the runner update error before retrying.',
        )
      }
      if (eco === 'external-tools') {
        process.exitCode = process.exitCode || 1
        logger.error(
          'External-tool update failed. See the candidate verification error above. Resolve it before retrying the update.',
        )
      } else {
        process.exitCode = priorExit
        logger.warn(
          `update/${eco}: runner exited non-zero (non-fatal; see output above).`,
        )
      }
    }
    if (eco === 'external-tools') {
      await reconcilePnpm()
    }
  }

  const securityToolUpdater = path.join(
    REPO_ROOT,
    'scripts',
    'keel',
    'setup',
    'security',
    'update.mts',
  )
  logger.info(
    'update/security-tools: applying each analyzer’s configured category soak…',
  )
  const { ok: securityToolsOk } = await run(process.execPath, [
    securityToolUpdater,
  ])
  if (!securityToolsOk) {
    throw new Error(
      'Security-tool update failed. Where: update/security-tools. Saw an unverified pin or lock; wanted category age, artifact integrity, and uv lock checks to pass. Fix: resolve the security-tool update error before retrying.',
    )
  }
}

/**
 * Pass 5 — fail-closed telemetry scan. An update may have pulled a telemetry /
 * analytics SDK (Sentry/PostHog/Segment/Datadog/OTEL-SDK/langfuse/…) into the
 * refreshed lockfile. Scan the post-update dep surface; if anything unreviewed
 * appears, FAIL loudly so it can't land silently — the operator's "never
 * silently phone home; run the check on every software update" rule, as law.
 * (Same scan as check/telemetry-deps-are-reviewed.mts.)
 */
export function runTelemetryScanPass(): void {
  const unreviewed = scanRepoForTelemetry(REPO_ROOT)
  if (!unreviewed.length) {
    logger.success('update: telemetry scan clean (no unreviewed phone-home).')
    return
  }
  logger.fail(
    'update: NEW telemetry / analytics SDK(s) pulled in by this update:',
  )
  for (let i = 0, { length } = unreviewed; i < length; i += 1) {
    logger.fail(`  ${unreviewed[i]!}`)
  }
  logger.error(
    '  Audit + neutralize (pnpm override / env opt-out / drop the dep), or add',
  )
  logger.error(
    '  to REVIEWED_TELEMETRY in scripts/vowen/lib/telemetry-scan.mts with a reason.',
  )
  process.exitCode = 1
}

/**
 * Pass 6 — refresh keel scaffolding. After dependencies are updated, apply the
 * the current verified green keel pack when one is available.
 * Fail-open: a network/gh outage must not fail `pnpm run update`.
 */
export async function refreshKeelScaffolding(): Promise<void> {
  const priorExit = process.exitCode
  // The fetcher owns freshness, integrity, rollback, and concurrency state.
  const { ok } = await run(process.execPath, [
    'scripts/repo/bootstrap/vowen.mjs',
  ])
  if (!ok) {
    process.exitCode = priorExit
    logger.warn(
      'update: keel:update reported a problem (non-fatal). Run `pnpm run keel:update` manually when connectivity returns.',
    )
  }
}

/**
 * Run every update pass in order. Exported so the unit specs drive the passes
 * directly: importing this module must NOT start the pipeline, or `--describe`
 * (and any library import) would run the whole taze + `pnpm install` wave
 * before argv is ever read.
 */
export async function main(
  options: { argv?: string[] | undefined } = {},
): Promise<void> {
  const argv = options.argv ?? []
  const values = parseUpdateOptions(argv)
  if (await runSelectedUpdateMode(values)) {
    return
  }

  failOnUncheckedPackages(await runTazePasses())

  if (process.exitCode !== 1) {
    applyKeelPinLockstepPass()
  }

  if (process.exitCode !== 1) {
    await applyCatalogPinFloorPass()
  }

  let lockfileResyncAttempted = false
  let patchGateBlocked = false
  if (process.exitCode !== 1) {
    ;({ lockfileResyncAttempted, patchGateBlocked } =
      await runStableAliasAndPatchPass())
  }

  await finishStandardUpdate(
    !lockfileResyncAttempted && !patchGateBlocked ? 'resync' : 'skip-resync',
  )
}

function parseUpdateOptions(
  argv: string[],
): Record<string, boolean | undefined> {
  const { values } = parseArgs({
    allowPositionals: false,
    args: argv,
    options: {
      check: { type: 'boolean' },
      'patches-only': { type: 'boolean' },
      admin: { type: 'boolean' },
    },
    strict: true,
  })
  return values as Record<string, boolean | undefined>
}

async function runSelectedUpdateMode(
  values: Record<string, boolean | undefined>,
): Promise<boolean> {
  if (values['check']) {
    if (values['patches-only']) {
      throw new Error('--check cannot be combined with --patches-only')
    }
    await runUpdateCheck()
    return true
  }
  await reconcilePnpm()
  if (values['patches-only']) {
    await runPatchesOnlyRekey()
    return true
  }

  if (values['admin']) {
    const { runScopedToolUpdate } = await import('./update/scoped.mts')
    const code = await runScopedToolUpdate({
      allExternalTools: true,
      externalTools: [],
      forceSoak: true,
      packages: [...ADMIN_UPDATE_TOOLCHAIN_PACKAGES],
    })
    if (code !== 0) {
      process.exitCode = code
    }
    return true
  }
  return false
}

async function finishStandardUpdate(
  lockfileAction: 'resync' | 'skip-resync',
): Promise<void> {
  // Pass 3b — the catalog↔lockfile coupling backstop, deliberately ungated.
  // Every pass above sits behind `if (process.exitCode !== 1)`, so an earlier
  // red — the packument gate, a taze crash — skips Pass 3a and returns with
  // pnpm-workspace.yaml bumped and pnpm-lock.yaml untouched. That half-finished
  // tree is the state every later frozen install dies on
  // (ERR_PNPM_LOCKFILE_CONFIG_MISMATCH) and a blanket stage then sweeps into a
  // commit as a catalog bump without its lockfile. The resync here keeps the
  // two files moving together on the failure path; the run still reports red.
  // The one skip is the stale-patch hard gate: its install genuinely cannot
  // resolve (ERR_PNPM_UNUSED_PATCH), and a retry would only bury that gate's
  // message under a second error.
  if (lockfileAction === 'resync') {
    await resyncLockfile()
  }

  if (process.exitCode !== 1) {
    await runEcosystemSoakPasses()
  }

  if (process.exitCode !== 1) {
    runTelemetryScanPass()
  }

  if (process.exitCode !== 1) {
    await refreshKeelScaffolding()
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'update every dependency ecosystem: four soak-aware taze passes, the keel-pin lockstep, a lockfile resync, the per-ecosystem updates, and a fail-closed telemetry scan',
  help:
    'Usage: pnpm run update\n' +
    '\n' +
    '--check          preview package updates without writing and report whether updates exist.\n' +
    '--patches-only  re-key any stale patchedDependencies key and stop.\n' +
    '--admin         force-refresh only the pinned toolchain and external tool manifests.\n' +
    '\n' +
    'Otherwise takes no flags. Runs, in order: taze pass 1 (third-party,\n' +
    'default soak), pass 2 (JavaScript build tools), pass 3 (MCP tooling),\n' +
    'pass 4 (keel-owned scopes, no cooldown), the keel-pin lockstep +\n' +
    'pin floor, the `-stable` alias reconcile, `pnpm install`, the brew/cargo/\n' +
    'docker/external-tools/go/node updates, the telemetry scan,\n' +
    'and the keel scaffolding refresh.\n' +
    '\n' +
    'Run one ecosystem update with:\n' +
    '  node scripts/vowen/update/<eco>.mts --soak-days N\n' +
    '\n' +
    'Update categories:\n' +
    formatUpdateCategoryHelp(),
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main({ argv: getScriptArgs() }), SCRIPT_META)
}
/* c8 ignore stop */
