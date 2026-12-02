import { isCI } from '../env/ci.mts'
/**
 * @file Vowen check step registry — assembles the full `check --all` step
 *   list from its domain-split sibling registries (hooks-and-docs, paths-
 *   and-supply-chain, release-and-docs) plus the shared `run` step executor
 *   every domain file spawns steps through. check.mts composes this with CLI
 *   scope parsing, the repo-owned check discovery loop, and the concurrent
 *   run loop.
 */

import process from 'node:process'

import { errorMessage } from '../errors/message.mts'
import { spawn } from '../process/child-process.mts'

import { withFilteredTlsChildEnv } from '../process/tls-child-env.mts'

import { buildHookAndDocSteps } from './steps-hooks.mts'
import { buildPathsAndSupplyChainSteps } from './steps-paths.mts'
import { buildReleaseAndDocsSteps } from './steps-release.mts'
import { getActiveCheckSession } from './worker-runner.mts'
import { getEnvValue } from '../env/rewire.mts'

// One check's outcome: the exit-zero verdict, a short LABEL (so the parallel
// runner can name failures — concurrent output blocks can't be traced back to a
// step by position), and its FULL captured output (stdout + stderr). Output is
// CAPTURED, not inherited, so the runner prints each block atomically —
// concurrent checks would otherwise interleave their streams into noise.
export interface StepResult {
  label: string
  // Wall time of the check subprocess in milliseconds — the runner renders a
  // slowest-first timing summary so per-check latency regressions are visible
  // run over run.
  ms: number
  ok: boolean
  output: string
  // True when a release/CI-only step no-oped on the interactive tier (see
  // releaseStep). The runner tallies these into a one-line "N skipped" notice so
  // the reduced interactive coverage is never silent.
  skipped?: boolean | undefined
  advisorySkipped?: boolean | undefined
}

// A check step spawns its check subprocess and resolves a StepResult. Async so
// the runner can pool many concurrently — checks are READ-ONLY (enforced by
// check.mts's read-only-tree guard), so concurrent execution is race-free.
export type CheckStep = (() => Promise<StepResult>) & {
  advisory?: boolean | undefined
  exclusive?: boolean | undefined
  label?: string | undefined
}

export function exclusiveStep(
  cmdArgs: string[],
  options: { runner?: typeof run | undefined } = {},
): CheckStep {
  const runner = options.runner ?? run
  return Object.assign(() => runner('node', cmdArgs), {
    exclusive: true,
    label: stepLabel('node', cmdArgs),
  })
}

export function advisoryStep(cmdArgs: string[]): CheckStep {
  return Object.assign(() => run('node', cmdArgs), {
    advisory: true,
    label: stepLabel('node', cmdArgs),
  })
}

// The human label for a spawned check: the basename of the first `.mts` arg (the
// check script), else the first arg, else the command itself.
export function stepLabel(cmd: string, cmdArgs: readonly string[]): string {
  const script = cmdArgs.find(a => a.endsWith('.mts')) ?? cmdArgs[0]
  return script ? script.slice(script.lastIndexOf('/') + 1) : cmd
}

/**
 * The interpreter to spawn for `cmd`.
 *
 * A bare `node` resolves to the RUNNING interpreter, never to PATH. A check
 * runs under whatever node the caller was launched with — a version-managed
 * one under fnm, a GUI launch's minimal launchd PATH — and re-resolving the
 * bare name picks a different binary or none at all. Every step declares
 * `run('node', …)`, so translating once here covers all of them and no call
 * site can forget.
 */
export function resolveStepCommand(cmd: string): string {
  return cmd === 'node' ? process.execPath : cmd
}

async function spawnStep(
  cmd: string,
  cmdArgs: string[],
  label: string,
): Promise<StepResult> {
  const startMs = Date.now()
  try {
    const r = (await withFilteredTlsChildEnv(env =>
      spawn(resolveStepCommand(cmd), cmdArgs, {
        env,
        stdio: 'pipe',
        stdioString: true,
      }),
    )) as { stderr?: string | undefined; stdout?: string | undefined }
    return {
      label,
      ms: Date.now() - startMs,
      ok: true,
      output: `${r?.stdout ?? ''}${r?.stderr ?? ''}`,
    }
  } catch (e) {
    const err = e as {
      stderr?: string | undefined
      stdout?: string | undefined
    }
    const output = `${err?.stdout ?? ''}${err?.stderr ?? ''}`
    return {
      label,
      ms: Date.now() - startMs,
      ok: false,
      output: output || errorMessage(e) || String(e),
    }
  }
}

// Run `cmd cmdArgs` as a check step, CAPTURING its output. Delegates to the
// active warm worker / verdict-cache session when running inside `check.mts`,
// otherwise spawns directly. Resolves ok:true on exit 0, ok:false otherwise.
export async function run(cmd: string, cmdArgs: string[]): Promise<StepResult> {
  const label = stepLabel(cmd, cmdArgs)
  const session = getActiveCheckSession()
  if (session) {
    return session.execute(cmd, cmdArgs, label, () =>
      spawnStep(cmd, cmdArgs, label),
    )
  }
  return spawnStep(cmd, cmdArgs, label)
}

// A release/CI-only step. On the interactive tier (VOWEN_CHECK_RELEASE unset) it
// no-ops instantly — marked `skipped` so the runner tallies a one-line notice —
// so the wall-clock long poles (bundle round-trip, npm/pnpm pack, network
// audits) stay out of a dev's inner loop. The runner sets VOWEN_CHECK_RELEASE
// when invoked with --release or under CI, and pre-push-gate + CI both do, so
// the full set is always enforced before a push/merge.
export function releaseStep(cmdArgs: string[]): CheckStep {
  return () =>
    getEnvValue('VOWEN_CHECK_RELEASE')
      ? run('node', cmdArgs)
      : Promise.resolve({
          label: stepLabel('node', cmdArgs),
          ms: 0,
          ok: true,
          output: '',
          skipped: true,
        })
}

export function advisoryReleaseStep(cmdArgs: string[]): CheckStep {
  return Object.assign(
    () =>
      isCI()
        ? Promise.resolve({
            label: stepLabel('node', cmdArgs),
            ms: 0,
            ok: true,
            output: '',
            skipped: true,
            advisorySkipped: true,
          })
        : releaseStep(cmdArgs)(),
    { advisory: true },
  )
}

export function exclusiveReleaseStep(cmdArgs: string[]): CheckStep {
  return Object.assign(releaseStep(cmdArgs), { exclusive: true })
}

export function localSettingsStep(cmdArgs: string[]): CheckStep {
  return () =>
    isCI()
      ? Promise.resolve({
          label: stepLabel('node', cmdArgs),
          ms: 0,
          ok: true,
          output: '',
          skipped: true,
        })
      : releaseStep(cmdArgs)()
}

export function buildSteps(forwardedArgs: string[]): CheckStep[] {
  return [
    ...buildHookAndDocSteps(forwardedArgs),
    ...buildPathsAndSupplyChainSteps(),
    ...buildReleaseAndDocsSteps(),
  ]
}
