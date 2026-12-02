import { isMap, isSeq, parseDocument } from 'yaml'

export type ManifestUseRole = 'step' | 'composite-step' | 'reusable-workflow'

export interface ManifestUse {
  readonly raw: string
  readonly role: ManifestUseRole
}

export interface ManifestUsesResult {
  readonly stepCount: number
  readonly uses: readonly ManifestUse[]
}

const maximumManifestBytes = 1024 * 1024

export function parseActionsLockManifestYaml(
  source: string,
  label: string,
): unknown {
  if (Buffer.byteLength(source, 'utf8') > maximumManifestBytes) {
    throw new Error(
      `workflow source exceeds the ${maximumManifestBytes}-byte limit: ${label}`,
    )
  }
  const document = parseDocument(source, {
    uniqueKeys: true,
    strict: true,
    version: '1.2',
  })
  if (document.errors.length > 0) {
    throw new Error(
      `invalid workflow YAML ${label}: ${document.errors.map(error => error.message).join('; ')}`,
    )
  }
  return document.toJS()
}

export function parseWorkflowManifestUses(
  value: unknown,
  sourcePath: string,
): ManifestUsesResult {
  const root = objectRecord(value, sourcePath)
  const jobs = Object.values(objectRecord(root['jobs'], `${sourcePath}.jobs`))
  const uses: ManifestUse[] = []
  let stepCount = 0
  for (let i = 0, { length } = jobs; i < length; i += 1) {
    const job = jobs[i]!
    const jobRecord = objectRecord(job, `${sourcePath} job`)
    const jobUses = jobRecord['uses']
    if (typeof jobUses === 'string') {
      uses.push({ raw: jobUses, role: 'reusable-workflow' })
      continue
    }
    if (jobUses !== undefined) {
      throw new Error(`${sourcePath} job uses must be a string`)
    }
    const steps = jobRecord['steps']
    if (steps === undefined) {
      continue
    }
    if (!Array.isArray(steps)) {
      throw new Error(`${sourcePath} job steps must be a sequence`)
    }
    for (const step of steps) {
      stepCount += 1
      const stepRecord = objectRecord(step, `${sourcePath} step`)
      const raw = stepRecord['uses']
      if (raw === undefined) {
        continue
      }
      if (typeof raw !== 'string') {
        throw new Error(`${sourcePath} step uses must be a string`)
      }
      uses.push({ raw, role: 'step' })
    }
  }
  return { stepCount, uses }
}

export function parseCompositeActionManifestUses(
  value: unknown,
  sourcePath: string,
): ManifestUsesResult {
  const manifest = objectRecord(value, sourcePath)
  const runs = objectRecord(manifest['runs'], `${sourcePath}.runs`)
  if (runs['using'] !== 'composite') {
    return { stepCount: 0, uses: [] }
  }
  const steps = runs['steps']
  if (!Array.isArray(steps)) {
    throw new Error(`${sourcePath}.runs.steps must be a sequence`)
  }
  const uses: ManifestUse[] = []
  let stepCount = 0
  for (const step of steps) {
    stepCount += 1
    const stepRecord = objectRecord(step, `${sourcePath} step`)
    const raw = stepRecord['uses']
    if (raw === undefined) {
      continue
    }
    if (typeof raw !== 'string') {
      throw new Error(`${sourcePath} step uses must be a string`)
    }
    uses.push({ raw, role: 'composite-step' })
  }
  return { stepCount, uses }
}

function objectRecord(value: unknown, label: string): Record<string, unknown> {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    isMap(value) ||
    isSeq(value)
  ) {
    throw new Error(`${label} must be a mapping`)
  }
  return value as Record<string, unknown>
}
