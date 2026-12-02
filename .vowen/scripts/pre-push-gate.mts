#!/usr/bin/env node
// Run the pre-push gate — the deterministic executor for the vowen push
// workflow. The LAW lives in the post-push-ci-monitor-nudge hook + the CLAUDE.md
// push bullet; this is the convenience runner that sequences the gate so a push
// is never sent on a red tree.
//
// Runs, in order (stops + fails loud on the first preparation failure):
//   1. `pnpm run` update      — refresh tool/catalog pins, soak-held held
//   2. `pnpm install`         — reconcile the lockfile
//   3. `pnpm run` check --all --release — the vowen correctness and integrity
//      gates, FULL tier
//      (--release opts the interactive-skipped long poles + release/network
//      checks back in, so a push is gated on the complete set, not the fast
//      interactive subset).
// Lint, formatting, and coverage run in separate quality workflows.
//
// On all-green it prints the next step (push + watch CI). It does NOT push —
// pushing is a deliberate act the operator does after seeing green (the
// post-push-ci-monitor-nudge then reminds to drive CI to green). Landing on
// local main is the default; this gate guards the push when you choose to.
//
// Usage: node .vowen/scripts/pre-push-gate.mts

import { scriptStdio } from './process/script-output.mts'
import { spawn } from './process/child-process.mts'
import process from 'node:process'

import { getScriptLogger } from './process/script-output.mts'

import { isMainModule } from './process/is-main-module.mts'
import { runMain } from './process/main/run.mts'

import type { ScriptMeta } from './process/main/run.mts'

const logger = getScriptLogger()

// Steps that must succeed IN ORDER before anything can be verified: each one
// feeds the next, so a failure here makes every later result meaningless. These
// still stop the gate at the first red.
export const PREPARE_STEPS: ReadonlyArray<
  readonly [string, readonly string[]]
> = [
  ['pnpm', ['run', 'update']],
  ['pnpm', ['install']],
]

// The required correctness and integrity checks. Lint and formatting are
// advisory reports and coverage runs separately.
export const FAST_VERIFY_STEPS: ReadonlyArray<
  readonly [string, readonly string[]]
> = [['pnpm', ['run', 'check', '--all', '--release']]]

export const SLOW_VERIFY_STEPS: ReadonlyArray<
  readonly [string, readonly string[]]
> = []

// Every verification, cheap first. Exported for callers that want the list
// rather than the phasing.
export const VERIFY_STEPS: ReadonlyArray<readonly [string, readonly string[]]> =
  [...FAST_VERIFY_STEPS, ...SLOW_VERIFY_STEPS]

// The whole gate, in run order. Kept for callers that just want the sequence.
export const GATE_STEPS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ...PREPARE_STEPS,
  ...VERIFY_STEPS,
]

export interface GateDeps {
  runStep?:
    | ((cmd: string, args: readonly string[]) => Promise<number>)
    | undefined
}

export interface GateResult {
  ok: boolean
  // The first failing step, present only when !ok. Kept so existing callers
  // reading a single name still work; `failedAll` carries the full set.
  failed?: string | undefined
  // EVERY failing step, in run order. A prepare failure short-circuits, so this
  // holds one entry then; a verify failure collects all of them.
  failedAll?: readonly string[] | undefined
}

export async function defaultRunStep(
  cmd: string,
  args: readonly string[],
): Promise<number> {
  logger.log(`[pre-push-gate] → ${cmd} ${args.join(' ')}`)
  try {
    await spawn(cmd, [...args], { stdio: scriptStdio('inherit') })
    return 0
  } catch (e) {
    const code = (e as { code?: unknown | undefined } | undefined)?.code
    return typeof code === 'number' ? code : 1
  }
}

/**
 * Two phases keep setup separate from required verification:
 *
 * 1. PREPARE — in order, stop at the first red; each step feeds the next.
 * 2. VERIFY — run required correctness and integrity checks.
 *
 * Returns `{ ok: true }` only when every step passed. On failure `failedAll`
 * names every red found in the phase that failed.
 */
export async function runGate(
  deps?: GateDeps | undefined,
): Promise<GateResult> {
  const opts = {
    __proto__: null,
    runStep: defaultRunStep,
    ...deps,
  } as { [K in keyof GateDeps]-?: NonNullable<GateDeps[K]> }
  for (let i = 0, { length } = PREPARE_STEPS; i < length; i += 1) {
    const { 0: cmd, 1: args } = PREPARE_STEPS[i]!
    const code = await opts.runStep(cmd, args)
    if (code !== 0) {
      const label = `${cmd} ${args.join(' ')}`
      return { ok: false, failed: label, failedAll: [label] }
    }
  }
  const failedAll: string[] = []
  for (let i = 0, { length } = FAST_VERIFY_STEPS; i < length; i += 1) {
    const { 0: cmd, 1: args } = FAST_VERIFY_STEPS[i]!
    const code = await opts.runStep(cmd, args)
    if (code !== 0) {
      failedAll.push(`${cmd} ${args.join(' ')}`)
    }
  }
  if (failedAll.length) {
    return { ok: false, failed: failedAll[0], failedAll }
  }
  return { ok: true }
}

export async function main(): Promise<void> {
  const result = await runGate()
  if (!result.ok) {
    const reds = result.failedAll ?? [result.failed ?? 'unknown step']
    logger.fail(
      reds.length === 1
        ? `[pre-push-gate] RED at \`${reds[0]}\` — fix it before pushing; nothing pushed.`
        : `[pre-push-gate] RED at ${reds.length} steps — fix ALL of them before pushing; nothing pushed.`,
    )
    if (reds.length > 1) {
      for (let i = 0, { length } = reds; i < length; i += 1) {
        logger.error(`    ${reds[i]}`)
      }
      logger.log(
        '  Every required verification ran on purpose, so this is the full failure set.' +
          ' Repair it before running the gate again.',
      )
    }
    process.exitCode = 1
    return
  }
  logger.success('[pre-push-gate] GREEN — safe to push.')
  logger.log(
    '  Next: push, then drive CI to green —\n' +
      '    git push\n' +
      '    gh run watch   # the post-push-ci-monitor-nudge reminds you',
  )
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'runs preparation and required correctness and integrity checks before a push',
  help: 'Usage: node .vowen/scripts/pre-push-gate.mts',
  json: 'result',
  intents: [
    'run pre-push gate checks',
    'verify repository before git push',
  ],
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
