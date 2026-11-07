/**
 * @file Select an exact account and website match before requesting an OTP.
 */
import { spawnSync } from '@fleet/lib-stable/process/spawn/child'
import { onePasswordAccountArgs } from '../one-password/discover.mts'
import { probeOnePasswordReadiness } from '../one-password/readiness.mts'
import { withOnePasswordRead } from '../one-password/request.mts'
import { CredentialOperationError } from '../operation-error.mts'
import type { CredentialOtpBinding } from './bindings.mts'

async function otpDiscoveryJson(
  args: string[],
  deadline: number,
): Promise<unknown> {
  const timeout = Math.min(5000, deadline - Date.now())
  if (timeout <= 0) {
    throw new CredentialOperationError('one-password-auth-pending')
  }
  const accountIndex = args.indexOf('--account')
  const account = accountIndex < 0 ? '' : (args[accountIndex + 1] ?? '')
  try {
    return await withOnePasswordRead(
      account,
      args,
      () => {
        try {
          const result = spawnSync('op', args, {
            encoding: 'utf8',
            stdio: 'pipe',
            stdioString: true,
            timeout,
          })
          if (
            result.error !== undefined &&
            errorCode(result.error) === 'ETIMEDOUT'
          ) {
            throw new CredentialOperationError('one-password-auth-pending')
          }
          if (result.status !== 0) {
            throw new CredentialOperationError('one-password-auth-pending')
          }
          try {
            return JSON.parse(String(result.stdout)) as unknown
          } catch {
            throw new CredentialOperationError('one-password-auth-pending')
          }
        } catch (error) {
          if (error instanceof CredentialOperationError) {
            throw error
          }
          if (errorCode(error) === 'ETIMEDOUT') {
            throw new CredentialOperationError('one-password-auth-pending')
          }
          throw new CredentialOperationError('one-password-auth-pending')
        }
      },
      { resultKind: 'json' },
    )
  } catch (error) {
    if (error instanceof CredentialOperationError) {
      throw error
    }
    throw new CredentialOperationError('one-password-auth-pending')
  }
}

function otpDiscoveryObject(
  value: unknown,
): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

export async function discoverCredentialOtpBinding(
  identity: Pick<CredentialOtpBinding, 'provider' | 'realm' | 'subject'>,
): Promise<CredentialOtpBinding | undefined> {
  const accountArgs = await onePasswordAccountArgs()
  if (accountArgs.length !== 2) {
    return undefined
  }
  const accountId = accountArgs[1]!
  const deadline = Date.now() + 10_000
  if (!(await otpDiscoveryKeelAccount(accountId, deadline))) {
    return undefined
  }
  if ((await probeOnePasswordReadiness(accountId)) !== 'ready') {
    return undefined
  }
  const listed = await otpDiscoveryJson(
    [
      'item',
      'list',
      '--categories',
      'Login',
      '--format',
      'json',
      ...accountArgs,
    ],
    deadline,
  )
  if (!Array.isArray(listed)) {
    return undefined
  }
  const candidates = listed
    .map(otpDiscoveryObject)
    .filter(
      item =>
        item &&
        item['additional_information'] === identity.subject &&
        otpDiscoveryRealmMatches(item, identity.realm) &&
        typeof item['id'] === 'string',
    )
  if (candidates.length > 5) {
    return undefined
  }
  const matches: CredentialOtpBinding[] = []
  for (let index = 0, count = candidates.length; index < count; index += 1) {
    const candidate = candidates[index]
    const item = otpDiscoveryObject(
      await otpDiscoveryJson(
        [
          'item',
          'get',
          String(candidate!['id']),
          '--format',
          'json',
          ...accountArgs,
        ],
        deadline,
      ),
    )
    const match = item && otpDiscoveryBinding(item, identity, accountId)
    if (match) {
      matches.push(match)
    }
    if (matches.length > 1) {
      return undefined
    }
  }
  return matches.length === 1 ? matches[0] : undefined
}

export async function verifyCredentialOtpBinding(
  binding: CredentialOtpBinding,
): Promise<boolean> {
  const deadline = Date.now() + 10_000
  if (
    !(await otpDiscoveryKeelAccount(binding.accountId, deadline)) ||
    (await probeOnePasswordReadiness(binding.accountId)) !== 'ready'
  ) {
    return false
  }
  const item = otpDiscoveryObject(
    await otpDiscoveryJson(
      [
        'item',
        'get',
        binding.itemId,
        '--vault',
        binding.vaultId,
        '--account',
        binding.accountId,
        '--format',
        'json',
      ],
      deadline,
    ),
  )
  const verified = item && otpDiscoveryBinding(item, binding, binding.accountId)
  return Boolean(
    verified &&
    verified.itemId === binding.itemId &&
    verified.vaultId === binding.vaultId &&
    verified.fieldId === binding.fieldId,
  )
}

async function otpDiscoveryKeelAccount(
  accountId: string,
  deadline: number,
): Promise<boolean> {
  const listed = await otpDiscoveryJson(
    ['account', 'list', '--format', 'json'],
    deadline,
  )
  return (
    Array.isArray(listed) &&
    listed
      .map(otpDiscoveryObject)
      .some(
        account =>
          account?.['url'] === 'socket.1password.com' &&
          (account['url'] === accountId ||
            account['account_uuid'] === accountId),
      )
  )
}

function errorCode(error: unknown): unknown {
  return error !== null && typeof error === 'object' && 'code' in error
    ? error.code
    : undefined
}

function otpDiscoveryBinding(
  item: Record<string, unknown>,
  identity: Pick<CredentialOtpBinding, 'provider' | 'realm' | 'subject'>,
  accountId: string,
): CredentialOtpBinding | undefined {
  const realmMatches = otpDiscoveryRealmMatches(item, identity.realm)
  const fields = Array.isArray(item['fields'])
    ? item['fields'].map(otpDiscoveryObject)
    : []
  const usernames = fields.filter(field => field?.['purpose'] === 'USERNAME')
  const otpFields = fields.filter(field => field?.['type'] === 'OTP')
  const vaultId = otpDiscoveryObject(item['vault'])?.['id']
  if (
    !realmMatches ||
    usernames.length !== 1 ||
    usernames[0]?.['value'] !== identity.subject ||
    otpFields.length !== 1 ||
    typeof otpFields[0]?.['id'] !== 'string' ||
    typeof vaultId !== 'string' ||
    typeof item['id'] !== 'string'
  ) {
    return undefined
  }
  return {
    ...identity,
    accountId,
    vaultId,
    itemId: item['id'],
    fieldId: otpFields[0]['id'],
  }
}

function otpDiscoveryRealmMatches(
  item: Record<string, unknown>,
  realm: string,
): boolean {
  const urls = Array.isArray(item['urls']) ? item['urls'] : []
  return urls.some(value => {
    const url = otpDiscoveryObject(value)?.['href']
    try {
      return typeof url === 'string' && new URL(url).origin === realm
    } catch {
      return false
    }
  })
}
