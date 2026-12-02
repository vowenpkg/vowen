import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import { CredentialOperationError } from '../../../../../.vowen/scripts/auth/operation-error.mts'
import { withEnv } from '../../../../../.vowen/scripts/env/rewire.mts'
import type { OnePasswordCliRuntime } from '../../../../../.vowen/scripts/registry/npm/one-password-login.mts'

interface OpReadCall {
  account: string
  args: readonly string[]
}

const readCalls: OpReadCall[] = []
const MOCK_KEY = Symbol.for('vowen.test.onePasswordLoginReadCalls')
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = readCalls

const targetUrl = new URL(
  '../../../../../.vowen/scripts/registry/npm/one-password-login.mts',
  import.meta.url,
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:one-password-request') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const calls = globalThis[Symbol.for('vowen.test.onePasswordLoginReadCalls')]
          export async function withOnePasswordRead(account, args, operation) {
            calls.push({ account, args })
            return await operation()
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL === targetUrl &&
      specifier === '../../auth/one-password/request.mts'
    ) {
      return { shortCircuit: true, url: 'mock:one-password-request' }
    }
    return nextResolve(specifier, context)
  },
})

const { readNpmOnePasswordCredential } =
  await import('../../../../../.vowen/scripts/registry/npm/one-password-login.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function makeResult(
  stdout: string | Buffer | null | undefined,
  status = 0,
): ReturnType<OnePasswordCliRuntime['spawnSync']> {
  return {
    output: [],
    pid: 1,
    signal: null,
    status,
    stderr: '',
    stdout: stdout as string,
  }
}

function makeRuntime(
  handler: (
    args: readonly string[],
  ) => ReturnType<OnePasswordCliRuntime['spawnSync']>,
) {
  const calls: Array<{
    args: string[]
    command: string
    options: Record<string, unknown>
  }> = []
  const runtime: OnePasswordCliRuntime = {
    spawnSync(command, args, options) {
      calls.push({
        args,
        command,
        options: options as Record<string, unknown>,
      })
      return handler(args)
    },
  }
  return { calls, runtime }
}

test('readNpmOnePasswordCredential rejects invalid usernames without invoking op', async () => {
  assert.equal(await readNpmOnePasswordCredential('', 'otp'), undefined)
  assert.equal(
    await readNpmOnePasswordCredential('a'.repeat(221), 'password'),
    undefined,
  )
  assert.equal(
    await readNpmOnePasswordCredential('alice\nbob', 'otp'),
    undefined,
  )
})

test('readNpmOnePasswordCredential throws CredentialOperationError when op exits non-zero', async () => {
  const { runtime } = makeRuntime(() => makeResult('', 1))
  await withEnv({ OP_ACCOUNT: 'team.1password.com' }, async () => {
    await assert.rejects(
      () => readNpmOnePasswordCredential('alice', 'otp', runtime),
      error =>
        error instanceof CredentialOperationError &&
        error.code === 'one-password-auth-pending',
    )
  })
  assert.equal(readCalls.at(-1)?.account, 'team.1password.com')
})

test('readNpmOnePasswordCredential handles malformed, non-array, and non-matching item lists', async () => {
  const nonStringStdout = makeRuntime(() => makeResult(null))
  assert.equal(
    await withEnv({ OP_ACCOUNT: undefined }, () =>
      readNpmOnePasswordCredential('alice', 'otp', nonStringStdout.runtime),
    ),
    undefined,
  )
  assert.equal(readCalls.at(-1)?.account, '')

  const invalidJson = makeRuntime(() => makeResult('{bad json'))
  assert.equal(
    await readNpmOnePasswordCredential('alice', 'otp', invalidJson.runtime),
    undefined,
  )

  const scalarJson = makeRuntime(() => makeResult('42'))
  assert.equal(
    await readNpmOnePasswordCredential('alice', 'otp', scalarJson.runtime),
    undefined,
  )

  const wrappedItems = makeRuntime(args => {
    if (args[1] === 'list') {
      return makeResult(
        JSON.stringify({
          items: [
            null,
            'not-an-object',
            { category: 'Note', id: 'n1', vaultId: 'v1' },
            {
              category: 'Login',
              id: '',
              tags: ['service/npm'],
              urls: [{ href: 'https://www.npmjs.com' }],
              vaultId: 'v1',
            },
            {
              category: 'Login',
              id: 'missing-tag',
              tags: 'not-array',
              urls: [{ href: 'https://www.npmjs.com' }],
              vault: { id: 'v1' },
            },
            {
              category: 'Login',
              id: 'bad-urls',
              tags: ['service/npm'],
              urls: [
                null,
                [],
                { href: 123 },
                { href: 'not a url' },
                { href: 'https://example.com' },
              ],
              vault: { id: 'v1' },
            },
            {
              category: 'Login',
              id: 'other-user',
              tags: ['Service/NPM'],
              urls: [{ href: 'https://npmjs.com/login' }],
              vaultId: 'v2',
            },
          ],
        }),
      )
    }
    return makeResult('bob\n')
  })
  assert.equal(
    await readNpmOnePasswordCredential('alice', 'otp', wrappedItems.runtime),
    undefined,
  )
  assert.equal(wrappedItems.calls.length, 2)
})

test('readNpmOnePasswordCredential returns undefined on ambiguous username matches', async () => {
  const { runtime } = makeRuntime(args => {
    if (args[1] === 'list') {
      return makeResult(
        JSON.stringify([
          {
            category: 'LOGIN',
            id: 'item-1',
            tags: ['service/npm'],
            urls: [{ href: 'https://www.npmjs.com' }],
            vault: { id: 'v1' },
          },
          {
            category: 'Login',
            id: 'item-2',
            tags: ['service/npm'],
            urls: [{ href: 'https://npmjs.com' }],
            vaultId: 'v2',
          },
        ]),
      )
    }
    return makeResult('alice\n')
  })
  assert.equal(
    await readNpmOnePasswordCredential('alice', 'password', runtime),
    undefined,
  )
})

test('readNpmOnePasswordCredential reads OTP and password for unique matching item', async () => {
  let otpValue = '654321\r\n'
  let passwordValue = 'top-secret-password\n'
  const { calls, runtime } = makeRuntime(args => {
    if (args[1] === 'list') {
      return makeResult(
        JSON.stringify([
          {
            category: 'Login',
            id: 'item-npm',
            tags: ['service/npm'],
            urls: [{ href: 'https://www.npmjs.com/login' }],
            vault: { id: 'vault-npm' },
          },
        ]),
      )
    }
    if (args.includes('label=username')) {
      return makeResult('alice\n')
    }
    if (args.includes('--otp')) {
      return makeResult(otpValue)
    }
    return makeResult(passwordValue)
  })

  assert.equal(
    await readNpmOnePasswordCredential('alice', 'otp', runtime),
    '654321',
  )
  assert.deepEqual(calls[2]?.args, [
    'item',
    'get',
    'item-npm',
    '--vault',
    'vault-npm',
    '--otp',
  ])

  otpValue = 'not-6-digits\n'
  assert.equal(
    await readNpmOnePasswordCredential('alice', 'otp', runtime),
    undefined,
  )

  assert.equal(
    await readNpmOnePasswordCredential('alice', 'password', runtime),
    'top-secret-password',
  )
  assert.deepEqual(calls.at(-1)?.args, [
    'item',
    'get',
    'item-npm',
    '--vault',
    'vault-npm',
    '--fields',
    'label=password',
    '--reveal',
  ])

  passwordValue = '\n'
  assert.equal(
    await readNpmOnePasswordCredential('alice', 'password', runtime),
    undefined,
  )
})
