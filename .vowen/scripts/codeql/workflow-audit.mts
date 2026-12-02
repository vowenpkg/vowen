import crypto from 'node:crypto'
import { lstat, readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { parse } from 'yaml'
import { sharedGithubWorkflowsPath } from '../paths/util.mts'
import { isRecord } from './policy.mts'

interface AuditEntry {
  readonly path: string
  readonly sha256: string
  readonly events: readonly string[]
}

export interface WorkflowAudit {
  readonly schemaVersion: 1
  readonly status: 'safe' | 'blocked'
  readonly digest: string
  readonly workflows: readonly AuditEntry[]
  readonly problems: readonly string[]
}

function isPermissionsReadOnly(value: unknown): boolean {
  if (value === 'read-all') {
    return true
  }
  if (value === 'none') {
    return true
  }
  if (!isRecord(value)) {
    return false
  }
  return Object.values(value).every(
    permission => permission === 'none' || permission === 'read',
  )
}

function branchMayMatch(value: unknown, branch: string): boolean {
  if (value === undefined) {
    return true
  }
  if (!Array.isArray(value) || value.some(entry => typeof entry !== 'string')) {
    return true
  }
  const patterns = value as string[]
  if (patterns.length === 0) {
    return true
  }
  const positives = patterns.filter(pattern => !pattern.startsWith('!'))
  const negatives = patterns
    .filter(pattern => pattern.startsWith('!'))
    .map(pattern => pattern.slice(1))
  const matches = (pattern: string): boolean => {
    if (pattern === '*' || pattern === '**') {
      return true
    }
    if (pattern === branch) {
      return true
    }
    if (
      pattern === 'codeql-autofix-*' &&
      /^codeql-autofix-[0-9]+$/u.test(branch)
    ) {
      return true
    }
    if (pattern.endsWith('*')) {
      return branch.startsWith(pattern.slice(0, -1))
    }
    return false
  }
  const included = positives.length === 0 || positives.some(matches)
  const excluded = negatives.some(matches)
  return included && !excluded
}

function relevantEvents(on: unknown, defaultBranch: string): string[] {
  if (Array.isArray(on)) {
    if (on.some(event => typeof event !== 'string')) {
      return ['<unreadable>']
    }
    return (on as string[]).filter(event =>
      ['push', 'pull_request', 'pull_request_target'].includes(event),
    )
  }
  if (!isRecord(on)) {
    return []
  }
  const events: string[] = []
  if (pushMayRun(on['push'])) {
    events.push('push')
  }
  if (pullRequestMayRun(on['pull_request'], defaultBranch)) {
    events.push('pull_request')
  }
  if (pullRequestMayRun(on['pull_request_target'], defaultBranch)) {
    events.push('pull_request_target')
  }
  return events
}

function pushMayRun(value: unknown): boolean {
  if (value === undefined) {
    return false
  }
  if (value === null || !isRecord(value)) {
    return true
  }
  const branch = 'codeql-autofix-1'
  const ignored =
    value['branches-ignore'] !== undefined &&
    branchMayMatch(value['branches-ignore'], branch)
  return branchMayMatch(value['branches'], branch) && !ignored
}

function pullRequestMayRun(value: unknown, defaultBranch: string): boolean {
  if (value === undefined) {
    return false
  }
  if (value === null || !isRecord(value)) {
    return true
  }
  return branchMayMatch(value['branches'], defaultBranch)
}

function hasSecretReference(value: unknown): boolean {
  if (typeof value === 'string') {
    return /\$\{\{\s*secrets(?:\.|\[)/u.test(value)
  }
  if (Array.isArray(value)) {
    return value.some(hasSecretReference)
  }
  if (!isRecord(value)) {
    return false
  }
  return Object.values(value).some(hasSecretReference)
}

function jobsHaveSafePermissions(
  jobs: unknown,
  topLevelPermissions: unknown,
): boolean {
  if (!isRecord(jobs)) {
    return false
  }
  return Object.values(jobs).every(job => {
    if (!isRecord(job)) {
      return false
    }
    return isPermissionsReadOnly(
      job['permissions'] === undefined
        ? topLevelPermissions
        : job['permissions'],
    )
  })
}

function jobsUseHostedRunners(jobs: unknown): boolean {
  if (!isRecord(jobs)) {
    return false
  }
  return Object.values(jobs).every(job => {
    if (!isRecord(job)) {
      return false
    }
    const runsOn = job['runs-on']
    const labels = typeof runsOn === 'string' ? [runsOn] : runsOn
    if (
      !Array.isArray(labels) ||
      labels.some(label => typeof label !== 'string')
    ) {
      return false
    }
    return (
      labels.some(label =>
        // Match ubuntu-, then a two-digit version pair or latest, then end.
        /^ubuntu-(?:[0-9]{2}\.[0-9]{2}|latest)$/u.test(label),
      ) &&
      !labels.some(
        label => label === 'self-hosted' || /self-hosted/iu.test(label),
      )
    )
  })
}

function jobsPersistCheckoutCredentials(jobs: unknown): boolean {
  if (!isRecord(jobs)) {
    return true
  }
  return Object.values(jobs).some(job => {
    if (!isRecord(job) || !Array.isArray(job['steps'])) {
      return true
    }
    return job['steps'].some(step => {
      if (!isRecord(step) || typeof step['uses'] !== 'string') {
        return false
      }
      const uses = step['uses']
      const checkout =
        /^actions\/checkout(?:@|$)/u.test(uses) ||
        uses === './.github/actions/vowen/checkout'
      if (!checkout) {
        return false
      }
      const inputs = isRecord(step['with']) ? step['with'] : {}
      return inputs['persist-credentials'] !== false
    })
  })
}

async function listWorkflowFiles(directory: string): Promise<string[]> {
  const stat = await lstat(directory)
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error('Workflow audit path is not a regular directory.')
  }
  const files: string[] = []
  const names = (await readdir(directory)).toSorted()
  for (let index = 0; index < names.length; index += 1) {
    const name = names[index]!
    const absolute = path.join(directory, name)
    const entry = await lstat(absolute)
    if (entry.isSymbolicLink()) {
      throw new Error(`Workflow directory contains a symlink: ${name}`)
    }
    if (entry.isDirectory()) {
      files.push(...(await listWorkflowFiles(absolute)))
    } else if (entry.isFile() && /\.ya?ml$/u.test(name)) {
      files.push(absolute)
    }
  }
  return files
}

export async function auditTriggeredWorkflows(config: {
  readonly repositoryRoot: string
  readonly defaultBranch: string
}): Promise<WorkflowAudit> {
  const opts = { __proto__: null, ...config } as typeof config
  const workflowRoot = sharedGithubWorkflowsPath(opts.repositoryRoot)
  const files = await listWorkflowFiles(workflowRoot)
  const workflows: AuditEntry[] = []
  const problems: string[] = []
  for (const file of files) {
    const relativePath = path
      .relative(opts.repositoryRoot, file)
      .split(path.sep)
      .join('/')
    const bytes = await readFile(file)
    const source = bytes.toString('utf8')
    const parsed: unknown = parse(source, { uniqueKeys: true })
    if (!isRecord(parsed)) {
      throw new Error(`Workflow YAML is not a mapping: ${relativePath}`)
    }
    const events = relevantEvents(parsed['on'], opts.defaultBranch)
    if (events.length === 0) {
      continue
    }
    workflows.push({
      path: relativePath,
      sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
      events,
    })
    if (events.includes('pull_request_target')) {
      problems.push(
        `${relativePath}: pull_request_target can run with privileged event context`,
      )
    }
    if (hasSecretReference(parsed)) {
      problems.push(
        `${relativePath}: triggered workflow references repository or organization secrets`,
      )
    }
    if (!isPermissionsReadOnly(parsed['permissions'])) {
      problems.push(
        `${relativePath}: triggered workflow has no explicit read-only top-level permissions`,
      )
    }
    const jobs = parsed['jobs']
    if (!jobsHaveSafePermissions(jobs, parsed['permissions'])) {
      problems.push(
        `${relativePath}: triggered job has missing or write permissions`,
      )
    }
    if (!jobsUseHostedRunners(jobs)) {
      problems.push(
        `${relativePath}: triggered job uses an unapproved or privileged runner`,
      )
    }
    if (jobsPersistCheckoutCredentials(jobs)) {
      problems.push(
        `${relativePath}: checkout persists a Git credential in the candidate workspace`,
      )
    }
  }
  const digest = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        defaultBranch: opts.defaultBranch,
        workflows,
        problems,
      }),
    )
    .digest('hex')
  return {
    schemaVersion: 1,
    status: problems.length === 0 ? 'safe' : 'blocked',
    digest,
    workflows,
    problems,
  }
}
