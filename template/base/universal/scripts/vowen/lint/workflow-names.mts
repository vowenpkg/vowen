import { compareStr } from '@fleet/lib-stable/sorts/strings'
import { readFileSync } from 'node:fs'
import { globSync } from '@fleet/lib-stable/globs/match'
import path from 'node:path'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { isMap, isSeq, parseDocument } from 'yaml'
import {
  displayNameViolation,
  jobDisplayNameViolation,
  matrixDisplayNameViolation,
  runDisplayNameViolation,
  stepDisplayNameViolation,
  workflowFilenameForDisplayName,
} from '../github/workflow-display-names.mts'
import { REPO_ROOT } from '../paths.mts'
import { isNeverGated } from './format-scope.mts'

const NPM_PUBLISH_RUN_NAMES = [
  'publish: npm (${{ inputs.coordinator-id || inputs.task-name }})',
  'publish: npm (${{ inputs.task-name }})',
] as const

function workflowStepNameProblems(steps: unknown, location: string): string[] {
  const problems: string[] = []
  if (isSeq(steps)) {
    for (const [index, step] of steps.items.entries()) {
      const parallelSteps = isMap(step) ? step.get('parallel') : undefined
      if (isSeq(parallelSteps)) {
        for (const [
          parallelIndex,
          parallelStep,
        ] of parallelSteps.items.entries()) {
          const stepProblem = stepDisplayNameViolation(
            isMap(parallelStep) ? parallelStep.get('name') : undefined,
            {
              uses: isMap(parallelStep) ? parallelStep.get('uses') : undefined,
            },
          )
          if (stepProblem) {
            problems.push(
              `${location} step ${index + 1} parallel step ${parallelIndex + 1} ${stepProblem}`,
            )
          }
        }
        continue
      }
      const stepProblem = stepDisplayNameViolation(
        isMap(step) ? step.get('name') : undefined,
        { uses: isMap(step) ? step.get('uses') : undefined },
      )
      if (stepProblem) {
        problems.push(`${location} step ${index + 1} ${stepProblem}`)
      }
    }
  }
  return problems
}

function workflowJobNameProblems(jobId: string, job: unknown): string[] {
  const problems: string[] = []
  const jobName = isMap(job) ? job.get('name') : undefined
  const jobProblem = jobDisplayNameViolation(jobName)
  if (jobProblem) {
    problems.push(`job ${jobId} ${jobProblem}`)
  }
  if (!isMap(job)) {
    return problems
  }
  const strategy = job.get('strategy')
  if (isMap(strategy) && strategy.has('matrix')) {
    const matrixProblem = matrixDisplayNameViolation(jobName)
    if (matrixProblem) {
      problems.push(`job ${jobId} ${matrixProblem}`)
    }
  }
  problems.push(...workflowStepNameProblems(job.get('steps'), `job ${jobId}`))
  return problems
}

export function workflowDisplayNameProblems(source: string): string[] {
  const document = parseDocument(source)
  if (document.errors.length) {
    return ['cannot validate workflow name because YAML parsing failed']
  }
  const name: unknown = document.get('name')
  if (typeof name !== 'string') {
    return ['requires a string workflow name']
  }
  const problem = displayNameViolation(name)
  const problems = problem ? [problem] : []
  const runName = document.get('run-name')
  const runProblem =
    name === 'publish: npm' || isNpmPublishRunName(runName)
      ? hasNpmPublishTaskNameContract(document)
        ? undefined
        : 'must use the validated publish task name contract'
      : runDisplayNameViolation(runName)
  if (runProblem) {
    problems.push(`run name ${runProblem}`)
  }
  const jobs = document.get('jobs')
  if (isMap(jobs)) {
    for (const entry of jobs.items) {
      problems.push(...workflowJobNameProblems(String(entry.key), entry.value))
    }
  }
  return problems
}

function npmPublishTaskExecutionIsGuarded(steps: unknown): boolean | undefined {
  if (!isSeq(steps)) {
    return undefined
  }
  const script = 'scripts/vowen/npm/publish/run-cli.mts'
  const execution = steps.items.findIndex(step => {
    const run: unknown = isMap(step) ? step.get('run') : undefined
    return (
      typeof run === 'string' &&
      run.split(/\r?\n/).some(line => {
        const { 0: executable, 1: entry } = line.trim().split(/\s+/)
        return executable === 'node' && entry === script
      })
    )
  })
  if (execution < 0) {
    return undefined
  }
  const command =
    'node scripts/vowen/registry/npm/publish-dispatch-context.mts --name "$PUBLISH_TASK_NAME"'
  const setup = steps.items.findIndex(
    step =>
      isMap(step) &&
      step.get('uses') === './.github/actions/vowen/setup-and-install',
  )
  const validation = steps.items.findIndex(
    step =>
      isMap(step) &&
      step.get('run') === command &&
      !step.has('if') &&
      !step.has('continue-on-error') &&
      step.getIn(['env', 'PUBLISH_TASK_NAME']) === '${{ inputs.task-name }}',
  )
  return setup >= 0 && validation > setup && execution > validation
}

function hasNpmPublishTaskNameContract(
  document: ReturnType<typeof parseDocument>,
): boolean {
  const runName = document.get('run-name')
  if (
    document.get('name') !== 'publish: npm' ||
    !isNpmPublishRunName(runName) ||
    !hasRequiredTaskNameInput(document)
  ) {
    return false
  }
  if (
    isCoordinatedNpmPublishRunName(runName) &&
    !hasCoordinatorInput(document)
  ) {
    return false
  }
  const jobs = document.get('jobs')
  if (!isMap(jobs)) {
    return false
  }
  let publisherFound = false
  for (const job of jobs.items) {
    const steps = isMap(job.value) ? job.value.get('steps') : undefined
    const publisher = npmPublishTaskExecutionIsGuarded(steps)
    if (publisher === false) {
      return false
    }
    publisherFound ||= publisher === true
  }
  return publisherFound
}

function isNpmPublishRunName(
  value: unknown,
): value is (typeof NPM_PUBLISH_RUN_NAMES)[number] {
  return (
    typeof value === 'string' &&
    NPM_PUBLISH_RUN_NAMES.some(name => name === value)
  )
}

function isCoordinatedNpmPublishRunName(value: unknown): boolean {
  return value === NPM_PUBLISH_RUN_NAMES[0]
}

function hasCoordinatorInput(
  document: ReturnType<typeof parseDocument>,
): boolean {
  return (
    document.getIn([
      'on',
      'workflow_dispatch',
      'inputs',
      'coordinator-id',
      'type',
    ]) === 'string' &&
    document.getIn([
      'on',
      'workflow_dispatch',
      'inputs',
      'coordinator-id',
      'required',
    ]) === false
  )
}

function hasRequiredTaskNameInput(
  document: ReturnType<typeof parseDocument>,
): boolean {
  return (
    document.getIn([
      'on',
      'workflow_dispatch',
      'inputs',
      'task-name',
      'type',
    ]) === 'string' &&
    document.getIn([
      'on',
      'workflow_dispatch',
      'inputs',
      'task-name',
      'required',
    ]) === true
  )
}

export function actionDisplayNameProblems(source: string): string[] {
  const document = parseDocument(source)
  if (document.errors.length) {
    return ['cannot validate action names because YAML parsing failed']
  }
  const problem = jobDisplayNameViolation(document.get('name'))
  const problems = problem ? [`action name ${problem}`] : []
  const runs = document.get('runs')
  if (isMap(runs) && runs.get('using') === 'composite') {
    const steps = runs.get('steps')
    if (!isSeq(steps)) {
      problems.push('action requires a composite steps list')
    } else {
      problems.push(...workflowStepNameProblems(steps, 'action'))
    }
  }
  return problems
}

function isActionManifest(file: string): boolean {
  // Root or template action manifest, with optional action subdirectories.
  return /^(?:template\/.+\/)?\.github\/actions\/(?:.+\/)?action\.ya?ml$/u.test(
    normalizePath(file),
  )
}

interface WorkflowNameOptions {
  files?: readonly string[] | undefined
  cwd?: string | undefined
}

export function workflowNameFiles(options: WorkflowNameOptions = {}): string[] {
  const cwd = options.cwd ?? REPO_ROOT
  const candidates =
    options.files ??
    globSync(
      [
        '.github/workflows/*.{yml,yaml}',
        'template/**/.github/workflows/*.{yml,yaml}',
        '.github/actions/**/action.{yml,yaml}',
        'template/**/.github/actions/**/action.{yml,yaml}',
      ],
      { cwd, dot: true },
    )
  const normalized = candidates.map(file =>
    normalizePath(path.isAbsolute(file) ? path.relative(cwd, file) : file),
  )
  const files = normalized.filter(file => !isNeverGated(file))
  return [...new Set(files)]
    .toSorted(compareStr)
    .filter(
      file =>
        isActionManifest(file) ||
        /^(?:template\/.+\/)?\.github\/workflows\/[^/]+\.ya?ml$/u.test(
          normalizePath(file),
        ),
    )
}

export function workflowNameDiagnostics(
  options: WorkflowNameOptions = {},
): string[] {
  const cwd = options.cwd ?? REPO_ROOT
  const files = workflowNameFiles(options)
  const diagnostics: string[] = []
  for (const file of files) {
    const source = readFileSync(path.join(cwd, file), 'utf8')
    const problems = isActionManifest(file)
      ? actionDisplayNameProblems(source)
      : workflowDisplayNameProblems(source)
    if (!isActionManifest(file)) {
      const document = parseDocument(source)
      const name = document.get('name')
      if (typeof name === 'string' && !displayNameViolation(name)) {
        const expected = workflowFilenameForDisplayName(name)
        const isCiWorkflow =
          path.basename(file) === 'ci.yml' && name.startsWith('ci: ')
        if (path.basename(file) !== expected && !isCiWorkflow) {
          problems.push(`filename must be ${expected}`)
        }
      }
    }
    for (const problem of problems) {
      diagnostics.push(
        `${file}: ${problem}. Fix the canonical label and sync its copies.`,
      )
    }
  }
  return diagnostics
}
