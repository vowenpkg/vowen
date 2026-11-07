import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import { parse } from 'yaml'
import type { CacheAccessMode } from '../../cache/mode.mts'

export { resolveLocalCiJobOutputs } from './workflow/outputs.mts'

export const LOCAL_CI_WORKFLOW_PRELOAD = fileURLToPath(
  new URL('./workflow-preload.mts', import.meta.url),
)
export const LOCAL_CI_WORKFLOW_ADAPTER_FILES = [
  LOCAL_CI_WORKFLOW_PRELOAD,
  fileURLToPath(import.meta.url),
  fileURLToPath(new URL('./git/shim.mts', import.meta.url)),
  fileURLToPath(new URL('./secrets.mts', import.meta.url)),
  fileURLToPath(new URL('./workflow/outputs.mts', import.meta.url)),
  fileURLToPath(new URL('../../paths.mts', import.meta.url)),
]
const pinnedGithubServerUrl = 'https://github.com'
const cacheModes: readonly CacheAccessMode[] = [
  'none',
  'read',
  'write',
  'write-only',
]

function cacheMode(value: unknown, where: string): CacheAccessMode | undefined {
  if (value === undefined) {
    return undefined
  }
  if (
    typeof value === 'string' &&
    cacheModes.includes(value as CacheAccessMode)
  ) {
    return value as CacheAccessMode
  }
  throw new Error(
    `Local CI cache mode is invalid. Where: ${where}. Saw: ${JSON.stringify(value)}; wanted none, read, write, or write-only. Fix: use a supported literal cache-mode.`,
  )
}

export function validateLocalCiWorkflowCacheModes(source: string): void {
  const workflow: unknown = parse(source)
  if (!isPlainObject(workflow)) {
    return
  }
  const mode = cacheMode(workflow['cache-mode'], 'workflow')
  const jobs = workflow['jobs']
  if (!isPlainObject(jobs)) {
    return
  }
  for (const [jobId, job] of Object.entries(jobs)) {
    if (!isPlainObject(job)) {
      continue
    }
    const effective = cacheMode(job['cache-mode'], `job ${jobId}`) ?? mode
    if (effective !== undefined && job['uses'] !== undefined) {
      throw new Error(
        `Local CI cannot enforce a reusable workflow cache cap. Where: job ${jobId}. Saw: cache-mode ${effective}; wanted a supported local cache boundary. Fix: verify this reusable workflow with hosted CI.`,
      )
    }
  }
  if (hasCacheModeExpression(workflow)) {
    throw new Error(
      'Local CI cannot expand the cache mode in workflow expressions. Where: workflow environment. Saw: an ACTIONS_CACHE_MODE expression; wanted runtime access. Fix: read ACTIONS_CACHE_MODE from the step process environment.',
    )
  }
}

function hasCacheModeExpression(value: unknown): boolean {
  const pending = [value]
  const visited = new WeakSet<object>()
  while (pending.length > 0) {
    const current = pending.pop()
    if (typeof current === 'string') {
      // Match cache mode reads inside an expression using dot or bracket access.
      if (
        /\$\{\{[^}]*\benv\s*(?:\.\s*ACTIONS_CACHE_MODE|\[\s*['"]ACTIONS_CACHE_MODE['"]\s*\])/iu.test(
          current,
        )
      ) {
        return true
      }
    } else if (
      (Array.isArray(current) || isPlainObject(current)) &&
      !visited.has(current)
    ) {
      visited.add(current)
      pending.push(...Object.values(current))
    }
  }
  return false
}

export function extendLocalCiWorkflowSchema(source: string): string {
  const schema: unknown = JSON.parse(source)
  if (!isPlainObject(schema) || !isPlainObject(schema['definitions'])) {
    throw new Error(
      'Local CI parser schema is unavailable. Where: workflow schema. Saw: missing definitions; wanted the installed parser schema. Fix: reinstall the pinned Local CI dependency.',
    )
  }
  const definitions = schema['definitions']
  for (const name of [
    'workflow-root',
    'workflow-root-strict',
    'job-factory',
    'workflow-job',
  ]) {
    const definition = definitions[name]
    const mapping = isPlainObject(definition)
      ? definition['mapping']
      : undefined
    const properties = isPlainObject(mapping)
      ? mapping['properties']
      : undefined
    if (!isPlainObject(properties) || Object.hasOwn(properties, 'cache-mode')) {
      throw new Error(
        `Local CI parser schema changed. Where: ${name}. Saw: an unsupported cache-mode schema; wanted the pinned parser schema. Fix: review the Local CI adapter for this parser version.`,
      )
    }
    properties['cache-mode'] = 'keel-cache-mode'
  }
  definitions['keel-cache-mode'] = {
    'one-of': cacheModes.map(mode => `keel-cache-mode-${mode}`),
  }
  for (let index = 0, { length } = cacheModes; index < length; index += 1) {
    const mode = cacheModes[index]!
    definitions[`keel-cache-mode-${mode}`] = { string: { constant: mode } }
  }
  return JSON.stringify(schema)
}

export function adaptLocalCiWorkflowSteps<
  T extends {
    Env?: Record<string, string> | undefined
    [key: string]: unknown
  },
>(source: string, jobId: string, steps: T[]): T[] {
  validateLocalCiWorkflowCacheModes(source)
  const workflow: unknown = parse(source)
  if (!isPlainObject(workflow) || !isPlainObject(workflow['jobs'])) {
    throw new Error(
      'Local CI workflow has no job mapping. Where: cache mode adapter. Saw: absent jobs; wanted parsed workflow jobs. Fix: provide a valid workflow.',
    )
  }
  const jobs = workflow['jobs']
  const job =
    jobs[jobId] ??
    Object.values(jobs).find(
      value => isPlainObject(value) && value['name'] === jobId,
    )
  if (!isPlainObject(job)) {
    throw new Error(
      `Local CI job was not found. Where: cache mode adapter. Saw: ${jobId}; wanted a workflow job. Fix: select an existing job.`,
    )
  }
  const mode =
    cacheMode(job['cache-mode'], `job ${jobId}`) ??
    cacheMode(workflow['cache-mode'], 'workflow')
  if (mode === undefined) {
    return steps
  }
  return steps.map(step => ({
    __proto__: null,
    ...step,
    Env: { ...step.Env, ACTIONS_CACHE_MODE: mode },
  }))
}

export function readLocalCiWorkflowSource(filename: string): string {
  const source = readFileSync(filename, 'utf8')
  validateLocalCiWorkflowCacheModes(source)
  return source
}

export function adaptLocalCiContainerEnvironment(
  environment: readonly string[],
): string[] {
  return [
    ...environment.filter(
      value =>
        !value.startsWith('GIT_TERMINAL_PROMPT=') &&
        !value.startsWith('ZIZMOR_OFFLINE='),
    ),
    'GIT_TERMINAL_PROMPT=0',
    'ZIZMOR_OFFLINE=true',
  ]
}

function replacePinnedSource(
  source: string,
  before: string,
  after: string,
  expected: number,
  where: string,
): string {
  const matches = source.split(before).length - 1
  if (matches !== expected) {
    throw new Error(
      `Local CI source changed. Where: ${where}. Saw: ${matches} matching source spans; wanted ${expected}. Fix: review the parser adapter for the pinned Local CI version.`,
    )
  }
  return source.split(before).join(after)
}

export function adaptLocalCiWorkflowParserSource(source: string): string {
  let adapted = replacePinnedSource(
    source,
    'function buildStepEnv(rawYaml, rawJob, rawStep, repoPath, secrets, matrixContext, needsContext, inputsContext, vars, runnerContext) {',
    'function buildStepEnv(rawYaml, rawJob, rawStep, repoPath, secrets, matrixContext, needsContext, inputsContext, vars, runnerContext, githubContext) {',
    1,
    'workflow parser step environment',
  )
  adapted = replacePinnedSource(
    adapted,
    'export async function parseWorkflowSteps(filePath, taskName, secrets, matrixContext, needsContext, inputsContext, vars) {',
    'export async function parseWorkflowSteps(filePath, taskName, secrets, matrixContext, needsContext, inputsContext, vars, githubContext) {',
    1,
    'workflow parser entrypoint',
  )
  adapted = replacePinnedSource(
    adapted,
    'expandExpressions(String(v), repoPath, secrets, matrixContext, needsContext, inputsContext, vars, runnerContext, envContext)',
    'expandExpressions(String(v), repoPath, secrets, matrixContext, needsContext, inputsContext, vars, runnerContext, envContext, githubContext)',
    1,
    'workflow and job environment expansion',
  )
  adapted = replacePinnedSource(
    adapted,
    'buildStepEnv(rawYaml, rawJob, rawStep, repoPath, secrets, matrixContext, needsContext, inputsContext, vars, runnerContext)',
    'buildStepEnv(rawYaml, rawJob, rawStep, repoPath, secrets, matrixContext, needsContext, inputsContext, vars, runnerContext, githubContext)',
    1,
    'workflow parser step environment call',
  )
  adapted = replacePinnedSource(
    adapted,
    'runnerContext, stepEnv)',
    'runnerContext, stepEnv, githubContext)',
    5,
    'step name, run script, and action input expansion',
  )
  adapted = replacePinnedSource(
    adapted,
    'export async function getWorkflowTemplate(filePath) {',
    'async function getWorkflowTemplateOriginal(filePath) {',
    1,
    'workflow parser template export',
  )
  adapted = replacePinnedSource(
    adapted,
    'await getWorkflowTemplate(filePath)',
    'await getWorkflowTemplateOriginal(filePath)',
    1,
    'workflow parser template call',
  )
  adapted = replacePinnedSource(
    adapted,
    'export async function parseWorkflowSteps(filePath, taskName, secrets, matrixContext, needsContext, inputsContext, vars, githubContext) {',
    'async function parseWorkflowStepsOriginal(filePath, taskName, secrets, matrixContext, needsContext, inputsContext, vars, githubContext) {',
    1,
    'workflow parser step export',
  )
  return adapted
}

export function adaptLocalCiRunCommandSource(source: string): string {
  let adapted = replacePinnedSource(
    source,
    'sha: realHeadSha,',
    `sha: realHeadSha,\n            server_url: '${pinnedGithubServerUrl}',`,
    2,
    'Local CI GitHub context construction',
  )
  adapted = replacePinnedSource(
    adapted,
    'parseWorkflowSteps(workflowPath, options.spec.jobId, secrets, undefined, undefined, undefined, options.vars)',
    'parseWorkflowSteps(workflowPath, options.spec.jobId, secrets, undefined, undefined, undefined, options.vars, workflowExpressionContext.githubContext)',
    1,
    'Local CI prewarm workflow parsing',
  )
  adapted = replacePinnedSource(
    adapted,
    'parseWorkflowSteps(ej.workflowPath, actualTaskName, secrets, ej.matrixContext, undefined, inputsContext, vars)',
    'parseWorkflowSteps(ej.workflowPath, actualTaskName, secrets, ej.matrixContext, undefined, inputsContext, vars, workflowGithubContext)',
    1,
    'Local CI scheduled workflow parsing',
  )
  adapted = replacePinnedSource(
    adapted,
    'expandExpressions(v, repoRoot, secrets, undefined, undefined, undefined, vars)',
    'expandExpressions(v, repoRoot, secrets, undefined, undefined, undefined, vars, undefined, undefined, { ...workflowGithubContext, token: secrets["GITHUB_TOKEN"] ?? "" })',
    1,
    'Local CI scheduled reusable workflow inputs',
  )
  adapted = replacePinnedSource(
    adapted,
    'expandExpressions(v, repoRoot, secrets, undefined, needsContext, undefined, vars)',
    'expandExpressions(v, repoRoot, secrets, undefined, needsContext, undefined, vars, undefined, undefined, { ...workflowGithubContext, token: secrets["GITHUB_TOKEN"] ?? "" })',
    1,
    'Local CI job reusable workflow inputs',
  )
  adapted = replacePinnedSource(
    adapted,
    'parseWorkflowSteps(ej.workflowPath, actualTaskName, secrets, matrixContext, needsContext, inputsContext, vars)',
    'parseWorkflowSteps(ej.workflowPath, actualTaskName, secrets, matrixContext, needsContext, inputsContext, vars, workflowGithubContext)',
    1,
    'Local CI job workflow parsing',
  )
  adapted = replacePinnedSource(
    adapted,
    [
      '        if (result.outputs && Object.keys(result.outputs).length > 0) {',
      '            const outputDefs = parseJobOutputDefs(ej.workflowPath, actualTaskName);',
      '            if (Object.keys(outputDefs).length > 0) {',
      '                result.outputs = resolveJobOutputs(outputDefs, result.outputs);',
      '            }',
      '        }',
    ].join('\n'),
    [
      '        const outputDefs = parseJobOutputDefs(ej.workflowPath, actualTaskName);',
      '        if (Object.keys(outputDefs).length > 0) {',
      '            result.outputs = resolveLocalCiJobOutputs(outputDefs, result.outputs,',
      '                expression => expandExpressions(expression, repoRoot, secrets, matrixContext, needsContext, inputsContext, vars, undefined, undefined, { ...workflowGithubContext, token: secrets["GITHUB_TOKEN"] ?? "" }));',
      '        }',
    ].join('\n'),
    1,
    'Local CI contextual job outputs',
  )
  return adapted
}
