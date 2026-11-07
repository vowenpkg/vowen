import { Buffer } from 'node:buffer'
import { spawnSync } from '@fleet/lib-stable/process/spawn/child'
import { safeProcessEnv } from '@fleet/lib-stable/env/rewire'
import { isPlainObject } from '@fleet/lib-stable/objects/predicates'

import { parseCiWorkflowPolicy } from './workflow-policy.mts'
import type { CiWorkflowPolicy } from './workflow-policy.mts'

interface CiWorkflowRepository {
  readonly owner: string
  readonly repo: string
}

function runGh(args: readonly string[]): string {
  const result = spawnSync('gh', [...args], {
    encoding: 'utf8',
    env: { ...safeProcessEnv(), GH_PROMPT_DISABLED: '1' },
  })
  if (result.status !== 0) {
    throw new Error(
      `GitHub read failed. Saw: ${String(result.stderr ?? '').trim() || `gh exit ${result.status ?? 1}`}. Fix: resolve GitHub access and retry.`,
    )
  }
  return String(result.stdout ?? '').trim()
}

function readJson(args: readonly string[]): unknown {
  const output = runGh(['api', ...args])
  try {
    return JSON.parse(output)
  } catch {
    throw new Error('GitHub returned invalid JSON for a CI workflow read.')
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!isPlainObject(value)) {
    throw new Error('GitHub returned an invalid CI workflow record.')
  }
  return value
}

export function readCiWorkflowPolicy(
  repository: CiWorkflowRepository,
  baseSha: string,
): CiWorkflowPolicy {
  const prefix = `repos/${repository.owner}/${repository.repo}/contents/.github/workflows`
  const files = readJson([prefix, '--method', 'GET', '-f', `ref=${baseSha}`])
  if (!Array.isArray(files)) {
    throw new Error('GitHub returned an invalid workflow directory.')
  }
  const candidates = files.filter(
    value =>
      isPlainObject(value) &&
      (value['name'] === 'ci-gates.yml' || value['name'] === 'ci.yml'),
  )
  if (candidates.length !== 1 || !isPlainObject(candidates[0])) {
    throw new Error(
      'Base commit must contain exactly one supported CI workflow: ci-gates.yml or ci.yml.',
    )
  }
  const workflow = candidates[0]['name']
  if (typeof workflow !== 'string') {
    throw new Error('GitHub returned an invalid CI workflow name.')
  }
  if (workflow === 'ci-gates.yml') {
    return { workflow, jobs: [] }
  }
  const file = asRecord(
    readJson([
      `${prefix}/${workflow}`,
      '--method',
      'GET',
      '-f',
      `ref=${baseSha}`,
    ]),
  )
  if (file['encoding'] !== 'base64' || typeof file['content'] !== 'string') {
    throw new Error('GitHub returned invalid CI workflow contents.')
  }
  return parseCiWorkflowPolicy(
    Buffer.from(file['content'].replace(/\s/gu, ''), 'base64').toString('utf8'),
    workflow,
  )
}
