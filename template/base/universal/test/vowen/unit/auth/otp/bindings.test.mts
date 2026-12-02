import { beforeEach, describe, expect, test, vi } from 'vitest'

import {
  readCredentialOtpBinding,
  readCredentialOtpCode,
  writeCredentialOtpBinding,
} from '../../../../../../../../.vowen/scripts/auth/otp/bindings.mts'
import type { CredentialOtpBinding } from '../../../../../../../../.vowen/scripts/auth/otp/bindings.mts'

type OnePasswordReadCall = { account: string; args: readonly string[] }

const state = vi.hoisted(() => {
  const onePasswordReadCalls: OnePasswordReadCall[] = []

  return {
    value: undefined as unknown,
    read: vi.fn(),
    write: vi.fn(),
    lock: vi.fn(),
    spawnSync: vi.fn(),
    onePasswordReadCalls,
  }
})

vi.mock(
  import('../../../../../../../../.vowen/scripts/paths/auth.mts'),
  () => ({
    credentialOtpBindingsPath: () => '/fixture/profile/otp-bindings.json',
    credentialProfileDirectory: () => '/fixture/profile',
  }),
)
vi.mock(
  import('../../../../../../../../.vowen/scripts/auth/profile/storage.mts'),
  () => ({
    readCredentialMetadata: state.read,
    writeCredentialMetadataUnlocked: state.write,
    withCredentialMetadataLock: state.lock,
  }),
)
vi.mock(
  import('../../../../../../../../.vowen/scripts/process/child-process.mts'),
  () => ({
    spawnSync: state.spawnSync,
  }),
)
vi.mock(
  import('../../../../../../../../.vowen/scripts/auth/one-password/request.mts'),
  () => ({
    withOnePasswordRead: async <Value,>(
      account: string,
      args: readonly string[],
      operation: () => Value | Promise<Value>,
    ): Promise<Value> => {
      state.onePasswordReadCalls.push({ account, args: [...args] })
      return await operation()
    },
  }),
)

const binding: CredentialOtpBinding = {
  accountId: 'fixture-account',
  fieldId: 'fixture-otp-field',
  itemId: 'fixture-item',
  provider: 'github',
  realm: 'https://github.com',
  subject: 'fixture-user',
  vaultId: 'fixture-vault',
}

beforeEach(() => {
  state.value = undefined
  state.read.mockReset().mockImplementation(async () => state.value)
  state.write.mockReset().mockImplementation(async (_path, value) => {
    state.value = value
  })
  state.lock
    .mockReset()
    .mockImplementation(async (_path, callback) => callback())
  state.spawnSync.mockReset()
  state.onePasswordReadCalls.length = 0
})

describe('1Password OTP bindings', () => {
  test('reads only the exact provider, origin, and username binding', async () => {
    state.value = { schemaVersion: 1, bindings: [binding] }

    await expect(
      readCredentialOtpBinding({
        provider: 'github',
        realm: 'https://github.com',
        subject: 'fixture-user',
      }),
    ).resolves.toEqual(binding)
    await expect(
      readCredentialOtpBinding({
        provider: 'github',
        realm: 'https://github.com',
        subject: 'other-user',
      }),
    ).resolves.toBeUndefined()
  })

  test('replaces the same identity and preserves other bindings', async () => {
    const otherBinding = { ...binding, subject: 'other-user' }
    const replacement = { ...binding, itemId: 'fixture-replacement-item' }
    state.value = { schemaVersion: 1, bindings: [binding, otherBinding] }

    await writeCredentialOtpBinding(replacement)

    expect(state.value).toEqual({
      schemaVersion: 1,
      bindings: [otherBinding, replacement],
    })
    expect(state.write).toHaveBeenCalledExactlyOnceWith(
      '/fixture/profile/otp-bindings.json',
      { schemaVersion: 1, bindings: [otherBinding, replacement] },
      { stateRoot: '/fixture/profile' },
    )
  })

  test('rejects duplicate identities in stored metadata', async () => {
    state.value = { schemaVersion: 1, bindings: [binding, binding] }

    await expect(
      readCredentialOtpBinding({
        provider: 'github',
        realm: 'https://github.com',
        subject: 'fixture-user',
      }),
    ).rejects.toThrow('1Password OTP binding store contains duplicates.')
  })

  test('returns only an exact six-digit code from 1Password', async () => {
    state.spawnSync.mockReturnValue({ status: 0, stdout: '123456\n' })

    await expect(readCredentialOtpCode(binding)).resolves.toBe('123456')
    expect(state.onePasswordReadCalls).toHaveLength(1)
    expect(state.onePasswordReadCalls[0]?.account).toBe('fixture-account')
    expect(state.onePasswordReadCalls[0]?.args).toContain('--otp')
    expect(state.spawnSync).toHaveBeenCalledExactlyOnceWith(
      'op',
      [
        'item',
        'get',
        'fixture-item',
        '--vault',
        'fixture-vault',
        '--account',
        'fixture-account',
        '--otp',
      ],
      expect.objectContaining({ stdio: 'pipe', timeout: 5000 }),
    )
  })

  test.each([
    { status: 1, stdout: '123456' },
    { status: 0, stdout: '12345' },
    { status: 0, stdout: '1234567' },
  ])('rejects an unavailable or malformed code %#', async result => {
    state.spawnSync.mockReturnValue(result)

    if (result.status !== 0) {
      await expect(readCredentialOtpCode(binding)).rejects.toMatchObject({
        code: 'one-password-auth-pending',
      })
    } else {
      await expect(readCredentialOtpCode(binding)).resolves.toBeUndefined()
    }
  })
})
