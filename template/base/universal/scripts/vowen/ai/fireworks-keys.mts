/**
 * Fireworks browser-session exchange for a machine-scoped API key.
 */
import { Buffer } from 'node:buffer'
import os from 'node:os'
import {
  decodeFireworksFields,
  fireworksField,
  fireworksRpc,
  fireworksSignal,
  fireworksString,
} from './fireworks-rpc.mts'
import type { FireworksTransport } from './fireworks-rpc.mts'

export interface FireworksCredential {
  readonly apiKey: string
  readonly accountId: string
  readonly keyId: string
  readonly userName: string
}
export interface FireworksMintConfig extends FireworksTransport {
  readonly idToken: string
  readonly chooseAccount: (accounts: readonly string[]) => Promise<string>
}

async function selectAccount(
  config: FireworksMintConfig,
  accounts: readonly string[],
): Promise<string> {
  const signal = config.signal
  if (!signal) {
    return await config.chooseAccount(accounts)
  }
  const { promise, resolve, reject } = Promise.withResolvers<string>()
  const cancel = () => reject(new Error('Fireworks login cancelled.'))
  signal.addEventListener('abort', cancel, { once: true })
  if (signal.aborted) {
    cancel()
  } else {
    void Promise.resolve()
      .then(() => config.chooseAccount(accounts))
      .then(resolve, reject)
  }
  try {
    return await promise
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

function tokenEmail(token: string): string {
  if (!token || token.length > 32_768 || /[\s\x00-\x1f\x7f]/u.test(token)) {
    throw new Error('Invalid Fireworks identity token.')
  }
  let email: unknown
  try {
    const claims = JSON.parse(
      Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'),
    ) as Record<string, unknown>
    email = claims?.['email']
  } catch {
    return ''
  }
  if (email === undefined) {
    return ''
  }
  if (
    typeof email !== 'string' ||
    email.length > 320 ||
    /["\\\x00-\x1f\x7f]/u.test(email)
  ) {
    throw new Error(
      'Fireworks identity has an invalid email claim. Use an API key.',
    )
  }
  return email
}

function resourceNames(message: Buffer, pattern: RegExp): string[] {
  const fields = decodeFireworksFields(message)
  if (fireworksString(fields, 2)) {
    throw new Error(
      'Fireworks returned a paginated identity list. Use an API key for the intended account.',
    )
  }
  const names = (fields.get(1) ?? []).map(value => {
    if (!Buffer.isBuffer(value)) {
      throw new Error('Invalid Fireworks resource.')
    }
    const name = fireworksString(decodeFireworksFields(value), 1)
    if (!pattern.test(name)) {
      throw new Error('Invalid Fireworks resource name.')
    }
    return name
  })
  return [...new Set(names)]
}

export async function revokeFireworksKey(
  config: FireworksTransport &
    Pick<FireworksCredential, 'apiKey' | 'keyId' | 'userName'>,
): Promise<void> {
  if (
    !/^accounts\/[A-Za-z0-9._-]+\/users\/[A-Za-z0-9._@+-]+$/u.test(
      config.userName,
    ) ||
    !/^[A-Za-z0-9._-]{1,512}$/u.test(config.keyId) ||
    !/^fw_[A-Za-z0-9_-]{1,4096}$/u.test(config.apiKey)
  ) {
    throw new Error('Invalid Fireworks key ownership metadata.')
  }
  try {
    await fireworksRpc({
      ...config,
      method: 'DeleteApiKey',
      request: Buffer.concat([
        fireworksField(1, config.userName),
        fireworksField(2, config.keyId),
      ]),
    })
  } catch {
    throw new Error(
      'Could not revoke the newly created Fireworks key. Revoke the keel key in the Fireworks console.',
    )
  }
}

async function verifyMintedKey(
  credential: FireworksCredential,
  config: FireworksTransport,
): Promise<void> {
  const signal = fireworksSignal({ signal: config.signal })
  signal.throwIfAborted()
  const response = await (config.fetchImpl ?? fetch)(
    'https://api.fireworks.ai/verifyApiKey',
    {
      headers: { Authorization: `Bearer ${credential.apiKey}` },
      redirect: 'error',
      signal,
    },
  )
  await response.body?.cancel()
  if (
    !response.ok ||
    response.headers.get('x-fireworks-account-id') !== credential.accountId
  ) {
    throw new Error('Fireworks key verification failed.')
  }
}

async function createKey(
  config: FireworksMintConfig,
  accountName: string,
  userName: string,
): Promise<FireworksCredential> {
  const displayName = `keel-${
    os
      .hostname()
      .split('.')[0]!
      .toLowerCase()
      .replace(/[^a-z0-9-]/gu, '-')
      .slice(0, 80) || 'cli'
  }`
  const created = await fireworksRpc({
    ...config,
    method: 'CreateApiKey',
    request: Buffer.concat([
      fireworksField(1, userName),
      fireworksField(2, fireworksField(2, displayName)),
    ]),
  })
  const fields = decodeFireworksFields(created)
  const apiKey = fireworksString(fields, 3)
  const keyId = fireworksString(fields, 1)
  if (
    !/^fw_[A-Za-z0-9_-]{1,4096}$/u.test(apiKey) ||
    !/^[A-Za-z0-9._-]{1,512}$/u.test(keyId)
  ) {
    throw new Error(
      'Fireworks returned incomplete key details. Inspect keel keys in the Fireworks console before retrying.',
    )
  }
  const credential = {
    apiKey,
    accountId: accountName.slice('accounts/'.length),
    keyId,
    userName,
  }
  try {
    await verifyMintedKey(credential, config)
  } catch {
    // Cleanup receives a fresh deadline even if the login was cancelled.
    await revokeFireworksKey({ ...credential, fetchImpl: config.fetchImpl })
    throw new Error(
      'Fireworks key verification failed; the newly created key was revoked. Retry login.',
    )
  }
  return credential
}

export async function mintFireworksKey(
  config: FireworksMintConfig,
): Promise<FireworksCredential> {
  const email = tokenEmail(config.idToken)
  const accounts = resourceNames(
    await fireworksRpc({
      ...config,
      method: 'ListAccounts',
      request: Buffer.alloc(0),
    }),
    /^accounts\/[A-Za-z0-9._-]+$/u,
  )
  if (!accounts.length) {
    throw new Error(
      'No Fireworks account is available. For enterprise SSO, use an API key.',
    )
  }
  const accountName =
    accounts.length === 1 ? accounts[0]! : await selectAccount(config, accounts)
  if (!accounts.includes(accountName)) {
    throw new Error('No valid Fireworks account was selected.')
  }
  config.signal?.throwIfAborted()
  const request = Buffer.concat([
    fireworksField(1, accountName),
    ...(email ? [fireworksField(4, `email="${email}"`)] : []),
  ])
  const users = resourceNames(
    await fireworksRpc({ ...config, method: 'ListUsers', request }),
    /^accounts\/[A-Za-z0-9._-]+\/users\/[A-Za-z0-9._@+-]+$/u,
  )
  if (users.length !== 1 || !users[0]!.startsWith(`${accountName}/users/`)) {
    throw new Error(
      'Cannot identify a unique Fireworks user in the selected account. Use an API key.',
    )
  }
  return await createKey(config, accountName, users[0]!)
}
