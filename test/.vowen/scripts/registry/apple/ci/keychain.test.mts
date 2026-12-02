import assert from 'node:assert/strict'
import {
  existsSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

const appleSignUrl = new URL(
  '../../../../../../.vowen/scripts/apple/sign.mts',
  import.meta.url,
).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/registry/apple/ci/keychain.mts',
      ) &&
      specifier === '../../../apple-sign.mts'
    ) {
      return { shortCircuit: true, url: appleSignUrl }
    }
    return nextResolve(specifier, context)
  },
})

const { withTemporaryAppleKeychain } =
  await import('../../../../../../.vowen/scripts/registry/apple/ci/keychain.mts')

test.after(() => {
  hooks.deregister()
})

const VALID_CERT_BYTES = Buffer.from('mock-signing-certificate-p12')
const VALID_CERT_BASE64 = VALID_CERT_BYTES.toString('base64')
const VALID_LABEL = 'Developer ID Application: Vowen Inc. (TEAM123456)'
const VALID_HASH = '0123456789ABCDEF0123456789ABCDEF01234567'
const SEARCH_LIST_STDOUT =
  '    "/Users/runner/Library/Keychains/login.keychain-db"\n'
const FIND_IDENTITY_STDOUT = `  1) ${VALID_HASH} "${VALID_LABEL}"\n     1 valid identities found\n`

test('withTemporaryAppleKeychain validates configuration before running commands', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'apple-keychain-cfg-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const invalidConfigs = [
    {
      certificateBase64: VALID_CERT_BASE64,
      p12Password: 'secret',
      identityLabel: VALID_LABEL,
      platform: 'linux' as NodeJS.Platform,
    },
    {
      certificateBase64: VALID_CERT_BASE64,
      p12Password: 123 as unknown as string,
      identityLabel: VALID_LABEL,
      platform: 'darwin' as NodeJS.Platform,
    },
    {
      certificateBase64: VALID_CERT_BASE64,
      p12Password: 'bad\npass',
      identityLabel: VALID_LABEL,
      platform: 'darwin' as NodeJS.Platform,
    },
    {
      certificateBase64: VALID_CERT_BASE64,
      p12Password: 'secret',
      identityLabel: 'Developer ID Application: Vowen Inc. (SHORT)',
      platform: 'darwin' as NodeJS.Platform,
    },
    {
      certificateBase64: VALID_CERT_BASE64,
      p12Password: 'secret',
      identityLabel: 'Developer ID Application: Vowen\u0007 (TEAM123456)',
      platform: 'darwin' as NodeJS.Platform,
    },
  ]

  for (const config of invalidConfigs) {
    await assert.rejects(
      () =>
        withTemporaryAppleKeychain({ ...config, tempRoot: dir }, () => 'ok'),
      /Unable to prepare temporary Apple signing keychain\./,
    )
  }

  await assert.rejects(
    () =>
      withTemporaryAppleKeychain(
        {
          certificateBase64: 'not-valid-base64!',
          p12Password: 'secret',
          identityLabel: VALID_LABEL,
          platform: 'darwin',
          tempRoot: dir,
        },
        () => 'ok',
      ),
    /Unable to prepare temporary Apple signing keychain\.|Invalid Apple signing certificate data\./,
  )
})

test('withTemporaryAppleKeychain creates, uses, and cleans up a temporary keychain', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'apple-keychain-ok-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const calls: Array<{ kind: 'capture' | 'private'; args: string[] }> = []
  let createdKeychainPath = ''
  let certPathInsideScratch = ''
  let sawCertDeletedBeforePartition = false

  const value = await withTemporaryAppleKeychain(
    {
      certificateBase64: VALID_CERT_BASE64,
      p12Password: 'p12-secret',
      identityLabel: VALID_LABEL,
      platform: 'darwin',
      tempRoot: dir,
      capture: async (_cmd, args) => {
        calls.push({ kind: 'capture', args })
        if (args[0] === 'list-keychains') {
          return { code: 0, stdout: SEARCH_LIST_STDOUT }
        }
        return { code: 0, stdout: FIND_IDENTITY_STDOUT }
      },
      runPrivate: async (_cmd, args) => {
        calls.push({ kind: 'private', args })
        if (args[0] === 'create-keychain') {
          createdKeychainPath = args[3]!
          const scratchDir = path.dirname(createdKeychainPath)
          assert.equal(statSync(scratchDir).mode & 0o777, 0o700)
          certPathInsideScratch = path.join(
            scratchDir,
            'signing-certificate.p12',
          )
          assert.equal(existsSync(certPathInsideScratch), true)
          assert.equal(statSync(certPathInsideScratch).mode & 0o777, 0o600)
        }
        if (args[0] === 'set-key-partition-list') {
          sawCertDeletedBeforePartition = !existsSync(certPathInsideScratch)
        }
        return { code: 0, stdout: '' }
      },
    },
    async identityHash => {
      assert.equal(identityHash, VALID_HASH)
      return 'signed-artifact'
    },
  )

  assert.equal(value, 'signed-artifact')
  assert.equal(sawCertDeletedBeforePartition, true)
  assert.equal(existsSync(path.dirname(createdKeychainPath)), false)
  assert.deepEqual(
    calls.map(call => `${call.kind}:${call.args[0]}`),
    [
      'capture:list-keychains',
      'private:create-keychain',
      'private:unlock-keychain',
      'private:import',
      'private:set-key-partition-list',
      'capture:find-identity',
      'private:list-keychains',
      'private:list-keychains',
      'private:delete-keychain',
    ],
  )
})

test('withTemporaryAppleKeychain defaults tempRoot, capture, and runPrivate safely', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'apple-keychain-defaults-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  // Covers tempRoot ?? os.tmpdir() without touching disk because capture fails immediately.
  await assert.rejects(
    () =>
      withTemporaryAppleKeychain(
        {
          certificateBase64: VALID_CERT_BASE64,
          p12Password: 'secret',
          identityLabel: VALID_LABEL,
          platform: 'darwin',
          capture: async () => ({ code: 1, stdout: '' }),
          runPrivate: async () => ({ code: 0, stdout: '' }),
        },
        () => 'unreachable',
      ),
    /Unable to prepare temporary Apple signing keychain\./,
  )

  // Covers runPrivate ?? runApplePrivateCommand and capture ?? captureAppleCommand
  // while failing safely on mkdtemp (tempRoot points to a regular file) before any mutation.
  const fileAsTempRoot = path.join(dir, 'not-a-directory')
  writeFileSync(fileAsTempRoot, 'file')
  await assert.rejects(
    () =>
      withTemporaryAppleKeychain(
        {
          certificateBase64: VALID_CERT_BASE64,
          p12Password: 'secret',
          identityLabel: VALID_LABEL,
          tempRoot: fileAsTempRoot,
        },
        () => 'unreachable',
      ),
    /Unable to prepare temporary Apple signing keychain\./,
  )
})

test('withTemporaryAppleKeychain handles command failures, missing identity, callback throws, and cleanup failures', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'apple-keychain-err-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const privateSteps = [
    'create-keychain',
    'unlock-keychain',
    'import',
    'set-key-partition-list',
    'list-keychains',
  ]

  for (const failingStep of privateSteps) {
    const privateCalls: string[] = []
    await assert.rejects(
      () =>
        withTemporaryAppleKeychain(
          {
            certificateBase64: VALID_CERT_BASE64,
            p12Password: 'secret',
            identityLabel: VALID_LABEL,
            platform: 'darwin',
            tempRoot: dir,
            capture: async (_cmd, args) =>
              args[0] === 'list-keychains'
                ? { code: 0, stdout: SEARCH_LIST_STDOUT }
                : { code: 0, stdout: FIND_IDENTITY_STDOUT },
            runPrivate: async (_cmd, args) => {
              const subcommand = args[0]!
              privateCalls.push(subcommand)
              // Fail only the first occurrence (setup), let cleanup restore succeed.
              const isSetupList =
                subcommand === 'list-keychains' &&
                args.includes('-s') &&
                args.length === 6
              if (
                subcommand === failingStep &&
                (failingStep !== 'list-keychains' || isSetupList)
              ) {
                return { code: 1, stdout: '' }
              }
              return { code: 0, stdout: '' }
            },
          },
          () => 'unreachable',
        ),
      /Unable to prepare temporary Apple signing keychain\./,
    )
    assert.ok(privateCalls.includes('delete-keychain'))
  }

  // find-identity failure
  await assert.rejects(
    () =>
      withTemporaryAppleKeychain(
        {
          certificateBase64: VALID_CERT_BASE64,
          p12Password: 'secret',
          identityLabel: VALID_LABEL,
          platform: 'darwin',
          tempRoot: dir,
          capture: async (_cmd, args) =>
            args[0] === 'list-keychains'
              ? { code: 0, stdout: SEARCH_LIST_STDOUT }
              : { code: 1, stdout: '' },
          runPrivate: async () => ({ code: 0, stdout: '' }),
        },
        () => 'unreachable',
      ),
    /Unable to prepare temporary Apple signing keychain\./,
  )

  // Missing identity hash in find-identity output
  await assert.rejects(
    () =>
      withTemporaryAppleKeychain(
        {
          certificateBase64: VALID_CERT_BASE64,
          p12Password: 'secret',
          identityLabel: VALID_LABEL,
          platform: 'darwin',
          tempRoot: dir,
          capture: async (_cmd, args) =>
            args[0] === 'list-keychains'
              ? { code: 0, stdout: SEARCH_LIST_STDOUT }
              : { code: 0, stdout: '0 valid identities found\n' },
          runPrivate: async () => ({ code: 0, stdout: '' }),
        },
        () => 'unreachable',
      ),
    /Unable to prepare temporary Apple signing keychain\./,
  )

  // Callback throws -> primaryError masks any cleanup error too
  await assert.rejects(
    () =>
      withTemporaryAppleKeychain(
        {
          certificateBase64: VALID_CERT_BASE64,
          p12Password: 'secret',
          identityLabel: VALID_LABEL,
          platform: 'darwin',
          tempRoot: dir,
          capture: async (_cmd, args) =>
            args[0] === 'list-keychains'
              ? { code: 0, stdout: SEARCH_LIST_STDOUT }
              : { code: 0, stdout: FIND_IDENTITY_STDOUT },
          runPrivate: async (_cmd, args) => {
            if (args[0] === 'delete-keychain') {
              return { code: 1, stdout: '' }
            }
            return { code: 0, stdout: '' }
          },
        },
        () => {
          throw new Error('boom')
        },
      ),
    /Unable to prepare temporary Apple signing keychain\./,
  )

  // Cleanup fails after callback succeeds -> throws CLEANUP_FAILURE
  await assert.rejects(
    () =>
      withTemporaryAppleKeychain(
        {
          certificateBase64: VALID_CERT_BASE64,
          p12Password: 'secret',
          identityLabel: VALID_LABEL,
          platform: 'darwin',
          tempRoot: dir,
          capture: async (_cmd, args) =>
            args[0] === 'list-keychains'
              ? { code: 0, stdout: SEARCH_LIST_STDOUT }
              : { code: 0, stdout: FIND_IDENTITY_STDOUT },
          runPrivate: async (_cmd, args) => {
            if (args[0] === 'delete-keychain') {
              return { code: 1, stdout: '' }
            }
            return { code: 0, stdout: '' }
          },
        },
        () => 'ok',
      ),
    /Unable to clean up temporary Apple signing keychain\./,
  )
})
