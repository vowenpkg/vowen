#!/usr/bin/env node
/*
 * @file Weekly dependency update — THE runner, scheduled by the plain
 *   `.github/workflows/cron-weekly-update.yml` and equally runnable locally. The
 *   judgment legs are keyless: the on-device model decides through the aiah
 *   CLI, code validates and records receipts, and the keyed Claude agent is
 *   a dev-machine fallback only — CI carries no ANTHROPIC_API_KEY for this
 *   flow. Flow:
 *
 *   1. check-updates gate — `pnpm outdated`, lockstep `--json` exit 2,
 *      submodule-behind, vendored action reference pins behind their latest
 *      soaked release, soaked-cleared minimumReleaseAgeExclude entries,
 *      and owned rolling PRs behind their current default branch.
 *      No-op exit when nothing is actionable. Exposed as a
 *      standalone `--check-updates` mode (exit 0 = updates, 1 = none) so the
 *      workflow's check-updates job calls THIS, not an inline bash port.
 *   2. deterministic chain (ALWAYS, IN ORDER) — lockstep version-pin auto-bumps,
 *      submodule remainder note, npm deps (`update.mts`), package-manager pins,
 *      gh-aw action pins. The judgment-free part — see
 *      `weekly-update/deterministic-chain.mts`.
 *   3. on-device decision leg — the aiah CLI classifies the applied change
 *      and plans the remaining candidates keylessly; code validates and
 *      records the receipts (`weekly-update/aiah-decisions.mts`). Every
 *      environment gap clean-skips. The same leg re-sources any per-token
 *      pricing service past its freshness window
 *      (`weekly-update/pricing.mts`).
 *   4. keyed agent (FALLBACK, dev machines) — only when the decision leg
 *      produced no receipts and the Claude Code CLI is reachable: the
 *      `/updating` umbrella via the locked-down `spawnAiAgent`. A missing
 *      key NEVER fails the run, the resilience point.
 *   5. Install dependencies and apply fixes. The PR CI runs the tests.
 *   6. PR — on pass, open a PR via `gh` (unless --no-pr); on fail, print the
 *      logs and the next step without opening a PR. Flags are all optional;
 *      each is documented at its default in `parseArgs` below.
 */

import { getScriptArgs, scriptStdio } from './process/script-output.mts'
import process from 'node:process'

import { discoverAiAgents } from 'ai/discover.mjs'
import { AI_PROFILE } from 'ai/profiles.mjs'
import { spawnAiAgent } from 'ai/spawn.mjs'
import { isWin32 } from './constants/platform.mts'
import {
  FLOOR_EFFORT,
  FLOOR_MODEL,
  SUB_FLOOR_EFFORT,
  SUB_FLOOR_MODELS,
} from './lib/known-models.mts'

import type { AiAgentName, AiEffort } from 'ai/types.mjs'
import { getScriptLogger } from './process/script-output.mts'

import { spawn } from './process/child-process.mts'

import { REPO_ROOT } from './paths.mts'
import { runDeterministicChain } from './weekly-update/deterministic-chain.mts'
import {
  assertWeeklyUpdateBranchDelete,
  assertWeeklyUpdateBranchWrite,
  weeklyUpdateChangedFiles,
  weeklyUpdateCurrentBranch,
} from './weekly-update/delivery-policy.mts'
import { runAiahDecisions } from './weekly-update/aiah-decisions.mts'
import { runPricingRefresh } from './weekly-update/pricing.mts'
import { shedOutOfSurface } from './weekly-update/shed-out-of-surface.mts'
import { hasActionableUpdates } from './weekly-update/gate.mts'
import { isMainModule } from './process/is-main-module.mts'
import { runMain } from './process/main/run.mts'

import type { ScriptMeta } from './process/main/run.mts'

/**
 * The vowen soak window the decision leg reasons against — the same 7 days
 * every ecosystem's minimumReleaseAge derives from.
 */
const SOAK_WINDOW_DAYS = 7

const logger = getScriptLogger()

export interface WeeklyUpdateConfig {
  updateModel: string
  updateEffort: AiEffort
  prBase: string | undefined
  prTitlePrefix: string
  agent: boolean
  openPr: boolean
}

function flagValue(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name)
  return index === -1 ? undefined : argv[index + 1]
}

function requiredFlag(argv: readonly string[], name: string): string {
  const value = flagValue(argv, name)
  if (!value) {
    throw new Error(
      `Weekly update delivery blocked. Where: ${name}. Saw: no value; wanted the explicit workflow routing value. Fix: run this mode through cron-weekly-update.yml.`,
    )
  }
  return value
}

// Parse argv into options. --pr is opt-in (the local default leaves the
// branch) so a local run never surprises with a PR.
export function parseArgs(argv: readonly string[]): WeeklyUpdateConfig {
  const flag = (name: string): string | undefined => {
    const i = argv.indexOf(name)
    return i !== -1 ? argv[i + 1] : undefined
  }
  return {
    agent: !argv.includes('--no-agent'),
    openPr: argv.includes('--pr') && !argv.includes('--no-pr'),
    prBase: flag('--pr-base'),
    prTitlePrefix:
      flag('--pr-title-prefix') ?? 'chore(deps): weekly dependency update',
    // A weekly dependency update is mechanical — default to the fastest floor
    // (claude-haiku-4-5 / low), with a single fallback CLI only on Claude-less
    // machines. Override with --update-model / --update-effort.
    updateEffort:
      (flag('--update-effort') as AiEffort | undefined) ?? FLOOR_EFFORT,
    updateModel: flag('--update-model') ?? FLOOR_MODEL,
  }
}

// Run a command, inheriting stdio. Returns true on exit 0.
async function run(cmd: string, args: readonly string[]): Promise<boolean> {
  try {
    await spawn(cmd, [...args], {
      cwd: REPO_ROOT,
      stdio: scriptStdio('inherit'),
    })
    return true
  } catch {
    return false
  }
}

// Run a command, capturing stdout. Returns { ok, out } — never throws.
async function capture(
  cmd: string,
  args: readonly string[],
): Promise<{ ok: boolean; out: string }> {
  try {
    const r = await spawn(cmd, [...args], {
      cwd: REPO_ROOT,
      shell: isWin32(),
      stdioString: true,
    })
    return { ok: true, out: String(r.stdout ?? '') }
  } catch (e) {
    const err = e as { stdout?: unknown | undefined }
    return { ok: false, out: String(err.stdout ?? '') }
  }
}

export interface UpdateAgentRung {
  readonly agent: AiAgentName
  readonly effort: AiEffort
  readonly model: string
}

/**
 * Latency-first single-rung selection for the weekly-update fallback agent:
 *
 * - Prefer direct Claude (`updateModel` / `updateEffort`, defaulting to
 *   `FLOOR_MODEL` / `FLOOR_EFFORT` = Haiku/low) when installed so we never
 *   stall walking sequential multi-provider cloud chains.
 * - On Claude-less machines at the floor tier, pick the single fastest
 *   available fallback CLI (`codex`, else `opencode`).
 */
export function weeklyUpdateRungs(
  discovered: Readonly<Partial<Record<AiAgentName, string>>>,
  updateModel: string = FLOOR_MODEL,
  updateEffort: AiEffort = FLOOR_EFFORT,
): UpdateAgentRung[] {
  if (discovered.claude) {
    return [
      {
        agent: 'claude',
        effort: updateEffort,
        model: updateModel,
      },
    ]
  }
  const atFloor = updateModel === FLOOR_MODEL && updateEffort === FLOOR_EFFORT
  if (atFloor) {
    if (discovered.codex) {
      return [
        {
          agent: 'codex',
          effort: SUB_FLOOR_EFFORT,
          model: SUB_FLOOR_MODELS.openai,
        },
      ]
    }
    if (discovered.opencode) {
      return [
        {
          agent: 'opencode',
          effort: SUB_FLOOR_EFFORT,
          model: 'fireworks-ai/accounts/fireworks/models/deepseek-v4-flash-0731',
        },
      ]
    }
  }
  return []
}

// True when any usable AI CLI (opencode, codex, or claude) is reachable on
// PATH. A missing agent is fine — the caller degrades to deterministic-only.
export async function agentAvailable(): Promise<boolean> {
  try {
    const discovered = await discoverAiAgents({ repoRoot: REPO_ROOT })
    return Boolean(discovered.opencode || discovered.codex || discovered.claude)
  } catch {
    return false
  }
}

const UPDATING_PROMPT = `You are the vowen's weekly dependency-update agent, running outside gh-aw as a plain job. The deterministic chain has ALREADY run and committed the mechanical updates: npm dependencies (update.mts), lockstep version-pin auto-bumps, package-manager pins, and gh-aw action pins. Do NOT redo any of those.

Run the /updating umbrella skill ONLY for the advisory remainder that needs judgment: lockstep file-fork / feature-parity / spec-conformance / lang-parity rows, non-lockstep submodule bumps, vendored upstream action reference pins behind latest (run .vowen/scripts/vendor-actions.mts to re-pin, re-review each ported composite against the upstream diff, then advance its portedAt in .vowen/scripts/github/action-port-map.mts), open Dependabot security advisories, the coverage badge, model pricing, and GitHub settings drift. Work in CI mode: skip builds/tests during the update. Make atomic commits (one logical change per commit) so the PR history is reviewable. Do NOT push or open a PR — the runner handles that.`

/**
 * The keyless legs. The on-device model classifies what the deterministic
 * chain applied and plans the remaining candidates; code validates and renders
 * the receipts. The same pass re-sources any per-token pricing service past
 * its freshness window. Every gap — opt-out, no bin, no backend — returns
 * empty receipts so the caller falls through to the keyed path unchanged.
 */
export async function runKeylessUpdateLegs(config: {
  agentEnabled: boolean
  preChainHead: string
}): Promise<{ decisionReceipts: string; pricingReceipts: string }> {
  const { agentEnabled, preChainHead } = {
    __proto__: null,
    ...config,
  } as typeof config
  if (!agentEnabled) {
    return { decisionReceipts: '', pricingReceipts: '' }
  }
  const chainDiff = preChainHead
    ? await capture('git', ['diff', `${preChainHead}..HEAD`])
    : { ok: false, out: '' }
  const outdatedNow = await capture('pnpm', ['outdated'])
  const decisions = await runAiahDecisions({
    cwd: REPO_ROOT,
    diffText: chainDiff.out,
    outdatedText: /No outdated/i.test(outdatedNow.out) ? '' : outdatedNow.out,
    soakWindowDays: SOAK_WINDOW_DAYS,
  })
  let decisionReceipts = ''
  if (decisions.outcome === 'ok') {
    decisionReceipts = decisions.markdown
    logger.success('[weekly-update] on-device decision receipts recorded:')
    logger.info(decisions.markdown)
  } else if (decisions.outcome === 'failed') {
    logger.warn(
      `[weekly-update] on-device decisions failed: ${decisions.reason} — falling back to the keyed agent.`,
    )
  } else {
    logger.info(
      `[weekly-update] on-device decisions skipped (${decisions.reason}).`,
    )
  }

  let pricingReceipts = ''
  const pricing = await runPricingRefresh({ cwd: REPO_ROOT })
  if (pricing.outcome === 'ok') {
    pricingReceipts = pricing.markdown
    logger.info(pricing.markdown)
  } else if (pricing.outcome === 'failed') {
    logger.warn(
      `[weekly-update] on-device pricing refresh failed: ${pricing.reason}.`,
    )
  } else {
    logger.info(
      `[weekly-update] on-device pricing refresh skipped (${pricing.reason}).`,
    )
  }
  return { decisionReceipts, pricingReceipts }
}

/**
 * The keyed agentic update, the FALLBACK when the keyless leg produced no
 * receipts. It runs only when an agent is reachable; a missing key degrades to
 * deterministic-only and NEVER fails the run.
 */
export async function runKeyedUpdateAgent(config: {
  agentEnabled: boolean
  decisionReceipts: string
  updateEffort: AiEffort
  updateModel: string
}): Promise<void> {
  const { agentEnabled, decisionReceipts, updateEffort, updateModel } = {
    __proto__: null,
    ...config,
  } as typeof config
  if (decisionReceipts !== '') {
    logger.info(
      '[weekly-update] keyed agent skipped — the on-device leg covered the decision pass.',
    )
    return
  }
  if (!agentEnabled) {
    logger.info('[weekly-update] --no-agent: deterministic update only.')
    return
  }
  let discovered: Readonly<Partial<Record<AiAgentName, string>>>
  try {
    discovered = await discoverAiAgents({ repoRoot: REPO_ROOT })
  } catch {
    discovered = {}
  }
  const rungs = weeklyUpdateRungs(discovered, updateModel, updateEffort)
  if (rungs.length === 0) {
    logger.info(
      '[weekly-update] agentic step skipped (no AI agent CLI on PATH); ran the deterministic update only.',
    )
    return
  }
  const rung = rungs[0]!
  logger.info(
    `[weekly-update] running the /updating agent (agent: ${rung.agent}, model: ${rung.model}, effort: ${rung.effort})…`,
  )
  const { exitCode, stderr } = await spawnAiAgent({
    ...AI_PROFILE.full,
    agent: rung.agent,
    cwd: REPO_ROOT,
    effort: rung.effort,
    model: rung.model,
    prompt: UPDATING_PROMPT,
    timeoutMs: 15 * 60 * 1000,
  })
  if (exitCode !== 0) {
    logger.warn(
      `[weekly-update] agent exited ${exitCode}: ${stderr.slice(0, 400)} — keeping the deterministic result.`,
    )
  }
}

/**
 * Open the weekly PR through `gh`, carrying whichever receipts the keyless
 * legs produced. False means `gh pr create` refused.
 */
export async function openWeeklyUpdatePr(config: {
  decisionReceipts: string
  prBase: string | undefined
  pricingReceipts: string
  prTitlePrefix: string
}): Promise<boolean> {
  const { decisionReceipts, prBase, pricingReceipts, prTitlePrefix } = {
    __proto__: null,
    ...config,
  } as typeof config
  const date = new Date().toISOString().slice(0, 10)
  const title = `${prTitlePrefix} (${date})`
  const body =
    '## Weekly Update\n\nRan the deterministic chain (npm + lockstep + submodules + pins) with the on-device decision leg via the plain runner.\n' +
    (decisionReceipts === '' ? '' : `\n${decisionReceipts}`) +
    (pricingReceipts === '' ? '' : `\n${pricingReceipts}`)
  const prArgs = [
    'pr',
    'create',
    '--title',
    title,
    '--body',
    body,
    '--label',
    'dependencies',
    '--label',
    'automation',
  ]
  if (prBase) {
    prArgs.push('--base', prBase)
  }
  return await run('gh', prArgs)
}

export async function main(): Promise<void> {
  const scriptArgs = getScriptArgs()
  if (scriptArgs.includes('--validate-delivery')) {
    const defaultBranch = requiredFlag(scriptArgs, '--default-branch')
    await assertWeeklyUpdateBranchWrite({
      branch: requiredFlag(scriptArgs, '--branch'),
      changedFiles: await weeklyUpdateChangedFiles(
        requiredFlag(scriptArgs, '--base-ref'),
      ),
      currentBranch: await weeklyUpdateCurrentBranch(),
      defaultBranch,
    })
    return
  }
  if (scriptArgs.includes('--validate-branch-delete')) {
    await assertWeeklyUpdateBranchDelete({
      branch: requiredFlag(scriptArgs, '--branch'),
      defaultBranch: requiredFlag(scriptArgs, '--default-branch'),
      owned: scriptArgs.includes('--owned'),
    })
    return
  }
  // --check-updates: the deterministic gate as a standalone mode. Exits 0 when
  // there is actionable drift, 1 when there is not — so the
  // `weekly-update.md` check-updates job runs `weekly-update.mts --check-updates`
  // instead of an inline bash port, one source of the gate logic.
  if (process.argv.includes('--check-updates')) {
    const actionable = await hasActionableUpdates()
    logger.info(
      `[weekly-update] check-updates: ${actionable ? 'updates available' : 'nothing actionable'}.`,
    )
    process.exitCode = actionable ? 0 : 1
    return
  }

  // --shed-out-of-surface: revert every change outside the gh-aw
  // allowed-files surface into a shed commit so one out-of-surface path
  // cannot kill the whole weekly PR. Runs before create_pull_request.
  if (process.argv.includes('--shed-out-of-surface')) {
    await shedOutOfSurface()
    return
  }

  const opts = parseArgs(getScriptArgs())

  logger.info('[weekly-update] checking for actionable updates…')
  if (!(await hasActionableUpdates())) {
    logger.success('[weekly-update] nothing actionable — exiting (no-op).')
    return
  }

  // Deterministic chain — always, IN ORDER, before the AI advisory pass:
  // lockstep version-pin bumps → submodule remainder note → npm deps
  // (update.mts) → package-manager pins → gh-aw action pins. The chain is
  // best-effort: a non-zero step warns, the chain + run continue.
  const preChainHead = (await capture('git', ['rev-parse', 'HEAD'])).out.trim()
  logger.info('[weekly-update] running the deterministic chain…')
  await runDeterministicChain()

  const { decisionReceipts, pricingReceipts } = await runKeylessUpdateLegs({
    agentEnabled: opts.agent,
    preChainHead,
  })

  await runKeyedUpdateAgent({
    agentEnabled: opts.agent,
    decisionReceipts,
    updateEffort: opts.updateEffort,
    updateModel: opts.updateModel,
  })

  logger.info('[weekly-update] installing dependencies and applying fixes…')
  const installOk = await run('pnpm', ['install', '--no-frozen-lockfile'])
  const fixOk = installOk && (await run('pnpm', ['run', 'fix']))
  if (!fixOk) {
    logger.fail(
      '[weekly-update] install or fix failed after the update. ' +
        'Review the command output and repair the failure before opening a PR.',
    )
    process.exitCode = 1
    return
  }

  if (!opts.openPr) {
    logger.success(
      '[weekly-update] install and fix passed. Branch left as-is (no --pr). ' +
        'Commit the changes and open a PR, or re-run with --pr.',
    )
    return
  }

  logger.info('[weekly-update] install and fix passed — opening a PR via gh…')
  const opened = await openWeeklyUpdatePr({
    decisionReceipts,
    prBase: opts.prBase,
    pricingReceipts,
    prTitlePrefix: opts.prTitlePrefix,
  })
  if (!opened) {
    logger.fail(
      '[weekly-update] `gh pr create` failed — push the branch + open the PR manually.',
    )
    process.exitCode = 1
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'runs the weekly dependency update: gate, deterministic chain, decision legs, install, fix, PR',
  help: `Usage: node .vowen/scripts/weekly-update.mts [flags]

  --check-updates            standalone gate: exit 0 = updates, 1 = none
  --validate-delivery        verify the owned PR branch and changed-file surface
  --validate-branch-delete   verify an owned non-default branch before deletion
  --branch <branch>          branch for a delivery validation mode
  --default-branch <branch>  default branch for a delivery validation mode
  --base-ref <ref>           comparison ref for --validate-delivery
  --owned                    assert verified ownership for branch deletion
  --shed-out-of-surface      revert out-of-surface changes into a shed commit
  --no-agent                 skip the keyed agent fallback
  --pr / --no-pr             open a PR on pass (--pr is opt-in)
  --pr-base <branch>         PR base branch
  --pr-title-prefix <text>   PR title prefix
  --update-model <model>     agent model (default: ${FLOOR_MODEL})
  --update-effort <effort>   agent effort (default: ${FLOOR_EFFORT})`,
  json: 'result',
  intents: [
    'run weekly dependency update',
    'open weekly update pull request',
  ],
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
