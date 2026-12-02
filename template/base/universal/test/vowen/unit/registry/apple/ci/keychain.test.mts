import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { expect, test } from 'vitest'

import { withTemporaryAppleKeychain } from '../../../../../../../../../.vowen/scripts/registry/apple/ci/keychain.mts'
import { safeDelete } from '../../../../../../../../../.vowen/scripts/fs/safe.mts'
import type {
  AppleKeychainCapture,
  TemporaryAppleKeychainConfig,
} from '../../../../../../../../../.vowen/scripts/registry/apple/ci/keychain.mts'

const identityHash = '0123456789ABCDEF0123456789ABCDEF01234567'
const identityLabel = 'Developer ID Application: Example (A1B2C3D4E5)'
const identityOutput = `  1) ${identityHash} "${identityLabel}"\n`
const originalPath = '/Users/<user>/Library/Keychains/login.keychain-db'
const originalList = `"${originalPath}"\n`
const certificateBytes = Buffer.from('fake-p12')
const validOptions: Pick<
  TemporaryAppleKeychainConfig,
  'certificateBase64' | 'identityLabel' | 'p12Password' | 'platform'
> = {
  certificateBase64: certificateBytes.toString('base64'),
  identityLabel,
  p12Password: 'fake-password',
  platform: 'darwin',
}

function requireValue<T>(value: T | undefined, description: string): T {
  if (value === undefined) {
    throw new Error(description)
  }
  return value
}

async function withTempRoot(
  run: (tempRoot: string) => Promise<void>,
): Promise<void> {
  const tempRoot = await fs.mkdtemp(
    path.join(os.tmpdir(), 'apple-keychain-test-'),
  )
  try {
    await run(tempRoot)
  } finally {
    await safeDelete(tempRoot)
  }
}

function createConfig(
  tempRoot: string,
  options: {
    p12Password: string
    importCode?: number | undefined
    identityOutput?: string | undefined
  },
): {
  config: TemporaryAppleKeychainConfig
  commands: Array<{ args: string[]; command: string }>
} {
  const commands: Array<{ args: string[]; command: string }> = []
  const runPrivate: NonNullable<
    TemporaryAppleKeychainConfig['runPrivate']
  > = async (command, args) => {
    commands.push({ args, command })
    return {
      code: args[0] === 'import' ? (options.importCode ?? 0) : 0,
      stdout: '',
    }
  }
  const capture: AppleKeychainCapture = async (command, args) => {
    commands.push({ args, command })
    return {
      code: 0,
      stdout:
        args[0] === 'list-keychains'
          ? originalList
          : (options.identityOutput ?? identityOutput),
    }
  }
  return {
    config: {
      ...validOptions,
      p12Password: options.p12Password,
      tempRoot,
      runPrivate,
      capture,
    },
    commands,
  }
}

test('creates, uses, and cleans an isolated temporary signing keychain', async () => {
  await withTempRoot(async tempRoot => {
    const commands: Array<{ args: string[]; command: string }> = []
    let certificatePath = ''
    const result = await withTemporaryAppleKeychain(
      {
        ...validOptions,
        tempRoot,
        runPrivate: async (command, args) => {
          commands.push({ command, args })
          if (args[0] === 'import') {
            certificatePath = requireValue(
              args[1],
              'Expected a certificate path for the import command.',
            )
            if (os.platform() !== 'win32') {
              expect((await fs.stat(certificatePath)).mode & 0o777).toBe(0o600)
            }
            expect(await fs.readFile(certificatePath)).toEqual(certificateBytes)
          }
          if (args[0] === 'set-key-partition-list') {
            expect(
              await fs.readdir(path.dirname(certificatePath)),
            ).not.toContain('signing-certificate.p12')
          }
          return { code: 0, stdout: '' }
        },
        capture: async (command, args) => {
          commands.push({ command, args })
          return {
            code: 0,
            stdout:
              args[0] === 'list-keychains' ? originalList : identityOutput,
          }
        },
      },
      async hash => {
        expect(hash).toBe(identityHash)
        const createCommand = requireValue(
          commands.find(command => command.args[0] === 'create-keychain'),
          'Expected a keychain creation command.',
        )
        const keychainPath = requireValue(
          createCommand.args.at(-1),
          'Expected the keychain creation path.',
        )
        if (os.platform() !== 'win32') {
          expect((await fs.stat(path.dirname(keychainPath))).mode & 0o777).toBe(
            0o700,
          )
        }
        expect(
          requireValue(
            commands.find(
              command => command.args[0] === 'set-key-partition-list',
            ),
            'Expected a key partition command.',
          ).args,
        ).toContain('apple-tool:,apple:,codesign:')
        return 'callback result'
      },
    )

    expect(result).toBe('callback result')
    const mutations = commands.filter(
      command =>
        command.args[0] === 'list-keychains' && command.args.includes('-s'),
    )
    expect(mutations).toHaveLength(2)
    const createCommand = requireValue(
      commands.find(command => command.args[0] === 'create-keychain'),
      'Expected a keychain creation command.',
    )
    const keychainPath = requireValue(
      createCommand.args.at(-1),
      'Expected the keychain creation path.',
    )
    expect(
      requireValue(mutations.at(0), 'Expected initial keychain setup').args,
    ).toEqual([
      'list-keychains',
      '-d',
      'user',
      '-s',
      keychainPath,
      originalPath,
    ])
    expect(
      requireValue(mutations.at(1), 'Expected keychain restoration').args,
    ).toEqual(['list-keychains', '-d', 'user', '-s', originalPath])
    expect(
      commands.some(command => command.args[0] === 'delete-keychain'),
    ).toBe(true)
    expect(await fs.readdir(tempRoot)).toEqual([])
  })
})

test('imports a certificate with an empty PKCS12 password and finds its identity', async () => {
  await withTempRoot(async tempRoot => {
    const { config, commands } = createConfig(tempRoot, { p12Password: '' })
    let callbackHash: string | undefined

    await expect(
      withTemporaryAppleKeychain(config, async hash => {
        callbackHash = hash
        return hash
      }),
    ).resolves.toBe(identityHash)
    expect(callbackHash).toBe(identityHash)
    expect(commands).toContainEqual({
      command: 'security',
      args: [
        'import',
        expect.any(String),
        '-k',
        expect.any(String),
        '-P',
        '',
        '-T',
        '/usr/bin/codesign',
      ],
    })
    expect(await fs.readdir(tempRoot)).toEqual([])
  })
})

test('attempts all cleanup actions and restores the exact original keychain list', async () => {
  await withTempRoot(async tempRoot => {
    const searchLists: string[][] = []
    const cleanupCommands: string[] = []
    await expect(
      withTemporaryAppleKeychain(
        {
          ...validOptions,
          tempRoot,
          runPrivate: async (commandName, args) => {
            expect(commandName).toBe('security')
            if (args[0] === 'list-keychains' && args.includes('-s')) {
              searchLists.push(args.slice(args.indexOf('-s') + 1))
              if (searchLists.length === 2) {
                cleanupCommands.push('restore')
                return { code: 1, stdout: '' }
              }
            }
            if (args[0] === 'delete-keychain') {
              cleanupCommands.push('delete')
              return { code: 1, stdout: '' }
            }
            return { code: 0, stdout: '' }
          },
          capture: async (commandName, args) => {
            expect(commandName).toBe('security')
            return {
              code: 0,
              stdout:
                args[0] === 'list-keychains' ? originalList : identityOutput,
            }
          },
        },
        () => 'success',
      ),
    ).rejects.toThrow()
    expect(searchLists[1]).toEqual([originalPath])
    expect(cleanupCommands).toEqual(['restore', 'delete'])
    expect(await fs.readdir(tempRoot)).toEqual([])
  })
})

test.each([
  ['create-keychain', 'create-keychain'],
  ['unlock-keychain', 'unlock-keychain'],
  ['import', 'import'],
  ['set-key-partition-list', 'set-key-partition-list'],
  ['find-identity', 'capture-find-identity'],
  ['search-list update', 'update-search-list'],
  ['unlock and deletion', 'unlock-keychain-delete-keychain'],
])(
  'restores the keychain list and cleans scratch files after %s fails',
  async (label, failAt) => {
    expect(label).toBeTypeOf('string')
    await withTempRoot(async tempRoot => {
      let callbackCalled = false
      const searchLists: string[][] = []
      await expect(
        withTemporaryAppleKeychain(
          {
            ...validOptions,
            tempRoot,
            runPrivate: async (commandName, args) => {
              expect(commandName).toBe('security')
              if (args[0] === 'list-keychains' && args.includes('-s')) {
                searchLists.push(args.slice(args.indexOf('-s') + 1))
              }
              const deletionFailure =
                failAt === 'unlock-keychain-delete-keychain' &&
                (args[0] === 'delete-keychain' || args[0] === 'unlock-keychain')
              return {
                code:
                  (failAt === args[0] && args[0] !== 'list-keychains') ||
                  deletionFailure ||
                  (failAt === 'update-search-list' &&
                    args[0] === 'list-keychains' &&
                    args.includes('-s'))
                    ? 1
                    : 0,
                stdout: '',
              }
            },
            capture: async (commandName, args) => {
              expect(commandName).toBe('security')
              return {
                code:
                  failAt === 'capture-find-identity' &&
                  args[0] === 'find-identity'
                    ? 1
                    : 0,
                stdout:
                  args[0] === 'list-keychains' ? originalList : identityOutput,
              }
            },
          },
          () => {
            callbackCalled = true
          },
        ),
      ).rejects.toThrow()
      expect(callbackCalled).toBe(false)
      expect(searchLists.at(-1)).toEqual([originalPath])
      expect(await fs.readdir(tempRoot)).toEqual([])
    })
  },
)

test('a rejected PKCS12 password blocks the callback and cleans the keychain', async () => {
  await withTempRoot(async tempRoot => {
    const p12Password = ' mismatched-password '
    const { config, commands } = createConfig(tempRoot, {
      p12Password,
      importCode: 1,
    })
    let callbackCalled = false

    await expect(
      withTemporaryAppleKeychain(config, () => {
        callbackCalled = true
      }),
    ).rejects.toThrow('Unable to prepare temporary Apple signing keychain.')
    const imports = commands.filter(command => command.args[0] === 'import')
    expect(imports).toHaveLength(1)
    expect(
      requireValue(imports.at(0), 'Expected a certificate import command').args,
    ).toContain(p12Password)
    expect(callbackCalled).toBe(false)
    expect(commands).toContainEqual({
      command: 'security',
      args: ['list-keychains', '-d', 'user', '-s', originalPath],
    })
    expect(commands).toContainEqual({
      command: 'security',
      args: ['delete-keychain', expect.any(String)],
    })
    expect(await fs.readdir(tempRoot)).toEqual([])
  })
})

test('an import without the configured identity blocks the callback and cleans up', async () => {
  await withTempRoot(async tempRoot => {
    const { config } = createConfig(tempRoot, {
      p12Password: 'valid-password',
      identityOutput:
        '1) 0123456789ABCDEF0123456789ABCDEF01234567 "Other Signer"\n',
    })
    let callbackCalled = false

    await expect(
      withTemporaryAppleKeychain(config, () => {
        callbackCalled = true
      }),
    ).rejects.toThrow('Unable to prepare temporary Apple signing keychain.')
    expect(callbackCalled).toBe(false)
    expect(await fs.readdir(tempRoot)).toEqual([])
  })
})

test('does not reveal callback errors and still cleans up', async () => {
  await withTempRoot(async tempRoot => {
    const callbackFailure = await withTemporaryAppleKeychain(
      {
        ...validOptions,
        tempRoot,
        runPrivate: async () => ({ code: 0, stdout: '' }),
        capture: async (commandName, args) => {
          expect(commandName).toBe('security')
          return {
            code: 0,
            stdout:
              args[0] === 'list-keychains' ? originalList : identityOutput,
          }
        },
      },
      () => {
        throw new Error('private callback detail')
      },
    ).then(
      () => undefined,
      error => error,
    )
    expect(callbackFailure).toBeInstanceOf(Error)
    if (!(callbackFailure instanceof Error)) {
      throw new Error('Expected a sanitized callback error.')
    }
    expect(callbackFailure.message).not.toContain('private callback detail')
    expect(await fs.readdir(tempRoot)).toEqual([])
  })
})

test.each([
  ['secret\nvalue', identityLabel],
  ['password', 'Developer ID Application: Example'],
  ['password', 'Developer ID Application: Example (A1B2C3D4E)'],
  ['password', 'Developer ID Application: Example (A1B2C3D4E5)\n'],
])(
  'rejects invalid signing inputs before commands run',
  async (p12Password, label) => {
    let commandCount = 0
    await expect(
      withTemporaryAppleKeychain(
        {
          ...validOptions,
          p12Password,
          identityLabel: label,
          runPrivate: async () => {
            commandCount += 1
            return { code: 0, stdout: '' }
          },
          capture: async () => {
            commandCount += 1
            return { code: 0, stdout: originalList }
          },
        },
        () => undefined,
      ),
    ).rejects.toThrow()
    expect(commandCount).toBe(0)
  },
)
