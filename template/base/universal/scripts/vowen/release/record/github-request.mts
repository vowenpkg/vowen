import { mkdtempSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { safeDeleteSync } from '@fleet/lib-stable/fs/safe'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'

import { parseRemoteCiGitHubPushUrl } from '../../ci/gates/remote-target.mts'
import { parseGhApiIncludedResponse } from '../../github/admin/push/github.mts'
import { rootPath, runCapture } from '../../registry/shared.mts'

export interface GithubResponse {
  status: number
  data: unknown
}

export function parseReleaseRecordResponse(
  stdout: string,
  method: string,
  endpoint: string,
): GithubResponse {
  const response = parseGhApiIncludedResponse(stdout)
  if (!response) {
    throw new Error(
      'Release record API returned no HTTP response. Read the record before retrying.',
    )
  }
  let data: unknown
  try {
    data = JSON.parse(response.body)
  } catch {
    throw new Error(
      `Release record API returned invalid JSON (HTTP ${response.status}).`,
    )
  }
  if (
    response.status !== 404 &&
    (response.status < 200 || response.status >= 300)
  ) {
    throw new Error(
      `Release record API refused ${method} ${endpoint} (HTTP ${response.status}). No registry mutation is authorized; reconcile the record and retry.`,
    )
  }
  return { status: response.status, data }
}

export async function releaseRecordRequest(
  endpoint: string,
  options: { body?: unknown | undefined; method?: string | undefined } = {},
): Promise<GithubResponse> {
  const config = { __proto__: null, ...options }
  const { body, method = 'GET' } = config
  const directory =
    body === undefined
      ? undefined
      : mkdtempSync(path.join(os.tmpdir(), 'release-record-'))
  try {
    const args = [
      'api',
      '--hostname',
      'github.com',
      '--include',
      '--method',
      method,
      endpoint,
    ]
    if (directory) {
      const input = path.join(directory, 'request.json')
      writeFileSync(input, JSON.stringify(body), { mode: 0o600 })
      args.push('--input', input)
    }
    const ledgerToken = getEnvValue('RELEASE_LEDGER_TOKEN')
    const env = { ...process.env }
    delete env['RELEASE_LEDGER_TOKEN']
    if (ledgerToken) {
      env['GH_TOKEN'] = ledgerToken
    }
    const result = await runCapture('gh', args, rootPath, {
      env,
    })
    return parseReleaseRecordResponse(result.stdout, method, endpoint)
  } finally {
    if (directory) {
      safeDeleteSync(directory)
    }
  }
}

export async function releaseRecordList(endpoint: string): Promise<unknown[]> {
  const results: unknown[] = []
  for (let page = 1; ; page += 1) {
    const response = await releaseRecordRequest(
      `${endpoint}${endpoint.includes('?') ? '&' : '?'}per_page=100&page=${page}`,
    )
    if (!Array.isArray(response.data)) {
      throw new TypeError(
        'Release ledger history or protection listing is invalid.',
      )
    }
    results.push(...response.data)
    if (response.data.length < 100) {
      return results
    }
  }
}

export async function resolveReleaseRecordRepository(): Promise<string> {
  const result = await runCapture(
    'git',
    ['remote', 'get-url', 'origin'],
    rootPath,
  )
  const repository =
    result.code === 0
      ? parseRemoteCiGitHubPushUrl(result.stdout.trim())
      : undefined
  if (!repository) {
    throw new Error(
      'Cannot resolve a GitHub release ledger repository from origin.',
    )
  }
  return repository
}
