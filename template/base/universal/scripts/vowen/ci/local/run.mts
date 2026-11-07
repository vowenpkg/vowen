/*
 * @file Thin pass-through wrapper around Local CI (package: run-local-ci,
 *   binary: local-ci) that guards the one input it cannot handle: a gh-aw
 *   compiled `*.lock.yml`. Local CI parses workflows with GitHub's own
 *   `@actions/workflow-parser` (still a real dependency of run-local-ci, not
 *   replaced by the local emulation layer), whose `convertWorkflowTemplate`
 *   crashes on the gh-aw agent-runtime jobs (the `agent` / `conclusion` /
 *   `detection` jobs reference `inputs.aw_context` and the gh-aw container
 *   steps), so it returns a template with no `.jobs` and Local CI aborts
 *   every task with the cryptic `No jobs found in workflow`. gh-aw workflows
 *   are exercised with `gh aw trial`, an isolated trial repo, never Local CI
 *   — see docs/vowen/agents.md/shared-workflow-cascade.md. This wrapper
 *   makes that boundary legible instead of cryptic:
 *
 *   - An explicit `--workflow <X>.lock.yml` target exits with an informative
 *     error, the verified crash case — the reader is told to use `gh aw
 *     trial`.
 *   - In discovery mode (`--all`), it forwards to Local CI unchanged but first
 *     prints a one-line note for any `*.lock.yml` present in
 *     `.github/workflows/` so a surfaced skip/crash reads as expected, not
 *     mysterious. Everything else (args, stdio, exit code) passes through
 *     verbatim. Declared private inputs use the Sockeye broker. Public
 *     variables require explicit values and never receive embedded defaults.
 */

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { createRequire } from 'node:module'

import { spawn } from '@fleet/lib-stable/process/spawn/child'

import { REPO_ROOT } from '../../paths.mts'
import { withLocalDockerBuilder } from './docker.mts'
import { prepareLocalCiRunnerImage } from './runner-image.mts'
import { localCiKeelTokenEnvironment } from './vowen-token.mts'
import {
  LOCAL_CI_WORKFLOW_PRELOAD,
  validateLocalCiWorkflowCacheModes,
} from './workflow-adapter.mts'
import {
  requestedWorkflowCredentials,
  validateLocalCiPublicArguments,
} from './credential-contract.mts'
import { prepareSockeyeLaunch } from './credentials.mts'
import { describeLocalCiRequirements } from './requirements.mts'

import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import { getScriptLogger } from '../../process/script-output.mts'
import { renderScriptResult } from '../../process/script-result.mts'
import type { ScriptMeta } from '../../process/main/run.mts'

const logger = getScriptLogger()

const SCRIPT_META: ScriptMeta = {
  describe:
    'Run GitHub Actions locally with workflow and credential validation.',
  help: 'Usage: pnpm run ci:local [--workflow <path>] [--sockeye] [--requirements [--requirements-file]] [--json]\n--requirements emits workflow input names and sources as JSON without starting jobs. --requirements-file also saves .cache/vowen/local-ci/requirements.generated.json.\n--json preserves Local CI structured output; validation failures return a JSON error.',
  json: 'native',
}

function rejectLocalCi(error: string): number {
  if (process.argv.includes('--json')) {
    process.stdout.write(`${renderScriptResult({ exitCode: 1, error })}\n`)
  }
  return 1
}

const WORKFLOWS_DIR = path.join('.github', 'workflows')
const TRIAL_HINT =
  'gh-aw compiled .lock.yml workflows are not Local-CI-simulatable ' +
  '(GitHub’s @actions/workflow-parser crashes on their agent-runtime jobs). ' +
  'Exercise them with `gh aw trial <workflow>.md` against an isolated trial ' +
  'repo instead. See docs/vowen/agents.md/shared-workflow-cascade.md.'

export function logTrialHint(): void {
  logger.error(TRIAL_HINT)
}

export function isLockYmlTarget(value: string | undefined): boolean {
  return typeof value === 'string' && value.endsWith('.lock.yml')
}

/**
 * Pull the value passed to `--workflow` / `-w`, supporting both `--workflow
 * path` and `--workflow=path` forms.
 */
export function extractWorkflowTarget(argv: string[]): string | undefined {
  for (let i = 0, { length } = argv; i < length; i += 1) {
    const arg = argv[i]!
    if (arg === '--workflow' || arg === '-w') {
      return argv[i + 1]
    }
    if (arg.startsWith('--workflow=')) {
      return arg.slice('--workflow='.length)
    }
    if (arg.startsWith('-w=')) {
      return arg.slice('-w='.length)
    }
  }
  return undefined
}

export function listLockYmls(workflowsDir: string): string[] {
  if (!existsSync(workflowsDir)) {
    return []
  }
  return readdirSync(workflowsDir)
    .filter(name => name.endsWith('.lock.yml'))
    .toSorted()
}

function hasOneRequirementsWorkflow(argv: string[]): boolean {
  const selections = argv.filter(arg =>
    ['--workflow', '-w'].includes(arg.split('=', 1)[0]!),
  )
  validateLocalCiPublicArguments(argv, {
    readText: file => readFileSync(file, 'utf8'),
  })
  const target = extractWorkflowTarget(argv)
  return selections.length === 1 && Boolean(target) && !target!.startsWith('-')
}

export function reportLocalCiRequirements(
  target: string,
  options: { save?: boolean | undefined } = {},
): number {
  const opts = { __proto__: null, ...options } as typeof options
  const report = describeLocalCiRequirements(
    target,
    readFileSync(path.resolve(REPO_ROOT, target), 'utf8'),
  )
  const json = `${JSON.stringify(report, null, 2)}\n`
  if (opts.save) {
    const directory = path.join(REPO_ROOT, '.cache', 'keel', 'local-ci')
    mkdirSync(directory, { recursive: true })
    writeFileSync(path.join(directory, 'requirements.generated.json'), json)
  }
  process.stdout.write(json)
  return 0
}

function validateSelectedWorkflows(
  target: string | undefined,
  config: { discovery: boolean },
): void {
  const { discovery } = { __proto__: null, ...config } as typeof config
  const files =
    target !== undefined
      ? [target]
      : discovery && existsSync(WORKFLOWS_DIR)
        ? readdirSync(WORKFLOWS_DIR)
            .filter(file => /\.ya?ml$/u.test(file) && !isLockYmlTarget(file))
            .map(file => path.join(WORKFLOWS_DIR, file))
        : []
  for (const file of files) {
    const source = readFileSync(file, 'utf8')
    requestedWorkflowCredentials(source)
    validateLocalCiWorkflowCacheModes(source)
  }
}

export async function main(): Promise<number> {
  const supplied = process.argv.slice(2)
  const useSockeye = supplied.includes('--sockeye')
  const argv = supplied.filter(arg => arg !== '--sockeye')
  validateLocalCiPublicArguments(argv, {
    readText: file => readFileSync(file, 'utf8'),
  })
  const target = extractWorkflowTarget(argv)

  if (
    supplied.includes('--requirements-file') &&
    !supplied.includes('--requirements')
  ) {
    logger.error(
      'Local CI requirements file needs --requirements. Add --requirements and select one --workflow.',
    )
    return rejectLocalCi('Requirements file requested without --requirements.')
  }
  if (supplied.includes('--requirements') && !isLockYmlTarget(target)) {
    if (!hasOneRequirementsWorkflow(argv)) {
      logger.error(
        'Local CI requirements need one workflow. Supply --workflow .github/workflows/ci-gates.yml.',
      )
      return rejectLocalCi('Requirements need one explicit workflow.')
    }
    return reportLocalCiRequirements(target!, {
      save: supplied.includes('--requirements-file'),
    })
  }

  // Verified crash case: an explicit .lock.yml target. Fail loudly + usefully
  // rather than letting Local CI throw `No jobs found`.
  if (isLockYmlTarget(target)) {
    logger.error(`Local CI cannot run the gh-aw lock file ${target}.`)
    logTrialHint()
    return rejectLocalCi(`Local CI cannot run the gh-aw lock file ${target}.`)
  }

  // Discovery mode: note any gh-aw locks so a surfaced skip/crash is expected.
  if (useSockeye && !target) {
    logger.error(
      'Sockeye requires one explicit --workflow. Select a workflow before requesting credentials.',
    )
    return rejectLocalCi('Sockeye requires one explicit --workflow.')
  }
  const selectedArgs =
    target !== undefined
      ? argv.filter(arg => arg !== '--all' && arg !== '-a')
      : argv
  const isDiscovery =
    selectedArgs.includes('--all') || selectedArgs.includes('-a')
  if (isDiscovery) {
    const locks = listLockYmls(WORKFLOWS_DIR)
    if (locks.length) {
      logger.warn(
        `Skipping ${locks.length} gh-aw lock file(s) Local CI cannot parse: ` +
          `${locks.join(', ')}.`,
      )
      logger.warn(TRIAL_HINT)
    }
  }

  validateSelectedWorkflows(target, { discovery: isDiscovery })

  return withLocalDockerBuilder(async env => {
    const runnerEnv =
      selectedArgs[0] === 'run'
        ? await prepareLocalCiRunnerImage(REPO_ROOT, env)
        : env
    if (useSockeye) {
      const launch = await prepareSockeyeLaunch({
        root: REPO_ROOT,
        args: selectedArgs,
        env: runnerEnv,
      })
      const result = await spawn(launch.command, launch.args, {
        env: launch.env,
        shell: false,
        stdio: 'inherit',
      })
      return result.code ?? 1
    }
    const entry = createRequire(path.join(REPO_ROOT, 'package.json')).resolve(
      'run-local-ci/native-launcher',
    )
    const result = await spawn(
      process.execPath,
      ['--import', LOCAL_CI_WORKFLOW_PRELOAD, entry, ...selectedArgs],
      {
        env: localCiKeelTokenEnvironment(runnerEnv),
        shell: false,
        stdio: 'inherit',
      },
    )
    return result.code ?? 1
  })
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
