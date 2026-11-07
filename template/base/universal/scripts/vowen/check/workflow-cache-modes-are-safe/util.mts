import { isPlainObject } from '@fleet/lib-stable/objects/predicates'

export const ODAI_SETUP_ACTION = './.github/actions/vowen/setup-odai'

function weeklyCommandIsDeterministic(argumentsSource: string): boolean {
  // Read static shell words; preserve quoting and stop at expansion or operators.
  const token =
    /\s+(?:'([^']*)'|"([^"$`\\]*)"|([^\s'"$`\\;&|<>]+))(?=\s|[;&|<>]|$)/y
  let offset = 0
  while (offset < argumentsSource.length) {
    token.lastIndex = offset
    const match = token.exec(argumentsSource)
    if (!match) {
      return false
    }
    if (match[3]?.startsWith('#')) {
      return false
    }
    const argument = match[1] ?? match[2] ?? match[3]
    if (argument === '--check-updates' || argument === '--no-agent') {
      return true
    }
    offset = token.lastIndex
  }
  return false
}

function stepOdaiCommands(step: unknown): string[] {
  if (!isPlainObject(step)) {
    return []
  }
  const inputs = isPlainObject(step['with']) ? step['with'] : {}
  const commands: string[] = []
  for (const source of [
    step['run'],
    inputs['main-script'],
    inputs['setup-script'],
  ]) {
    if (typeof source !== 'string') {
      continue
    }
    const lines = source.split(/\r?\n/)
    for (let index = 0, { length } = lines; index < length; index += 1) {
      const line = lines[index]!
      // Match a direct Node entrypoint, with optional exec, path, and quotes.
      const match =
        /^\s*(?:exec\s+)?node\s+["']?(?:\S*\/)?((?:npm-publish|weekly-update)\.mts|npm\/publish\/run-cli\.mts)["']?(?=\s|$)/.exec(
          line,
        )
      if (!match?.[1]) {
        continue
      }
      // The domain-layout runner and the retired flat engine share one
      // identity: the ODAI release-advice consumer.
      const command =
        match[1] === 'npm/publish/run-cli.mts'
          ? 'npm-publish'
          : match[1].replace(/\.mts$/, '')
      if (
        command === 'weekly-update' &&
        weeklyCommandIsDeterministic(line.slice(match[0].length))
      ) {
        continue
      }
      commands.push(command)
    }
  }
  return commands
}

export function jobUsesReleaseAdvice(job: Record<string, unknown>): boolean {
  const steps = Array.isArray(job['steps']) ? job['steps'] : []
  return steps.some(step => stepOdaiCommands(step).includes('npm-publish'))
}

export function releaseReadinessCondition(value: unknown): boolean {
  return value === '${{ inputs.resume-publish != true }}'
}

function odaiSetupReadinessScope(
  step: Record<string, unknown>,
): 'all' | 'release' | undefined {
  if (step['uses'] !== ODAI_SETUP_ACTION) {
    return undefined
  }
  if (
    step['continue-on-error'] !== undefined &&
    step['continue-on-error'] !== false
  ) {
    return undefined
  }
  if (!('if' in step)) {
    return 'all'
  }
  return releaseReadinessCondition(step['if']) ? 'release' : undefined
}

export function odaiSetupOrderFindings(job: Record<string, unknown>): string[] {
  const steps = Array.isArray(job['steps']) ? job['steps'] : []
  const findings: string[] = []
  let releaseReady = false
  let weeklyReady = false
  for (const step of steps) {
    if (!isPlainObject(step)) {
      continue
    }
    const scope = odaiSetupReadinessScope(step)
    if (scope === 'all') {
      weeklyReady = true
    }
    if (scope) {
      releaseReady = true
    }
    for (const command of stepOdaiCommands(step)) {
      const ready = command === 'npm-publish' ? releaseReady : weeklyReady
      if (!ready) {
        findings.push(`${command} must follow required ODAI setup`)
      }
    }
  }
  return findings
}

export function odaiSetupSteps(
  job: Record<string, unknown>,
): Array<Record<string, unknown>> {
  const steps = Array.isArray(job['steps']) ? job['steps'] : []
  return steps.filter(
    step => isPlainObject(step) && step['uses'] === ODAI_SETUP_ACTION,
  )
}
