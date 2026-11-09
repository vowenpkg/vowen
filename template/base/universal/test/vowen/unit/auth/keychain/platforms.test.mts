import { describe, expect, test } from 'vitest'

import {
  readSecretBiometric,
  setKeychainAddon,
  writeSecretBiometric,
} from '../../../../../scripts/vowen/auth/keychain/addon.mts'
import {
  deleteWindowsSecret,
  readWindowsSecret,
  windowsKeychainFilePath,
  writeWindowsSecret,
} from '../../../../../scripts/vowen/auth/keychain/windows.mts'
import {
  deleteLinuxSecret,
  readLinuxSecret,
  writeLinuxSecret,
} from '../../../../../scripts/vowen/auth/keychain/linux.mts'
import { buildMacOSKeychainWriteCommand } from '../../../../../scripts/vowen/auth/keychain/write.mts'

describe('macOS keychain storage', () => {
  test('constructs the authorized generic-password command without shell evaluation', () => {
    const command = buildMacOSKeychainWriteCommand(
      {
        account: 'fixture-account',
        service: 'vowen-auth',
        value: 'fixture secret',
      },
      { allowAllApplications: true },
    )

    expect(command).toContain('add-generic-password -U -A')
    expect(command).toContain('-a "fixture-account"')
    expect(command).toContain('-s "vowen-auth"')
    expect(command).toContain('-w "fixture secret"')
  })
})

describe('Linux Secret Service storage', () => {
  test('uses the service and user attributes, and sends the value over stdin', async () => {
    const calls: Array<{ args: readonly string[]; input: string | undefined }> =
      []
    const runtime = {
      run: async (args: readonly string[], input?: string) => {
        calls.push({ args, input })
        return { status: 0, stdout: 'fixture-secret\n' }
      },
    }

    await expect(
      readLinuxSecret('vowen-auth', 'fixture-account', runtime),
    ).resolves.toBe('fixture-secret')
    await writeLinuxSecret(
      'vowen-auth',
      'fixture-account',
      'fixture-secret',
      runtime,
    )
    await expect(
      deleteLinuxSecret('vowen-auth', 'fixture-account', runtime),
    ).resolves.toBe('removed')

    expect(calls[0]?.args).toEqual([
      'lookup',
      'service',
      'vowen-auth',
      'user',
      'fixture-account',
    ])
    expect(calls[1]?.input).toBe('fixture-secret')
    expect(calls[2]?.args[0]).toBe('clear')
  })
})

describe('Windows credential storage', () => {
  test('writes secrets through Credential Manager without placing the value in the command', async () => {
    let capturedScript = ''
    let capturedInput: string | undefined

    await writeWindowsSecret(
      'vowen-auth',
      'fixture-account',
      'fixture-secret',
      {
        runPowerShell: async (script, input) => {
          capturedScript = script
          capturedInput = input
          return { status: 0, stdout: '' }
        },
      },
    )

    expect(capturedScript).toContain("'vowen-auth:fixture-account'")
    expect(capturedScript).not.toContain('fixture-secret')
    expect(capturedInput).toBe('fixture-secret')
  })

  test('uses the CurrentUser DPAPI file when Credential Manager is unavailable', async () => {
    const calls: Array<{ script: string; input: string | undefined }> = []
    let storedPath = ''
    let storedValue = ''
    let call = 0

    await writeWindowsSecret(
      'vowen-auth',
      'fixture-account',
      'fixture-secret',
      {
        appData: 'C:\\Users\\Fixture\\AppData\\Roaming',
        mkdir: async () => undefined,
        writeFile: async (filename, value) => {
          storedPath = filename
          storedValue = String(value)
        },
        runPowerShell: async (script, input) => {
          calls.push({ script, input })
          call += 1
          return call === 1
            ? { status: 1, stdout: '' }
            : { status: 0, stdout: 'encrypted-current-user' }
        },
      },
    )

    expect(storedPath).toBe(
      'C:\\Users\\Fixture\\AppData\\Roaming\\vowen-auth\\fixture-account.enc',
    )
    expect(storedValue).toBe('encrypted-current-user')
    expect(calls[1]?.script).toContain("Protect($bytes, $null, 'CurrentUser')")
    expect(calls[1]?.input).toBe('fixture-secret')
  })

  test('reads and deletes DPAPI fallback entries', async () => {
    const scripts: string[] = []
    const runtime = {
      appData: 'C:\\Fixture',
      readFile: async () => 'encrypted-current-user',
      remove: async () => undefined,
      runPowerShell: async (script: string) => {
        scripts.push(script)
        return scripts.length === 1
          ? { status: 1, stdout: '' }
          : { status: 0, stdout: 'fixture-secret' }
      },
    }

    await expect(
      readWindowsSecret('vowen-auth', 'fixture-account', runtime),
    ).resolves.toBe('fixture-secret')
    await expect(
      deleteWindowsSecret('vowen-auth', 'fixture-account', {
        ...runtime,
        runPowerShell: async () => ({ status: 1, stdout: '' }),
      }),
    ).resolves.toBe('removed')
    expect(scripts[1]).toContain("Unprotect($bytes, $null, 'CurrentUser')")
  })

  test('rejects path-like keychain identifiers', () => {
    expect(() =>
      windowsKeychainFilePath('vowen-auth', '..\\outside', {
        appData: 'C:\\Fixture',
      }),
    ).toThrow('not a valid keychain identifier')
  })
})

describe('biometric keychain add-on', () => {
  test('writes through the add-on and reads only non-empty values', () => {
    const addon = {
      del: () => true,
      get: () => 'fixture-secret',
      set: () => undefined,
    }
    setKeychainAddon(addon)

    expect(
      writeSecretBiometric(
        { service: 'vowen-auth', account: 'fixture-account' },
        'fixture-secret',
      ),
    ).toBe(true)
    expect(
      readSecretBiometric({
        service: 'vowen-auth',
        account: 'fixture-account',
      }),
    ).toBe('fixture-secret')
    setKeychainAddon(undefined)
  })

  test('falls back when the add-on is missing or denies the biometric action', () => {
    setKeychainAddon(undefined)
    expect(
      writeSecretBiometric(
        { service: 'vowen-auth', account: 'fixture-account' },
        'fixture-secret',
      ),
    ).toBe(false)
    setKeychainAddon({
      del: () => false,
      get: () => {
        throw new Error('biometric-denied')
      },
      set: () => {
        throw new Error('biometric-denied')
      },
    })
    expect(
      writeSecretBiometric(
        { service: 'vowen-auth', account: 'fixture-account' },
        'fixture-secret',
      ),
    ).toBe(false)
    expect(
      readSecretBiometric({
        service: 'vowen-auth',
        account: 'fixture-account',
      }),
    ).toBeUndefined()
    setKeychainAddon(undefined)
  })
})
