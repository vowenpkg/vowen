import { spawnSync } from '@fleet/lib-stable/process/spawn/child'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'
import { withOnePasswordRead } from '../../auth/one-password/request.mts'
import { CredentialOperationError } from '../../auth/operation-error.mts'

import type { SpawnSyncOptions } from 'node:child_process'

export type NpmLoginCredentialKind = 'otp' | 'password'

export interface OnePasswordCliRuntime {
  readonly spawnSync: (
    command: string,
    args: string[],
    options: SpawnSyncOptions,
  ) => ReturnType<typeof spawnSync>
}

interface OnePasswordItemSummary {
  readonly id: string
  readonly vaultId: string
}

const NPM_ORIGINS = new Set(['https://npmjs.com', 'https://www.npmjs.com'])
const NPM_SERVICE_TAG = 'service/npm'

function records(value: unknown): Array<Record<string, unknown>> {
  const entries = Array.isArray(value)
    ? value
    : typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)['items']
      : undefined
  return Array.isArray(entries)
    ? entries.filter(
        (entry): entry is Record<string, unknown> =>
          typeof entry === 'object' && entry !== null && !Array.isArray(entry),
      )
    : []
}

function parseJsonOutput(text: string | null | undefined): unknown {
  if (typeof text !== 'string') {
    return undefined
  }
  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}

function stringTags(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((tag): tag is string => typeof tag === 'string')
    : []
}

async function runOpText(
  runtime: OnePasswordCliRuntime,
  args: string[],
): Promise<string | undefined> {
  return await withOnePasswordRead(
    getEnvValue('OP_ACCOUNT') ?? '',
    args,
    async () => {
      const result = runtime.spawnSync('op', args, {
        encoding: 'utf8',
        shell: false,
        stdio: 'pipe',
        timeout: 15_000,
      })
      if (result.status !== 0) {
        throw new CredentialOperationError('one-password-auth-pending')
      }
      return typeof result.stdout === 'string'
        ? result.stdout.replace(/\r?\n$/u, '')
        : undefined
    },
  )
}

async function runOpJson(
  runtime: OnePasswordCliRuntime,
  args: string[],
): Promise<unknown> {
  return parseJsonOutput(await runOpText(runtime, args))
}

function npmLoginSummary(
  item: Record<string, unknown>,
): OnePasswordItemSummary | undefined {
  if (String(item['category'] ?? '').toLowerCase() !== 'login') {
    return undefined
  }
  const id = item['id']
  const vault = item['vault']
  const vaultId =
    typeof vault === 'object' && vault !== null && !Array.isArray(vault)
      ? (vault as Record<string, unknown>)['id']
      : item['vaultId']
  const urls = item['urls']
  const tags = stringTags(item['tags'])
  const hasNpmServiceTag = tags.some(
    tag => tag.toLocaleLowerCase() === NPM_SERVICE_TAG,
  )
  const hasNpmUrl =
    Array.isArray(urls) &&
    urls.some(entry => {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
        return false
      }
      const href = (entry as Record<string, unknown>)['href']
      try {
        return typeof href === 'string' && NPM_ORIGINS.has(new URL(href).origin)
      } catch {
        return false
      }
    })
  return typeof id === 'string' &&
    id.length > 0 &&
    typeof vaultId === 'string' &&
    vaultId.length > 0 &&
    hasNpmServiceTag &&
    hasNpmUrl
    ? { id, vaultId }
    : undefined
}

async function runOpOtp(
  runtime: OnePasswordCliRuntime,
  item: OnePasswordItemSummary,
): Promise<string | undefined> {
  const value = await runOpText(runtime, [
    'item',
    'get',
    item.id,
    '--vault',
    item.vaultId,
    '--otp',
  ])
  return value && /^\d{6}$/u.test(value) ? value : undefined
}

export async function readNpmOnePasswordCredential(
  username: string,
  kind: NpmLoginCredentialKind,
  runtime: OnePasswordCliRuntime = { spawnSync },
): Promise<string | undefined> {
  if (
    !username ||
    username.length > 220 ||
    /[\u0000-\u001f\u007f]/u.test(username)
  ) {
    return undefined
  }
  const listed = await runOpJson(runtime, [
    'item',
    'list',
    '--categories',
    'Login',
    '--format',
    'json',
  ])
  const candidates = records(listed)
    .map(npmLoginSummary)
    .filter((item): item is OnePasswordItemSummary => item !== undefined)
  const matches: OnePasswordItemSummary[] = []
  for (let index = 0, { length } = candidates; index < length; index += 1) {
    const candidate = candidates[index]!
    const itemUsername = await runOpText(runtime, [
      'item',
      'get',
      candidate.id,
      '--vault',
      candidate.vaultId,
      '--fields',
      'label=username',
    ])
    if (itemUsername === username) {
      matches.push(candidate)
    }
  }
  if (matches.length !== 1) {
    return undefined
  }
  const match = matches[0]!
  if (kind === 'otp') {
    return await runOpOtp(runtime, match)
  }
  const value = await runOpText(runtime, [
    'item',
    'get',
    match.id,
    '--vault',
    match.vaultId,
    '--fields',
    'label=password',
    '--reveal',
  ])
  return value || undefined
}
