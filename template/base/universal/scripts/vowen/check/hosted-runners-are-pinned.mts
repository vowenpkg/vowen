#!/usr/bin/env node
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { parse } from 'yaml'
import { REPO_ROOT } from '../paths.mts'
import { RUNNER_IMAGE_POLICY } from '../github/runner-images.mts'
import type { RunnerImagePolicy } from '../github/runner-images.mts'
import { runnerWorkflowPolicyProblems } from '../github/runner-workflows.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { getScriptLogger } from '../process/script-output.mts'
import { listWorkflowDirs } from './version-derivation-jobs-have-tags.mts'

export interface RunnerPinFinding {
  file: string
  location: string
  label: string
}

function runnerRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

export function findMovingRunnerLabels(value: unknown): string[] {
  if (Array.isArray(value)) {
    if (value.includes('self-hosted')) {
      return []
    }
    return value.flatMap(findMovingRunnerLabels)
  }
  if (typeof value !== 'string') {
    return []
  }
  // GitHub expression strings use single quotes and double an embedded quote.
  const expressionString = /'((?:[^']|'')*)'/g
  // Match a complete hosted alias, including optional architecture or size suffixes.
  const movingAlias = /^(?:macos|ubuntu|windows)-latest(?:-[a-z0-9-]+)?$/i
  const candidates = value.includes('${{')
    ? [...value.matchAll(expressionString)].map(match =>
        match[1]!.replaceAll("''", "'"),
      )
    : [value]
  return candidates.filter(candidate => movingAlias.test(candidate))
}

export function analyzeRunnerPins(
  source: string,
  file: string,
  options?: { policy?: RunnerImagePolicy | undefined } | undefined,
): RunnerPinFinding[] {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const policy = opts.policy ?? RUNNER_IMAGE_POLICY
  const workflow = runnerRecord(parse(source))
  const findings: RunnerPinFinding[] = []
  function inspect(value: unknown, location: string): void {
    for (const label of findMovingRunnerLabels(value)) {
      findings.push({ file: normalizePath(file), location, label })
    }
  }
  for (const [jobId, jobValue] of Object.entries(
    runnerRecord(workflow['jobs']),
  )) {
    const job = runnerRecord(jobValue)
    const location = `jobs.${jobId}`
    const selector = job['runs-on']
    inspect(selector, `${location}.runs-on`)
    inspect(runnerRecord(selector)['labels'], `${location}.runs-on.labels`)
    const matrix = runnerRecord(runnerRecord(job['strategy'])['matrix'])
    const axes = new Set(['os', 'runner'])
    for (const match of JSON.stringify(selector ?? '').matchAll(
      /matrix\.([\w-]+)/g,
    )) {
      axes.add(match[1]!)
    }
    for (const axis of axes) {
      inspect(matrix[axis], `${location}.strategy.matrix.${axis}`)
    }
    if (Array.isArray(matrix['include'])) {
      for (const [index, entry] of matrix['include'].entries()) {
        for (const axis of axes) {
          inspect(
            runnerRecord(entry)[axis],
            `${location}.strategy.matrix.include[${index}].${axis}`,
          )
        }
      }
    }
  }
  const normalizedFile = normalizePath(file)
  const workflowFile = normalizedFile.slice(
    normalizedFile.lastIndexOf('.github/workflows/'),
  )
  for (const problem of runnerWorkflowPolicyProblems(
    source,
    workflowFile,
    policy,
  )) {
    findings.push({
      file: normalizedFile,
      location: 'managed runner policy',
      label: problem,
    })
  }
  return findings
}

export function scanRunnerPins(repoRoot: string): RunnerPinFinding[] {
  const findings: RunnerPinFinding[] = []
  for (const directory of listWorkflowDirs(repoRoot)) {
    for (const entry of readdirSync(path.join(repoRoot, directory), {
      withFileTypes: true,
    })) {
      if (!entry.isFile() || !/\.ya?ml$/.test(entry.name)) {
        continue
      }
      const file = path.join(directory, entry.name)
      findings.push(
        ...analyzeRunnerPins(
          readFileSync(path.join(repoRoot, file), 'utf8'),
          file,
        ),
      )
    }
  }
  return findings
}

export function main(): number {
  const findings = scanRunnerPins(REPO_ROOT)
  const logger = getScriptLogger()
  for (const finding of findings) {
    logger.error(
      `Moving hosted runner at ${finding.file}: ${finding.location}. Saw ${finding.label}; wanted an explicit OS version. Fix the runner label in the canonical workflow.`,
    )
  }
  return findings.length ? 1 : 0
}

const SCRIPT_META: ScriptMeta = {
  describe: 'checks hosted workflow runners use explicit OS versions',
  help: 'Usage: node scripts/vowen/check/hosted-runners-are-pinned.mts [--json]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
