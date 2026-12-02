import { isPlainObject } from '../../objects/plain-object.mts'

export const AIAH_SETUP_ACTION = './.github/actions/vowen/setup-aiah'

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

function stepAiahCommands(step: unknown): string[] {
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
      // identity: the AIAH release-advice consumer.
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
  return steps.some(step => stepAiahCommands(step).includes('npm-publish'))
}

export function releaseReadinessCondition(value: unknown): boolean {
  return value === '${{ inputs.resume-publish != true }}'
}

function aiahSetupReadinessScope(
  step: Record<string, unknown>,
): 'all' | 'release' | undefined {
  if (step['uses'] !== AIAH_SETUP_ACTION) {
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

export function aiahSetupOrderFindings(job: Record<string, unknown>): string[] {
  const steps = Array.isArray(job['steps']) ? job['steps'] : []
  const findings: string[] = []
  let releaseReady = false
  let weeklyReady = false
  for (const step of steps) {
    if (!isPlainObject(step)) {
      continue
    }
    const scope = aiahSetupReadinessScope(step)
    if (scope === 'all') {
      weeklyReady = true
    }
    if (scope) {
      releaseReady = true
    }
    for (const command of stepAiahCommands(step)) {
      const ready = command === 'npm-publish' ? releaseReady : weeklyReady
      if (!ready) {
        findings.push(`${command} must follow required AIAH setup`)
      }
    }
  }
  return findings
}

export function aiahSetupSteps(
  job: Record<string, unknown>,
): Array<Record<string, unknown>> {
  const steps = Array.isArray(job['steps']) ? job['steps'] : []
  return steps.filter(
    step => isPlainObject(step) && step['uses'] === AIAH_SETUP_ACTION,
  )
}
