import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

export type EnvironmentApiRunner = (
  method: 'POST' | 'PUT',
  endpoint: string,
  payload?: Readonly<Record<string, unknown>>,
) => boolean

const CANONICAL_PUBLISH_ENVIRONMENTS: ReadonlyArray<{
  readonly environment: string
  readonly pattern: RegExp
}> = [
  { environment: 'publish-npm', pattern: /^publish-npm(?:-[\w.-]+)?\.ya?ml$/u },
  {
    environment: 'publish-cargo',
    pattern: /^publish-cargo(?:-[\w.-]+)?\.ya?ml$/u,
  },
  { environment: 'go-publish', pattern: /^publish-go(?:-[\w.-]+)?\.ya?ml$/u },
]

function defaultEnvironmentRunner(
  method: 'POST' | 'PUT',
  endpoint: string,
  payload?: Readonly<Record<string, unknown>>,
): boolean {
  try {
    const args = ['api', '-X', method, endpoint]
    if (payload) {
      args.push('--input', '-')
    }
    execFileSync('gh', args, {
      encoding: 'utf8',
      input: payload ? JSON.stringify(payload) : undefined,
      stdio: [payload ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      timeout: 15_000,
    })
    return true
  } catch {
    return false
  }
}

export function detectRequiredPublishEnvironments(repoRoot: string): string[] {
  const workflowsDir = path.join(repoRoot, '.github', 'workflows')
  if (!existsSync(workflowsDir)) {
    return []
  }
  const found = new Set<string>()
  for (const entry of readdirSync(workflowsDir)) {
    for (const rule of CANONICAL_PUBLISH_ENVIRONMENTS) {
      if (rule.pattern.test(entry)) {
        found.add(rule.environment)
      }
    }
    if (!/^publish-[\w.-]+\.ya?ml$/u.test(entry)) {
      continue
    }
    const body = readFileSync(path.join(workflowsDir, entry), 'utf8')
    const inline = /^\s*environment:\s*([\w:-]+)\s*$/mu.exec(body)
    if (inline?.[1]) {
      found.add(inline[1])
    }
  }
  return [...found].toSorted()
}

export function ensurePublishEnvironments(
  repo: string,
  options: {
    defaultBranch?: string | undefined
    repoRoot?: string | undefined
    run?: EnvironmentApiRunner | undefined
  } = {},
): { actionsShaPinning: boolean; created: string[]; failed: string[] } {
  const repoRoot = options.repoRoot ?? process.cwd()
  const defaultBranch = options.defaultBranch ?? 'main'
  const run = options.run ?? defaultEnvironmentRunner
  const actionsShaPinning = run('PUT', `repos/${repo}/actions/permissions`, {
    allowed_actions: 'all',
    enabled: true,
    sha_pinning_required: true,
  })
  const required = detectRequiredPublishEnvironments(repoRoot)
  const created: string[] = []
  const failed: string[] = []
  for (const envName of required) {
    const base = `repos/${repo}/environments/${encodeURIComponent(envName)}`
    const ok = run('PUT', base, {
      deployment_branch_policy: {
        custom_branch_policies: true,
        protected_branches: false,
      },
    })
    if (ok) {
      run('POST', `${base}/deployment-branch-policies`, {
        name: defaultBranch,
        type: 'branch',
      })
      created.push(envName)
    } else {
      failed.push(envName)
    }
  }
  return { actionsShaPinning, created, failed }
}
