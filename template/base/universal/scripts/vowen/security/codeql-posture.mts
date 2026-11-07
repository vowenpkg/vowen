import { readFileSync } from 'node:fs'
import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import {
  CODEQL_WORKFLOW_PATH,
  codeqlWorkflowProblems,
} from './codeql-workflow.mts'
import { parseDefaultSetup, parseDependabotYml } from './posture-probe.mts'
import type { GhAnswer } from './posture-probe.mts'
import type { CodeScanningProbe } from '../prose/security-posture-law.mts'

function jsonValue(answer: GhAnswer): unknown {
  try {
    return JSON.parse(answer.stdout)
  } catch {
    throw new Error(
      'CodeQL settings response is malformed. Expected GitHub JSON. Verify the API response and retry.',
    )
  }
}

export function hasCompleteCodeqlAnalysis(
  value: unknown,
  config: { languages: readonly string[]; defaultBranch: string; now: number },
): boolean {
  const opts = { __proto__: null, ...config } as typeof config
  if (!Array.isArray(value)) {
    throw new Error(
      'CodeQL analysis response is malformed. Expected an analysis array. Verify the API response and retry.',
    )
  }
  const byCommit = new Map<string, Set<string>>()
  for (const item of value) {
    if (!isPlainObject(item)) {
      throw new Error(
        'CodeQL analysis entry is malformed. Expected an analysis object. Verify the API response and retry.',
      )
    }
    if (
      item['analysis_key'] !== `${CODEQL_WORKFLOW_PATH}:analyze` ||
      item['ref'] !== `refs/heads/${opts.defaultBranch}` ||
      item['error'] !== '' ||
      typeof item['commit_sha'] !== 'string' ||
      !/^[0-9a-f]{40}$/u.test(item['commit_sha']) ||
      typeof item['category'] !== 'string' ||
      typeof item['created_at'] !== 'string'
    ) {
      continue
    }
    const elapsed = opts.now - Date.parse(item['created_at'])
    if (
      !Number.isFinite(elapsed) ||
      elapsed < 0 ||
      elapsed >= 90 * 24 * 60 * 60 * 1000
    ) {
      continue
    }
    const categories = byCommit.get(item['commit_sha']) ?? new Set<string>()
    categories.add(item['category'])
    byCommit.set(item['commit_sha'], categories)
  }
  return [...byCommit.values()].some(categories =>
    opts.languages.every(language => categories.has(`/language:${language}`)),
  )
}

interface CodeqlPostureConfig {
  base: string
  defaultBranch?: string | undefined
  languages: readonly string[]
  read: (args: readonly string[]) => GhAnswer
  now?: number | undefined
}

export function readCodeqlPosture(
  config: CodeqlPostureConfig,
): CodeScanningProbe | undefined {
  const { base, read } = config
  const answer = read(['api', `${base}/code-scanning/default-setup`])
  const current = parseDefaultSetup(answer)
  if (answer.ok && !current) {
    throw new Error(
      'CodeQL default setup response is malformed. Expected a setup state. Verify the API response and retry.',
    )
  }
  if (current?.state !== 'not-configured') {
    return current
  }
  const content = read(['api', `${base}/contents/${CODEQL_WORKFLOW_PATH}`])
  const file = parseDependabotYml(content)
  if (file?.kind === 'absent') {
    return current
  }
  if (!content.ok) {
    return undefined
  }
  if (file?.kind !== 'present') {
    throw new Error(
      'CodeQL workflow response is malformed. Expected file content. Verify the API response and retry.',
    )
  }
  return readAdvancedCodeqlPosture(file.text, current, config)
}

function readAdvancedCodeqlPosture(
  source: string,
  current: CodeScanningProbe,
  config: CodeqlPostureConfig,
): CodeScanningProbe | undefined {
  const { base, languages, read } = config
  const problems = codeqlWorkflowProblems(source, languages)
  const invalid: CodeScanningProbe = {
    ...current,
    setup: 'advanced',
    problems,
  }
  if (problems.length) {
    return invalid
  }
  const planner = readCodeqlPlanner(config)
  if (planner === undefined) {
    return undefined
  }
  if (!planner) {
    problems.push(
      'the advanced CodeQL language planner is missing or differs from the keel source',
    )
    return invalid
  }
  const workflow = read(['api', `${base}/actions/workflows/scan-codeql.yml`])
  if (!workflow.ok) {
    return undefined
  }
  const metadata = jsonValue(workflow)
  if (
    !isPlainObject(metadata) ||
    metadata['path'] !== CODEQL_WORKFLOW_PATH ||
    metadata['state'] !== 'active'
  ) {
    problems.push('the advanced CodeQL workflow is not active')
    return invalid
  }
  const { defaultBranch } = config
  if (!defaultBranch) {
    throw new Error(
      'CodeQL repository metadata is malformed. Expected its default branch. Verify the repository response and retry.',
    )
  }
  const ref = encodeURIComponent(`refs/heads/${defaultBranch}`)
  const analyses = read([
    'api',
    `${base}/code-scanning/analyses?tool_name=CodeQL&ref=${ref}&per_page=100`,
  ])
  if (!analyses.ok) {
    return undefined
  }
  if (
    !hasCompleteCodeqlAnalysis(jsonValue(analyses), {
      languages,
      defaultBranch,
      now: config.now ?? Date.now(),
    })
  ) {
    problems.push(
      'the latest 100 analyses contain no complete successful advanced scan from the past 90 days',
    )
    return invalid
  }
  return {
    languages,
    querySuite: 'default',
    setup: 'advanced',
    state: 'configured',
  }
}

function readCodeqlPlanner(config: CodeqlPostureConfig): boolean | undefined {
  const helper = '.github/actions/vowen/_shared/codeql-languages.mjs'
  const response = config.read(['api', `${config.base}/contents/${helper}`])
  const file = parseDependabotYml(response)
  if (file?.kind === 'absent') {
    return false
  }
  if (!response.ok) {
    return undefined
  }
  if (file?.kind !== 'present') {
    throw new Error(
      'CodeQL planner response is malformed. Expected file content. Verify the API response and retry.',
    )
  }
  return (
    file.text ===
    readFileSync(new URL(`../../../${helper}`, import.meta.url), 'utf8')
  )
}
