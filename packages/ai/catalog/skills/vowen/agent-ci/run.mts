#!/usr/bin/env node

import { mkdtempSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { getDefaultLogger } from '../_shared/scripts/runtime.mts'
import { isMainModule } from '../../../../../../.vowen/scripts/process/is-main-module.mts'
import { runMain } from '../../../../../../.vowen/scripts/process/main/run.mts'
import type { ScriptMeta } from '../../../../../../.vowen/scripts/process/main/run.mts'
import { spawn } from '../../../../../../.vowen/scripts/process/child-process.mts'

const logger = getDefaultLogger()

// The local-ci launcher exits 77 the instant a step pauses (stdout not a TTY).
const PAUSE_EXIT_CODE = 77

// Wrapper that guards gh-aw .lock.yml inputs; drop-in for the local-ci binary.
const LOCAL_CI_WRAPPER = '.vowen/scripts/ci/local/run.mts'

export const SCRIPT_META: ScriptMeta = {
  describe: 'Diagnose a local workflow and capture paused runner evidence.',
  help: 'Usage: pnpm run ci:diagnose [--workflow <path>] [--retry <runner>] [--from-step <number>] [--json]',
  json: 'native',
}

interface CliArgs {
  // Single workflow to validate (e.g. .github/workflows/build-curl.yml). When
  // omitted, runs all PR/push workflows for the branch (--all).
  workflow: string | undefined
  variables: string[]
  // Collapse a matrix to one representative leg for a fast first pass.
  noMatrix: boolean
  // Runner name from a prior `status: "paused"` verdict; present → resume that
  // runner after a local fix rather than launch a fresh run.
  retry: string | undefined
  // With --retry: resume from this step index, skip earlier passing steps.
  fromStep: number | undefined
  // GitHub token for fetching the example-org/vowen-registry reusable workflow.
  // Bare (true) → local-ci resolves via `gh auth token`; a string overrides.
  githubToken: boolean | string
  // Wall-clock cap on the whole run. Default 600s, single non-matrix workflow;
  // bump for a full local matrix (Docker image pulls + per-leg builds).
  budgetSec: number
}

// Patterns in a paused runner's log tail that mean "the local container can't
// reproduce this leg" — a boundary, not a code defect. Each maps to a
// human-readable reason the orchestrator relays. Ordered most-specific first.
const ENV_GAP_PATTERNS: ReadonlyArray<{ re: RegExp; reason: string }> = [
  {
    re: /libatomic\.so|libstdc\+\+\.so|GLIBC_\d|version `GLIBC/u,
    reason: 'Docker base image is missing a runner-only system library',
  },
  {
    re: /\/var\/run\/docker\.sock|Cannot connect to the Docker daemon/u,
    reason:
      'Docker daemon is not reachable (start OrbStack, confirm docker info)',
  },
  {
    re: /id-token|OIDC|depot\.dev|DEPOT_TOKEN|oidc-token/iu,
    reason: 'Depot/OIDC is unavailable locally — needs a real runner',
  },
  {
    re: /tart|sshpass|macOS runner|requires a macOS/iu,
    reason: 'macOS leg skipped locally (no tart/sshpass on this host)',
  },
]

export function classifyFailure(logTail: string): {
  classification: 'code' | 'env-gap'
  envGapReason: string | undefined
} {
  for (let i = 0, { length } = ENV_GAP_PATTERNS; i < length; i += 1) {
    const entry = ENV_GAP_PATTERNS[i]!
    if (entry.re.test(logTail)) {
      return { classification: 'env-gap', envGapReason: entry.reason }
    }
  }
  return { classification: 'code', envGapReason: undefined }
}

// Read the launcher's `run.paused` event (NDJSON on stdout) for the paused
// runner name and its retry command. Returns undefined fields when absent — the
// orchestrator then reads the human log tail to find the runner.
export function parsePausedRunner(output: string): {
  runnerName: string | undefined
  retryCmd: string | undefined
} {
  const lines = output.split(/\r?\n/)
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]!.trim()
    if (!line.startsWith('{') || !line.includes('run.paused')) {
      continue
    }
    try {
      const obj = JSON.parse(line) as {
        event?: string | undefined
        name?: string | undefined
        runner?: string | undefined
        retry_cmd?: string | undefined
      }
      if (obj.event === 'run.paused') {
        return {
          retryCmd: obj.retry_cmd,
          runnerName: obj.runner ?? obj.name,
        }
      }
    } catch {
      // Not the JSON line we want; keep scanning upward.
    }
  }
  return { retryCmd: undefined, runnerName: undefined }
}

export function buildLocalCiArgs(args: CliArgs): string[] {
  const ciArgs: string[] = [LOCAL_CI_WRAPPER]
  if (args.retry !== undefined) {
    ciArgs.push('retry', '--name', args.retry)
    if (args.fromStep !== undefined) {
      ciArgs.push('--from-step', String(args.fromStep))
    }
  } else if (args.workflow) {
    ciArgs.push('run', '--workflow', args.workflow)
  } else {
    ciArgs.push('run', '--all')
  }
  ciArgs.push('--quiet', '--pause-on-failure')
  if (args.noMatrix) {
    ciArgs.push('--no-matrix')
  }
  if (args.githubToken === true) {
    ciArgs.push('--github-token')
  } else if (typeof args.githubToken === 'string') {
    ciArgs.push('--github-token', args.githubToken)
  }
  for (const variable of args.variables) {
    ciArgs.push('--var', variable)
  }
  return ciArgs
}

export function formatLocalCiArgs(args: readonly string[]): string {
  const redacted = [...args]
  for (let index = 0; index < args.length; index += 1) {
    const next = args[index + 1]
    if (args[index] === '--var' && next !== undefined) {
      redacted[index + 1] = `${next.slice(0, next.indexOf('='))}=[redacted]`
      index += 1
    } else if (
      args[index] === '--github-token' &&
      next !== undefined &&
      !next.startsWith('--')
    ) {
      redacted[index + 1] = '[redacted]'
      index += 1
    }
  }
  return redacted.join(' ')
}

export function parseArgs(argv: readonly string[]): CliArgs {
  let workflow: string | undefined
  const variables: string[] = []
  let noMatrix = false
  let retry: string | undefined
  let fromStep: number | undefined
  let githubToken: boolean | string = true
  let budgetSec = 600
  for (let i = 0, { length } = argv; i < length; i += 1) {
    const a = argv[i]!
    if (a === '--workflow') {
      workflow = argv[++i]
    } else if (a === '--var') {
      const assignment = argv[++i]
      if (
        assignment === undefined ||
        !/^[A-Za-z_][A-Za-z0-9_]*=/.test(assignment)
      ) {
        throw new TypeError(
          'Invalid workflow variable in --var: expected NAME=value. Supply one assignment per flag; values may be empty.',
        )
      }
      variables.push(assignment)
    } else if (a === '--no-matrix') {
      noMatrix = true
    } else if (a === '--retry') {
      retry = argv[++i]
    } else if (a === '--from-step') {
      fromStep = Number(argv[++i])
    } else if (a === '--github-token') {
      const next = argv[i + 1]
      if (next !== undefined && !next.startsWith('--')) {
        githubToken = next
        i += 1
      } else {
        githubToken = true
      }
    } else if (a === '--budget-sec') {
      budgetSec = Number(argv[++i])
    } else if (a === '--help' || a === '-h') {
      printHelp()
      process.exit(0)
    } else {
      throw new Error(`Unknown argument: ${a}`)
    }
  }
  return {
    budgetSec,
    fromStep,
    githubToken,
    noMatrix,
    retry,
    variables,
    workflow,
  }
}

interface RunResult {
  status: 'green' | 'paused' | 'error'
  runnerName: string | undefined
  retryCmd: string | undefined
  classification: 'code' | 'env-gap' | undefined
  envGapReason: string | undefined
  logTailPath: string | undefined
  elapsedSec: number
}

export function printHelp(): void {
  logger.info(
    // CLI help text is intentionally a single multi-line block; splitting would
    // garble the columnar formatting users expect.
    // oxlint-disable-next-line vowen/no-logger-newline-literal -- CLI help
    `Usage: pnpm run ci:diagnose [--workflow .github/workflows/<wf>.yml] [--no-matrix]
                    [--retry <runner-name> [--from-step N]] [--github-token [T]]
                    [--budget-sec N] [--var NAME=value ...]

Drives Local CI in local Docker containers, surfaces the first paused step to a
tmp log tail, classifies it (code vs env-gap), and prints a JSON verdict on the
final line. Registered repairs run through pnpm run ci:fix before retry.

  --workflow     A single workflow to validate; omit to run all PR/push workflows.
  --no-matrix    Collapse a matrix to one representative leg (fast first pass).
  --retry        Resume a previously-paused runner after a local fix (by name).
  --from-step    With --retry: resume from step index N (skip passing steps).
  --github-token Bare → local-ci resolves via 'gh auth token'; or pass a token.
  --var          Set a workflow variable (repeatable; empty values are allowed).
  --budget-sec   Wall-clock cap (default 600; raise for a full local matrix).

Examples:
  pnpm run ci:diagnose --workflow .github/workflows/build-curl.yml --no-matrix
  pnpm run ci:diagnose                       (all PR/push workflows for the branch)
  pnpm run ci:diagnose --retry build-curl-linux-x64   (after fixing the paused leg)`,
  )
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2).filter(arg => arg !== '--json'))
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'local-ci-diagnostic.'))
  const started = Date.now()
  const ciArgs = buildLocalCiArgs(args)

  logger.info(
    `Running Local CI locally: node ${formatLocalCiArgs(ciArgs)}` +
      ` budget=${args.budgetSec}s`,
  )
  logger.info(`Log tail will be written under: ${tempDir}`)

  let result: RunResult
  try {
    // The wrapper passes through to local-ci; capture stdout/stderr so we can
    // parse the run.paused NDJSON event and dump the human log tail. The
    // launcher exits PAUSE_EXIT_CODE (77) on a pause — lib spawn rejects on a
    // non-zero exit carrying {code, stdout, stderr}, so a pause arrives as a
    // rejection, not a resolution.
    const r = await spawn(process.execPath, ciArgs, {
      stdio: 'pipe',
      stdioString: true,
      timeout: args.budgetSec * 1000,
    })
    // Clean exit → every local leg passed.
    result = {
      classification: undefined,
      elapsedSec: Math.round((Date.now() - started) / 1000),
      envGapReason: undefined,
      logTailPath: undefined,
      retryCmd: undefined,
      runnerName: undefined,
      status: 'green',
    }
    void r
  } catch (e) {
    const err = e as {
      code?: number | string | undefined
      stdout?: string | undefined
      stderr?: string | undefined
    }
    const out = `${String(err.stdout ?? '')}\n${String(err.stderr ?? '')}`
    if (err.code === PAUSE_EXIT_CODE) {
      const { retryCmd, runnerName } = parsePausedRunner(out)
      const tail = out.split(/\r?\n/).slice(-400).join('\n')
      const logTailPath = path.join(tempDir, 'paused-step.log')
      await fs.writeFile(logTailPath, tail)
      const { classification, envGapReason } = classifyFailure(tail)
      result = {
        classification,
        elapsedSec: Math.round((Date.now() - started) / 1000),
        envGapReason,
        logTailPath,
        retryCmd:
          retryCmd ??
          (runnerName ? `local-ci retry --name ${runnerName}` : undefined),
        runnerName,
        status: 'paused',
      }
    } else {
      // A non-pause, non-zero exit: local-ci itself errored (bad args, daemon
      // down before any step ran, workflow parse error). Surface the tail so
      // the orchestrator can read the real cause.
      const tail = out.split(/\r?\n/).slice(-400).join('\n')
      const logTailPath = path.join(tempDir, 'local-ci-error.log')
      await fs.writeFile(logTailPath, tail)
      result = {
        classification: undefined,
        elapsedSec: Math.round((Date.now() - started) / 1000),
        envGapReason: undefined,
        logTailPath,
        retryCmd: undefined,
        runnerName: undefined,
        status: 'error',
      }
    }
  }

  logger.info('')
  if (result.status === 'green') {
    logger.info('Locally green — every leg that can run locally passed.')
  } else if (result.status === 'paused') {
    logger.info(
      `Paused at runner=${result.runnerName ?? '(unknown)'}` +
        ` classification=${result.classification}` +
        `${result.envGapReason ? ` (${result.envGapReason})` : ''}`,
    )
    logger.info(`Paused-step log tail: ${result.logTailPath}`)
    if (result.retryCmd) {
      logger.info(
        'Run pnpm run ci:fix for code repairs, then retry through pnpm run ci:diagnose.',
      )
    }
  } else {
    logger.warn('Local CI errored before reaching a pausable step.')
    logger.info(`Error log tail: ${result.logTailPath}`)
  }
  // Final line is JSON — the orchestrator parses this.
  logger.info(JSON.stringify(result))
}

if (isMainModule(import.meta.url)) {
  runMain(main, SCRIPT_META)
}
