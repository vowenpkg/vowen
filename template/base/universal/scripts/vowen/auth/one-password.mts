import { spawnSync } from '@fleet/lib-stable/process/spawn/child'
import {
  discoverItemsForCredential,
  onePasswordAccountArgs,
  opItemFieldNames,
} from './one-password/discover.mts'
import { CredentialOperationError } from './operation-error.mts'
import { withOnePasswordRead } from './one-password/request.mts'
import { credentialOnePasswordSourcePath } from '../paths/auth.mts'
import {
  readCredentialMetadata,
  writeCredentialMetadata,
} from './profile/storage.mts'

export interface CredentialOnePasswordSource {
  readonly account: string
  readonly bindingId: string
  readonly field: string
  readonly item: string
  readonly vault: string
}

export interface OnePasswordFieldLookup {
  readonly fieldLabels: readonly string[]
  readonly tags: readonly string[]
  readonly titlePatterns?: readonly string[] | undefined
  readonly vault?: string | undefined
}

export function validateCredentialOnePasswordSource(
  value: unknown,
): CredentialOnePasswordSource {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(
      'Credential source is invalid. Where: 1Password source metadata. Saw an invalid source. Fix: configure an explicit source with setup-all.',
    )
  }
  const source = value as Record<string, unknown>
  if (
    typeof source['bindingId'] !== 'string' ||
    !/^[a-f0-9]{64}$/u.test(source['bindingId']) ||
    !['account', 'vault', 'item'].every(
      key =>
        typeof source[key] === 'string' && /^[a-z0-9]{26}$/iu.test(source[key]),
    ) ||
    typeof source['field'] !== 'string' ||
    !/^[a-z0-9_-]{1,128}$/iu.test(source['field'])
  ) {
    throw new Error(
      'Credential source is invalid. Where: 1Password source metadata. Saw missing stable identifiers. Fix: provide explicit account, vault, item, and field identifiers.',
    )
  }
  return {
    account: source['account'] as string,
    bindingId: source['bindingId'],
    field: source['field'],
    item: source['item'] as string,
    vault: source['vault'] as string,
  }
}

export async function readCredentialOnePasswordSource(
  bindingId: string,
): Promise<CredentialOnePasswordSource | undefined> {
  const value = await readCredentialMetadata(
    credentialOnePasswordSourcePath(bindingId),
  )
  if (value === undefined) {
    return undefined
  }
  const source = validateCredentialOnePasswordSource(value)
  return source.bindingId === bindingId ? source : undefined
}

export async function writeCredentialOnePasswordSource(
  source: CredentialOnePasswordSource,
): Promise<void> {
  const selected = validateCredentialOnePasswordSource(source)
  await writeCredentialMetadata(
    credentialOnePasswordSourcePath(selected.bindingId),
    selected,
  )
}

export function isKeelTokenValue(value: unknown): value is string {
  return typeof value === 'string' && /^[\x21-\x7e]{1,4096}$/u.test(value)
}

export async function readCredentialOnePasswordValue(
  source: CredentialOnePasswordSource,
  options?: { run?: typeof spawnSync | undefined } | undefined,
): Promise<string | undefined> {
  const opts = { __proto__: null, ...options }
  try {
    const selected = validateCredentialOnePasswordSource(source)
    const args = [
      'read',
      `op://${selected.vault}/${selected.item}/${selected.field}`,
      '--account',
      selected.account,
      '--no-newline',
    ]
    return await withOnePasswordRead(selected.account, args, () => {
      const result = (opts.run ?? spawnSync)('op', args, {
        encoding: 'utf8',
        shell: false,
        stdio: 'pipe',
        timeout: 15_000,
        maxBuffer: 8192,
      })
      if (
        result.error &&
        'code' in result.error &&
        result.error.code === 'ETIMEDOUT'
      ) {
        throw new CredentialOperationError('source-timeout')
      }
      if (result.status !== 0) {
        throw new CredentialOperationError('source-command-failed')
      }
      if (!isKeelTokenValue(result.stdout)) {
        throw new CredentialOperationError('source-value-invalid')
      }
      return result.stdout
    })
  } catch (error) {
    if (error instanceof CredentialOperationError) {
      throw error
    }
    throw new CredentialOperationError('source-command-failed')
  }
}

// Returns a secret only when one item and one known field match.
export async function readOnePasswordField(
  lookup: OnePasswordFieldLookup,
): Promise<string | undefined> {
  const candidates = await discoverItemsForCredential(lookup.tags, {
    ...(lookup.titlePatterns === undefined
      ? {}
      : { titlePatterns: lookup.titlePatterns }),
    ...(lookup.vault === undefined ? {} : { vault: lookup.vault }),
  })
  if (candidates.length !== 1) {
    return undefined
  }
  const item = candidates[0]!
  const fields = await opItemFieldNames(item.id)
  const field = lookup.fieldLabels.find(label => fields.includes(label))
  if (field === undefined) {
    return undefined
  }
  try {
    const args = [
      'read',
      `op://${item.vault}/${item.id}/${field}`,
      ...(await onePasswordAccountArgs()),
      '--no-newline',
    ]
    const accountIndex = args.indexOf('--account')
    const account = accountIndex < 0 ? '' : (args[accountIndex + 1] ?? '')
    return await withOnePasswordRead(account, args, () => {
      const result = spawnSync('op', args, {
        encoding: 'utf8',
        shell: false,
        stdio: 'pipe',
        timeout: 60_000,
        maxBuffer: 8192,
      })
      if (
        result.error !== undefined &&
        typeof result.error === 'object' &&
        'code' in result.error &&
        result.error.code === 'ETIMEDOUT'
      ) {
        throw new CredentialOperationError('one-password-auth-pending')
      }
      if (result.status !== 0) {
        throw new CredentialOperationError('one-password-auth-pending')
      }
      if (!isKeelTokenValue(result.stdout)) {
        return undefined
      }
      return result.stdout
    })
  } catch (e) {
    if (e instanceof CredentialOperationError) {
      throw e
    }
    throw new CredentialOperationError('one-password-auth-pending')
  }
}
