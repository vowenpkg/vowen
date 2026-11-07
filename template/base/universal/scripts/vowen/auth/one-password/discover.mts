/**
 * @file The ONE 1Password discovery surface for the keel's credential
 *   scripts. The vault's items are findable by their TAGS — the keel's
 *   convention: every keel-consumed item is tagged `keel` plus its
 *   provider/class (`npm`, `github-app`, `apple`, ...) and the consumer class
 *   (`ai-agent`, `publish`, ...). Discovery by tag means a new credential is
 *   findable the day it's named right, and the scripts never hardcode item
 *   titles or ids.
 *   The secret values NEVER pass through here — the discovery returns item
 *   ids and field labels only; the callers `op read`/`op item get` the field
 *   into a variable (captured, never printed).
 */

import { spawnSync } from '@fleet/lib-stable/process/spawn/child'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'
import { CredentialOperationError } from '../operation-error.mts'
import { withOnePasswordRead } from './request.mts'

// The keel's 1Password account is DISCOVERED, never hardcoded: the account
// whose URL carries the org name (socket…) — `ONE_PASSWORD_ACCOUNT` overrides.
let keelAccount: string | undefined
let keelAccountResolved = false

export async function onePasswordAccountArgs(): Promise<string[]> {
  const override = getEnvValue('ONE_PASSWORD_ACCOUNT')
  if (override) {
    return ['--account', override]
  }
  if (!keelAccountResolved) {
    keelAccount = await withOnePasswordRead(
      '',
      ['account', 'list', '--format', 'json'],
      discoverKeelAccount,
      { resultKind: 'account' },
    )
    keelAccountResolved = true
  }
  return keelAccount === undefined ? [] : ['--account', keelAccount]
}

function discoverKeelAccount(): string | undefined {
  const res = spawnSync('op', ['account', 'list', '--format', 'json'], {
    encoding: 'utf8',
    timeout: OP_TIMEOUT_MS,
  })
  const timeout = opFailure(res.error)
  if (timeout !== undefined) {
    throw timeout
  }
  if (res.status !== 0) {
    throw new CredentialOperationError('one-password-auth-pending')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(String(res.stdout ?? '[]')) as unknown
  } catch {
    throw new CredentialOperationError('one-password-auth-pending')
  }
  if (!Array.isArray(parsed)) {
    throw new CredentialOperationError('one-password-auth-pending')
  }
  const accounts = parsed as ReadonlyArray<{ url?: unknown | undefined }>
  const match = accounts.find(
    account => typeof account.url === 'string' && /vowen/i.test(account.url),
  )
  return typeof match?.url === 'string' ? match.url : undefined
}

export interface OpItemRef {
  readonly id: string
  readonly title: string
  readonly vault: string
  readonly category: string
  readonly tags: readonly string[]
}

async function opListArgs(
  tags: readonly string[],
  vault?: string | undefined,
): Promise<string[]> {
  const args = ['item', 'list']
  if (tags.length > 0) {
    args.push(`--tags=${tags.join(',')}`)
  }
  if (vault) {
    args.push(`--vault=${vault}`)
  }
  return [...args, '--format', 'json', ...(await onePasswordAccountArgs())]
}

// An `op` hang is a human-gate: bounded at one minute, then auth-pending.
const OP_TIMEOUT_MS = 60_000

function opFailure(error: unknown): CredentialOperationError | undefined {
  return error !== undefined &&
    error !== null &&
    typeof error === 'object' &&
    'code' in error &&
    (error as { code?: unknown | undefined }).code === 'ETIMEDOUT'
    ? new CredentialOperationError('one-password-auth-pending')
    : undefined
}

// Empty on any failure; a hang throws `one-password-auth-pending`.
async function discoverItems(args: readonly string[]): Promise<OpItemRef[]> {
  if (args.length === 0) {
    return []
  }
  try {
    const res = await withOnePasswordRead(
      selectedAccount(args),
      args,
      () => {
        const result = spawnSync('op', [...args], { timeout: OP_TIMEOUT_MS })
        const timeout = opFailure(result.error)
        if (timeout !== undefined) {
          throw timeout
        }
        if (result.status !== 0) {
          throw new CredentialOperationError('one-password-auth-pending')
        }
        let parsed: unknown
        try {
          parsed = JSON.parse(String(result.stdout ?? '[]')) as unknown
        } catch {
          throw new CredentialOperationError('one-password-auth-pending')
        }
        if (!Array.isArray(parsed)) {
          throw new CredentialOperationError('one-password-auth-pending')
        }
        return parsed
          .filter(
            (item): item is OpItemRef =>
              typeof item === 'object' &&
              item !== null &&
              typeof item['id'] === 'string' &&
              typeof item['title'] === 'string',
          )
          .map(item => ({
            __proto__: null,
            category:
              typeof item['category'] === 'string' ? item['category'] : '',
            id: item['id'],
            tags: Array.isArray(item['tags'])
              ? item['tags'].filter(e => typeof e === 'string')
              : [],
            title: typeof item['title'] === 'string' ? item['title'] : '',
            vault: vaultName(item['vault']),
          }))

        function vaultName(vault: unknown): string {
          if (typeof vault === 'object' && vault !== null && 'name' in vault) {
            const name = (vault as { name?: unknown | undefined }).name
            return typeof name === 'string' ? name : ''
          }
          return ''
        }
      },
      { resultKind: 'items' },
    )
    return res
  } catch (e) {
    if (e instanceof CredentialOperationError) {
      throw e
    }
    throw new CredentialOperationError('one-password-auth-pending')
  }
}

export async function discoverItemsByTags(
  tags: readonly string[],
): Promise<OpItemRef[]> {
  return tags.length === 0 ? [] : await discoverItems(await opListArgs(tags))
}

export async function discoverItemsInVault(
  vault: string,
): Promise<OpItemRef[]> {
  return vault.trim() === ''
    ? []
    : await discoverItems(await opListArgs([], vault))
}

export async function discoverItemsForCredential(
  tags: readonly string[],
  options: {
    readonly titlePatterns?: readonly string[] | undefined
    readonly vault?: string | undefined
  } = {},
): Promise<OpItemRef[]> {
  const selected = (items: readonly OpItemRef[]) => {
    const patterns = options.titlePatterns
    return items.filter(item =>
      patterns === undefined || patterns.length === 0
        ? true
        : patterns.some(
            pattern => normalizeTitle(item.title) === normalizeTitle(pattern),
          ),
    )
  }
  const tagged = selected(await discoverItemsByTags(tags))
  if (options.vault !== undefined) {
    const vault = normalizeTitle(options.vault)
    const selectedTagged = tagged.filter(
      item => normalizeTitle(item.vault) === vault,
    )
    if (selectedTagged.length > 0) {
      return selectedTagged
    }
    return selected(await discoverItemsInVault(options.vault)).filter(
      item => normalizeTitle(item.vault) === vault,
    )
  }
  if (tagged.length > 0) {
    return tagged
  }
  return []

  function normalizeTitle(value: string): string {
    return value.toLowerCase().replace(/[\s_]+/gu, '-')
  }
}

// Undefined when none or ambiguous. A hang throws auth-pending.
export async function discoverItemByTags(
  tags: readonly string[],
): Promise<OpItemRef | undefined> {
  const found = await discoverItemsByTags(tags)
  return found.length === 1 ? found[0] : undefined
}

// Field labels for one item; a hang throws auth-pending.
export async function opItemFieldNames(
  itemRef: string,
): Promise<readonly string[]> {
  try {
    const args = [
      'item',
      'get',
      itemRef,
      '--format',
      'json',
      ...(await onePasswordAccountArgs()),
    ]
    const res = await withOnePasswordRead(
      selectedAccount(args),
      args,
      () => {
        const result = spawnSync('op', args, { timeout: OP_TIMEOUT_MS })
        const timeout = opFailure(result.error)
        if (timeout !== undefined) {
          throw timeout
        }
        if (result.status !== 0) {
          throw new CredentialOperationError('one-password-auth-pending')
        }
        try {
          const item = JSON.parse(String(result.stdout ?? '{}')) as {
            fields?:
              | ReadonlyArray<{
                  label?: unknown | undefined
                  id?: unknown | undefined
                }>
              | undefined
          }
          return (item.fields ?? [])
            .map(field => (typeof field.label === 'string' ? field.label : ''))
            .filter(label => label !== '')
        } catch {
          throw new CredentialOperationError('one-password-auth-pending')
        }
      },
      { resultKind: 'fields' },
    )
    return res
  } catch (e) {
    if (e instanceof CredentialOperationError) {
      throw e
    }
    throw new CredentialOperationError('one-password-auth-pending')
  }
}

function selectedAccount(args: readonly string[]): string {
  const accountIndex = args.indexOf('--account')
  return accountIndex < 0 ? '' : (args[accountIndex + 1] ?? '')
}
