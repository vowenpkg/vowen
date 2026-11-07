import path from 'node:path'

import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

const PUBLISHED_ROLES = new Map<string, string>([
  ['publish-cargo.yml', 'publish'],
  ['publish-npm-addons.yml', 'napi-build'],
  ['publish-npm.yml', 'npm-publish'],
])

function objectValue(value: unknown): Record<string, unknown> {
  return isPlainObject(value) ? value : {}
}

function effectiveEnvironment(
  workflow: Record<string, unknown>,
  job: Record<string, unknown>,
): Record<string, unknown> {
  return { ...objectValue(workflow['env']), ...objectValue(job['env']) }
}

function pathValues(value: unknown): string[] {
  if (typeof value !== 'string') {
    return []
  }
  return value
    .split(/\r?\n/)
    .map(line => line.trim().replace(/^-\s*/, ''))
    .filter(Boolean)
}

function compilerOutputPath(value: string): boolean {
  const normalized = normalizePath(value)
  return (
    /\bMBX_CACHE_DIR\b/i.test(value) ||
    // Match Cargo `target` directory components, including absolute paths.
    /(?:^|[/\\])target(?:[/\\]|$)/i.test(normalized) ||
    // Match the local MBX cache's common path components.
    /(?:^|[._/-])(?:mbx|mr-boxington)(?:[-_/]|$)/i.test(normalized)
  )
}

function dependencyOnlyPath(value: string): boolean {
  const normalized = path.posix.normalize(normalizePath(value))
  if (normalized.split('/').includes('..')) {
    return false
  }
  // Allow only known dependency subtrees after normalization.
  // Roots: Cargo registry/git, Node modules/pnpm, Go modules, pip, rustup.
  return /(?:^|\/)\.cargo\/(?:git|registry)(?:\/|$)|(?:^|\/)(?:\.cache\/pip|\.pnpm-store|go\/pkg\/mod|node_modules|pnpm\/store|rustup\/downloads)(?:\/|$)/i.test(
    normalized,
  )
}

function classifyCachePaths(paths: string[], label: string): string[] {
  const findings: string[] = []
  if (paths.length === 0) {
    return [`${label} cache path is unresolved for compiler-output review`]
  }
  for (let index = 0, { length } = paths; index < length; index += 1) {
    const value = paths[index]!
    if (compilerOutputPath(value)) {
      findings.push(
        `${label} restores compiler output from cache path ${value}`,
      )
    } else if (!dependencyOnlyPath(value) || /\$|\$\{|\$\(/.test(value)) {
      findings.push(
        `${label} cache path is unresolved for compiler-output review: ${value}`,
      )
    }
  }
  return findings
}

function resolvePathReference(
  value: string,
  environment: Record<string, unknown>,
): string {
  const variable = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/.exec(value)
  if (variable?.[1]) {
    const resolved = environment[variable[1]]
    return typeof resolved === 'string' ? resolved : value
  }
  const expression = /^\$\{\{\s*env\.([A-Za-z_][A-Za-z0-9_]*)\s*\}\}$/.exec(
    value,
  )
  if (expression?.[1]) {
    const resolved = environment[expression[1]]
    return typeof resolved === 'string' ? resolved : value
  }
  return value
}

function resolvedPathValues(
  value: unknown,
  environment: Record<string, unknown>,
): string[] {
  return pathValues(value).flatMap(pathValue =>
    pathValues(resolvePathReference(pathValue, environment)),
  )
}

function shellCommandPrefix(value: string): string {
  let quote: '"' | "'" | undefined
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index]!
    if (character === '\\' && quote !== "'") {
      index += 1
      continue
    }
    if (quote) {
      if (character === quote) {
        quote = undefined
      }
      continue
    }
    if (character === "'" || character === '"') {
      quote = character
    } else if (character === ';' || character === '&' || character === '|') {
      return value.slice(0, index)
    }
  }
  return value
}

function restoreCliPaths(run: string): string[] | undefined {
  const paths: string[] = []
  let found = false
  const lines = run.split(/\r?\n/)
  // Match only a direct Node invocation; argument capture stays in that command.
  const invocation =
    /^\s*node\s+(?:"[^"\n]*scripts\/vowen\/cache\/restore\.mts"|'[^'\n]*scripts\/vowen\/cache\/restore\.mts'|[^\s"']*scripts\/vowen\/cache\/restore\.mts)(?=\s|$)(.*)$/
  // Capture one quoted or unquoted `--path` value from the matched command.
  const argument = /(?:^|\s)--path(?:=|\s+)(?:"([^"]*)"|'([^']*)'|([^\s\\]+))/g
  for (let index = 0; index < lines.length; index += 1) {
    let line = lines[index]!
    const match = invocation.exec(line)
    if (!match) {
      continue
    }
    found = true
    let command = match[1] ?? ''
    while (line.trimEnd().endsWith('\\') && index + 1 < lines.length) {
      line = lines[index + 1]!
      index += 1
      command += ` ${line.trim().replace(/\\$/, '')}`
    }
    command = shellCommandPrefix(command)
    argument.lastIndex = 0
    for (const arg of command.matchAll(argument)) {
      const value = arg[1] ?? arg[2] ?? arg[3]
      if (value) {
        paths.push(value)
      }
    }
  }
  return found ? paths : undefined
}

function cacheStepFindings(
  step: Record<string, unknown>,
  config: {
    environment: Record<string, unknown>
    stepName: string
  },
): string[] {
  const uses = typeof step['uses'] === 'string' ? step['uses'] : ''
  const inputs = objectValue(step['with'])
  const findings: string[] = []
  // This composite restores Cargo `target`; publish jobs cannot use it.
  if (/(?:^|\/)setup-rust-cache(?:@|$)/.test(uses)) {
    findings.push(
      `${config.stepName} uses setup-rust-cache, which restores compiler output`,
    )
  }
  if (/^jdx\/mr-boxington(?:-action)?@/i.test(uses)) {
    if (inputs['backend'] !== 'local') {
      findings.push(
        `${config.stepName} upstream MBX action requires with.backend: local`,
      )
    }
  }
  if (/^actions\/cache(?:\/restore)?@/i.test(uses)) {
    findings.push(
      ...classifyCachePaths(
        resolvedPathValues(inputs['path'], config.environment),
        config.stepName,
      ),
    )
  }
  if (typeof step['run'] === 'string') {
    const paths = restoreCliPaths(step['run'])
    if (paths) {
      findings.push(
        ...classifyCachePaths(
          paths.flatMap(value =>
            pathValues(
              resolvePathReference(value, {
                ...config.environment,
                ...objectValue(step['env']),
              }),
            ),
          ),
          config.stepName,
        ),
      )
    }
  }
  return findings
}

export function publishedReleaseCacheFindings(
  workflow: Record<string, unknown>,
  workflowFile: string | undefined,
): string[] {
  const jobName = PUBLISHED_ROLES.get(path.posix.basename(workflowFile ?? ''))
  const jobs = objectValue(workflow['jobs'])
  const job = jobName ? jobs[jobName] : undefined
  if (!jobName || !isPlainObject(job)) {
    return []
  }
  const environment = effectiveEnvironment(workflow, job)
  const findings: string[] = []
  if (environment['MBX_REMOTE_URL'] !== '') {
    findings.push(`${jobName}: requires effective literal MBX_REMOTE_URL: ''`)
  }
  const steps = Array.isArray(job['steps']) ? job['steps'] : []
  for (const [index, value] of steps.entries()) {
    if (!isPlainObject(value)) {
      continue
    }
    const stepEnvironment = objectValue(value['env'])
    const remote = stepEnvironment['MBX_REMOTE_URL']
    const stepName =
      typeof value['name'] === 'string' ? value['name'] : `step ${index + 1}`
    if (remote !== undefined && remote !== '') {
      findings.push(
        `${jobName}: ${stepName} overrides MBX_REMOTE_URL with a non-empty value`,
      )
    }
    findings.push(
      ...cacheStepFindings(value, {
        environment: { ...environment, ...stepEnvironment },
        stepName: `${jobName}: ${stepName}`,
      }),
    )
  }
  return findings
}
