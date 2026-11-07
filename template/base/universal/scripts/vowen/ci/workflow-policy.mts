import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import { parse } from 'yaml'

export interface CiWorkflowJobPolicy {
  readonly name: string
  readonly required: boolean
  readonly steps: readonly string[]
}

export interface CiWorkflowPolicy {
  readonly workflow: string
  readonly jobs: readonly CiWorkflowJobPolicy[]
}

const MAX_JOBS = 256
// Capture the matrix key by name so replacement arguments cannot be mistaken for matches.
const matrixExpression = /\$\{\{\s*matrix\.(?<key>[A-Za-z0-9_-]+)\s*\}\}/gu
type MatrixValue = string | number | boolean

function matrixValue(value: unknown): value is MatrixValue {
  return (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  )
}

function matrixValues(value: unknown): value is MatrixValue[] {
  return Array.isArray(value) && value.every(matrixValue)
}

function record(value: unknown, where: string): Record<string, unknown> {
  if (!isPlainObject(value)) {
    throw new Error(`Unsupported CI workflow ${where}.`)
  }
  return value
}

function assertMatrixBound(variants: readonly unknown[]): void {
  if (variants.length > MAX_JOBS) {
    throw new Error('CI workflow matrix exceeds its expansion bound.')
  }
}

function includeVariants(
  entries: unknown[],
  axes: Array<[string, unknown]>,
): Array<Map<string, MatrixValue>> {
  if (entries.length === 0) {
    throw new Error('Unsupported CI workflow matrix include.')
  }
  if (axes.length > 0) {
    throw new Error('Unsupported CI workflow matrix axes with include entries.')
  }
  assertMatrixCount(entries.length)
  return entries.map(entry => {
    const included = record(entry, 'matrix include entry')
    if (Object.keys(included).length === 0) {
      throw new Error('Unsupported empty CI workflow matrix include entry.')
    }
    return new Map(
      Object.entries(included).map(([key, value]): [string, MatrixValue] => {
        if (!matrixValue(value)) {
          throw new Error('Unsupported CI workflow matrix value.')
        }
        return [key, value]
      }),
    )
  })
}

function assertMatrixCount(count: number): void {
  if (count > MAX_JOBS) {
    throw new Error('CI workflow matrix exceeds its expansion bound.')
  }
}

function matrixVariants(
  strategy: unknown,
): ReadonlyArray<ReadonlyMap<string, MatrixValue>> {
  if (strategy === undefined) {
    return [new Map()]
  }
  const matrix = record(record(strategy, 'strategy')['matrix'], 'matrix')
  const axes = Object.entries(matrix).filter(([key]) => key !== 'include')
  let variants: Array<Map<string, MatrixValue>> = [new Map()]
  for (const [key, rawValues] of axes) {
    if (
      !matrixValues(rawValues) ||
      rawValues.length === 0 ||
      rawValues.length > MAX_JOBS
    ) {
      throw new Error(`Unsupported CI workflow matrix axis ${key}.`)
    }
    if (variants.length * rawValues.length > MAX_JOBS) {
      throw new Error('CI workflow matrix exceeds its expansion bound.')
    }
    variants = variants.flatMap(variant =>
      rawValues.map(value => new Map(variant).set(key, value)),
    )
    assertMatrixBound(variants)
  }
  const include = matrix['include']
  if (include !== undefined) {
    if (!Array.isArray(include)) {
      throw new Error('Unsupported CI workflow matrix include.')
    }
    variants = includeVariants(include, axes)
    assertMatrixBound(variants)
  }
  assertMatrixBound(variants)
  return variants
}

function expandName(
  template: string,
  variant: ReadonlyMap<string, MatrixValue>,
): string {
  const expanded = template.replace(
    matrixExpression,
    (...args: [string, string]) => {
      const key = args[1]
      const value = variant.get(key)
      if (value === undefined) {
        throw new Error(`Unsupported CI workflow expression matrix.${key}.`)
      }
      return String(value)
    },
  )
  if (/\$\{\{/u.test(expanded)) {
    throw new Error('Unsupported CI workflow expression.')
  }
  return expanded
}

function ciWorkflowNameIsValid(
  workflow: string,
  root: Record<string, unknown>,
): boolean {
  return (
    workflow !== 'ci.yml' ||
    (typeof root['name'] === 'string' && root['name'].startsWith('ci:'))
  )
}

function mandatoryCiStepName(
  rawStep: unknown,
  id: string,
  index: number,
): string | undefined {
  const step = record(rawStep, `job ${id} step ${index + 1}`)
  if (step['if'] !== undefined) {
    return undefined
  }
  const hasRun = typeof step['run'] === 'string' && step['run'].trim() !== ''
  const hasUses = typeof step['uses'] === 'string' && step['uses'].trim() !== ''
  if (
    typeof step['name'] !== 'string' ||
    step['name'].trim() === '' ||
    hasRun === hasUses
  ) {
    throw new Error(`Unsupported executable step in CI job ${id}.`)
  }
  return step['name']
}

function policyJobNamesAreValid(
  names: string[],
  id: string,
  required: boolean,
): void {
  if (required && names.length === 0) {
    throw new Error(`CI job ${id} has no mandatory executable steps.`)
  }
  if (new Set(names).size !== names.length) {
    throw new Error(`CI job ${id} has duplicate executable step names.`)
  }
}

function parseCiWorkflowJob(
  id: string,
  rawJob: unknown,
): CiWorkflowJobPolicy[] {
  const job = record(rawJob, `job ${id}`)
  if (job['uses'] !== undefined) {
    throw new Error(`Unsupported reusable CI job ${id}.`)
  }
  const required = job['if'] === undefined && job['continue-on-error'] !== true
  const steps = job['steps']
  if (!Array.isArray(steps) || steps.length === 0) {
    throw new Error(`CI job ${id} has no steps.`)
  }
  const names = steps
    .map((rawStep, index) => mandatoryCiStepName(rawStep, id, index))
    .filter((name): name is string => name !== undefined)
  policyJobNamesAreValid(names, id, required)
  return matrixVariants(job['strategy']).map(variant => ({
    __proto__: null,
    name: expandName(
      typeof job['name'] === 'string' ? job['name'] : id,
      variant,
    ),
    required,
    steps: names.map(step => expandName(step, variant)),
  }))
}

function policyJobsAreValid(jobs: CiWorkflowJobPolicy[]): void {
  if (
    jobs.length === 0 ||
    !jobs.some(job => job.required) ||
    jobs.length > MAX_JOBS ||
    new Set(jobs.map(job => job.name)).size !== jobs.length
  ) {
    throw new Error('CI workflow has empty, duplicate, or excessive jobs.')
  }
}

export function parseCiWorkflowPolicy(
  source: string,
  workflow: string,
): CiWorkflowPolicy {
  const root = record(parse(source), 'document')
  if (!ciWorkflowNameIsValid(workflow, root)) {
    throw new Error('ci.yml must declare a workflow name beginning with ci:.')
  }
  const rawJobs = record(root['jobs'], 'jobs')
  const jobs = Object.entries(rawJobs).flatMap(([id, rawJob]) =>
    parseCiWorkflowJob(id, rawJob),
  )
  policyJobsAreValid(jobs)
  return { workflow, jobs }
}
