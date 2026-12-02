import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { CredentialOperationError } from '../../../../.vowen/scripts/auth/operation-error.mts'

interface OpMockState {
  authorizeCalls: Array<{ account: string; timeoutMs?: number }>
  authorizeResult: { exitCode?: number; status: string }
  loggerErrors: string[]
  loggerLogs: string[]
  prompts: string[]
  readinessCalls: string[]
  readinessResult: string
  readlineClosed: number
  readlineQueue: string[]
  spawnCalls: Array<{ args: string[]; command: string }>
  spawnHandler: (
    command: string,
    args: string[],
  ) => { status: number | null; stdout: unknown }
  withReadCalls: Array<{
    account: string
    args: readonly string[]
    options: unknown
  }>
  withReadOverride: ((args: readonly string[]) => unknown) | undefined
  writtenBindings: Array<Record<string, unknown>>
}

const MOCK_KEY = Symbol.for('vowen.test.onePasswordMocks')
const mockState: OpMockState = {
  authorizeCalls: [],
  authorizeResult: { status: 'authorized' },
  loggerErrors: [],
  loggerLogs: [],
  prompts: [],
  readinessCalls: [],
  readinessResult: 'ready',
  readlineClosed: 0,
  readlineQueue: [],
  spawnCalls: [],
  spawnHandler: () => ({ status: 0, stdout: '[]' }),
  withReadCalls: [],
  withReadOverride: undefined,
  writtenBindings: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const realScriptOutputUrl = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/process/script-output.mts'),
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:op-readline') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.onePasswordMocks')]
          export function createInterface() {
            return {
              close() {
                state.readlineClosed += 1
              },
              async question(prompt) {
                state.prompts.push(prompt)
                if (state.readlineQueue.length === 0) {
                  throw new Error('Unexpected readline prompt: ' + prompt)
                }
                return state.readlineQueue.shift()
              },
            }
          }
        `,
      }
    }
    if (url === 'mock:op-secrets') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.onePasswordMocks')]
          export async function authorizeOnePasswordTerminal(options) {
            state.authorizeCalls.push(options)
            return state.authorizeResult
          }
        `,
      }
    }
    if (url === 'mock:op-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.onePasswordMocks')]
          export function spawnSync(command, args) {
            state.spawnCalls.push({ command, args })
            return state.spawnHandler(command, args)
          }
        `,
      }
    }
    if (url === 'mock:op-request') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.onePasswordMocks')]
          export async function withOnePasswordRead(account, args, operation, options) {
            state.withReadCalls.push({ account, args, options })
            if (state.withReadOverride) {
              return state.withReadOverride(args)
            }
            return await operation()
          }
        `,
      }
    }
    if (url === 'mock:op-otp-bindings') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.onePasswordMocks')]
          export async function writeCredentialOtpBinding(binding) {
            state.writtenBindings.push(binding)
          }
        `,
      }
    }
    if (url === 'mock:op-readiness') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.onePasswordMocks')]
          export async function probeOnePasswordReadiness(account) {
            state.readinessCalls.push(account)
            return state.readinessResult
          }
        `,
      }
    }
    if (url === 'mock:op-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export { getScriptArgs } from ${JSON.stringify(realScriptOutputUrl)}
          const state = globalThis[Symbol.for('vowen.test.onePasswordMocks')]
          export function getScriptLogger() {
            return {
              error(message) {
                state.loggerErrors.push(String(message))
              },
              fail(message) {
                state.loggerErrors.push(String(message))
              },
              info(message) {
                state.loggerLogs.push(String(message))
              },
              log(message) {
                state.loggerLogs.push(String(message))
              },
              warn(message) {
                state.loggerErrors.push(String(message))
              },
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/setup/one-password.mts')) {
      const mapping: Record<string, string> = {
        '../auth/one-password/readiness.mts': 'mock:op-readiness',
        '../auth/one-password/request.mts': 'mock:op-request',
        '../auth/otp/bindings.mts': 'mock:op-otp-bindings',
        '../process/child-process.mts': 'mock:op-child-process',
        '../process/script-output.mts': 'mock:op-script-output',
        '../secrets/one-password.mts': 'mock:op-secrets',
        'node:readline/promises': 'mock:op-readline',
      }
      const mapped = mapping[specifier]
      if (mapped !== undefined) {
        return { shortCircuit: true, url: mapped }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { main, parseOnePasswordAccount, SCRIPT_META } =
  await import('../../../../.vowen/scripts/setup/one-password.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

function resetMocks(): void {
  mockState.authorizeCalls.length = 0
  mockState.authorizeResult = { status: 'authorized' }
  mockState.loggerErrors.length = 0
  mockState.loggerLogs.length = 0
  mockState.prompts.length = 0
  mockState.readinessCalls.length = 0
  mockState.readinessResult = 'ready'
  mockState.readlineClosed = 0
  mockState.readlineQueue.length = 0
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = () => ({ status: 0, stdout: '[]' })
  mockState.withReadCalls.length = 0
  mockState.withReadOverride = undefined
  mockState.writtenBindings.length = 0
}

function setTTY(
  t: { after: (fn: () => void) => void },
  stdinTTY: boolean,
  stderrTTY: boolean,
): void {
  const prevStdin = process.stdin.isTTY
  const prevStderr = process.stderr.isTTY
  Object.defineProperty(process.stdin, 'isTTY', {
    configurable: true,
    value: stdinTTY,
  })
  Object.defineProperty(process.stderr, 'isTTY', {
    configurable: true,
    value: stderrTTY,
  })
  t.after(() => {
    Object.defineProperty(process.stdin, 'isTTY', {
      configurable: true,
      value: prevStdin,
    })
    Object.defineProperty(process.stderr, 'isTTY', {
      configurable: true,
      value: prevStderr,
    })
  })
}

function queueOtpSetupDefaults(options: {
  accounts?: unknown
  items?: unknown
  itemDetail?: unknown
  prompts?: string[]
  vaults?: unknown
}): void {
  mockState.readlineQueue.push(
    ...(options.prompts ?? [
      'github',
      'https://github.com',
      'octocat',
      '1',
      '1',
    ]),
  )
  mockState.spawnHandler = (_cmd, args) => {
    if (args[0] === 'account') {
      return {
        status: 0,
        stdout: JSON.stringify(
          options.accounts ?? [{ accountUuid: 'acct-uuid-1', shorthand: 'my' }],
        ),
      }
    }
    if (args[0] === 'vault') {
      return {
        status: 0,
        stdout: JSON.stringify(
          options.vaults ?? [{ id: 'vault-1', name: 'Personal' }],
        ),
      }
    }
    if (args[0] === 'item' && args[1] === 'list') {
      return {
        status: 0,
        stdout: JSON.stringify(
          options.items ?? [{ id: 'item-1', title: 'GitHub' }],
        ),
      }
    }
    return {
      status: 0,
      stdout: JSON.stringify(
        options.itemDetail ?? {
          fields: [
            { id: 'u1', purpose: 'USERNAME', value: 'octocat' },
            { id: 'otp1', type: 'OTP' },
          ],
          urls: [{ href: 'https://github.com/login' }],
        },
      ),
    }
  }
}

test('SCRIPT_META and parseOnePasswordAccount validate arguments', () => {
  assert.match(SCRIPT_META.describe, /1Password desktop app/u)
  assert.equal(SCRIPT_META.json, 'result')

  assert.equal(
    parseOnePasswordAccount(['--account', 'team.1password.com']),
    'team.1password.com',
  )
  assert.equal(
    parseOnePasswordAccount(['--account', 'acct-1', '--bind-otp']),
    'acct-1',
  )

  assert.throws(
    () => parseOnePasswordAccount(['--unknown', '1']),
    /1Password setup accepts --account/u,
  )
  assert.throws(
    () => parseOnePasswordAccount(['positional']),
    /1Password setup accepts --account/u,
  )
  assert.throws(
    () => parseOnePasswordAccount([]),
    /1Password setup requires an account/u,
  )
  assert.throws(
    () => parseOnePasswordAccount(['--account', '']),
    /1Password setup requires an account/u,
  )
})

test('main handles ready, cli-unavailable, and authorization status outcomes', async t => {
  resetMocks()
  setTTY(t, true, true)

  const prevArgv = [...process.argv]
  t.after(() => {
    process.argv = prevArgv
  })
  process.argv = ['node', 'one-password.mts', '--account', 'acct-argv']

  // 1. Default argv + readiness === 'ready'
  mockState.readinessResult = 'ready'
  const readyRes = await main()
  assert.deepEqual(readyRes, { exitCode: 0, data: { status: 'authorized' } })
  assert.deepEqual(mockState.readinessCalls, ['acct-argv'])
  assert.equal(mockState.authorizeCalls.length, 0)

  // 2. readiness === 'cli-unavailable'
  resetMocks()
  mockState.readinessResult = 'cli-unavailable'
  const unavailRes = await main({ argv: ['--account', 'acct-1'] })
  assert.deepEqual(unavailRes, {
    exitCode: 1,
    data: { status: 'cli-unavailable' },
  })
  assert.match(mockState.loggerErrors[0] ?? '', /1Password CLI is unavailable/u)

  // 3. readiness === 'authorization-required' with TTY -> prompts Touch ID and authorizes
  resetMocks()
  mockState.readinessResult = 'authorization-required'
  mockState.authorizeResult = { status: 'authorized' }
  const authRes = await main({ argv: ['--account', 'acct-1'] })
  assert.deepEqual(authRes, { exitCode: 0, data: { status: 'authorized' } })
  assert.match(mockState.loggerLogs[0] ?? '', /Authorize with Touch ID/u)
  assert.deepEqual(mockState.authorizeCalls, [
    { account: 'acct-1', timeoutMs: 60_000 },
  ])

  // 4. Non-TTY skips Touch ID prompt and handles 'not-interactive' and 'cli-unavailable'
  setTTY(t, false, false)
  resetMocks()
  mockState.readinessResult = 'authorization-required'
  mockState.authorizeResult = { status: 'not-interactive' }
  const nonIntRes = await main({ argv: ['--account', 'acct-1'] })
  assert.deepEqual(nonIntRes, {
    exitCode: 1,
    data: { status: 'not-interactive' },
  })
  assert.equal(mockState.loggerLogs.length, 0)
  assert.match(mockState.loggerErrors[0] ?? '', /needs an attached terminal/u)

  resetMocks()
  mockState.readinessResult = 'timed-out'
  mockState.authorizeResult = { status: 'cli-unavailable' }
  const authUnavail = await main({ argv: ['--account', 'acct-1'] })
  assert.deepEqual(authUnavail, {
    exitCode: 1,
    data: { status: 'cli-unavailable' },
  })
  assert.match(mockState.loggerErrors[0] ?? '', /1Password CLI is unavailable/u)

  // 5. authorizeOnePasswordTerminal returning authorization-failed or timed-out throws CredentialOperationError
  for (const status of ['authorization-failed', 'timed-out'] as const) {
    resetMocks()
    mockState.readinessResult = 'authorization-required'
    mockState.authorizeResult = { status }
    await assert.rejects(
      () => main({ argv: ['--account', 'acct-1'] }),
      error =>
        error instanceof CredentialOperationError &&
        error.code === 'one-password-auth-pending',
    )
  }

  // 6. Switch branches for timed-out and authorization-failed results
  resetMocks()
  mockState.readinessResult = 'authorization-required'
  mockState.withReadOverride = () => ({ status: 'timed-out' })
  const timedOutRes = await main({ argv: ['--account', 'acct-1'] })
  assert.deepEqual(timedOutRes, { exitCode: 1, data: { status: 'timed-out' } })
  assert.match(mockState.loggerErrors[0] ?? '', /approval timed out/u)

  resetMocks()
  mockState.readinessResult = 'authorization-required'
  mockState.withReadOverride = () => ({ status: 'authorization-failed' })
  const failedRes = await main({ argv: ['--account', 'acct-1'] })
  assert.deepEqual(failedRes, {
    exitCode: 1,
    data: { status: 'authorization-failed' },
  })
  assert.match(
    mockState.loggerErrors[0] ?? '',
    /terminal authorization failed/u,
  )
})

test('main --bind-otp binds a GitHub OTP item and supports label/field variants', async () => {
  resetMocks()
  mockState.readinessResult = 'ready'
  queueOtpSetupDefaults({
    accounts: [{ accountUuid: 'acct-uuid-1', email: 'me@example.com' }],
    vaults: { items: [null, { id: 'vault-2' }] },
    items: { items: [{ id: 'item-2' }] },
    itemDetail: {
      fields: [
        null,
        { id: 'user-field', label: 'Username', value: 'octocat' },
        { id: 'otp-field', type: 'totp' },
      ],
      urls: [
        null,
        { href: 'not-a-url' },
        { href: 'https://github.com/settings' },
      ],
    },
  })

  const res = await main({
    argv: ['--account', 'me@example.com', '--bind-otp'],
  })
  assert.deepEqual(res, { exitCode: 0, data: { status: 'authorized' } })
  assert.equal(mockState.readlineClosed, 1)
  assert.deepEqual(mockState.writtenBindings, [
    {
      accountId: 'acct-uuid-1',
      fieldId: 'otp-field',
      itemId: 'item-2',
      provider: 'github',
      realm: 'https://github.com',
      subject: 'octocat',
      vaultId: 'vault-2',
    },
  ])
  assert.ok(mockState.loggerLogs.some(l => l.includes('1. vault-2')))
  assert.ok(mockState.loggerLogs.some(l => l.includes('1. item-2')))
  assert.ok(
    mockState.loggerLogs.some(l =>
      l.includes('Saved the exact github OTP binding for octocat.'),
    ),
  )

  // Also cover fallback label 'unnamed vault' / 'unnamed item' when vault/item lack name/title/id
  resetMocks()
  mockState.readinessResult = 'ready'
  queueOtpSetupDefaults({
    vaults: [{}],
  })
  await assert.rejects(
    () => main({ argv: ['--account', 'my', '--bind-otp'] }),
    /selected 1Password vault has no stable identifier/u,
  )
  assert.ok(mockState.loggerLogs.some(l => l.includes('1. unnamed vault')))

  resetMocks()
  mockState.readinessResult = 'ready'
  queueOtpSetupDefaults({
    items: [{}],
  })
  await assert.rejects(
    () => main({ argv: ['--account', 'my', '--bind-otp'] }),
    /selected 1Password item has no stable identifier/u,
  )
  assert.ok(mockState.loggerLogs.some(l => l.includes('1. unnamed item')))
})

test('bindOtpItem validates identity prompts, op JSON responses, selections, and item fields', async () => {
  // 1. Invalid origin URL / non-https / path-bearing origin
  for (const origin of [
    'not-a-url',
    'http://github.com',
    'https://github.com/login',
  ]) {
    resetMocks()
    mockState.readinessResult = 'ready'
    mockState.readlineQueue.push('github', origin, 'octocat')
    await assert.rejects(
      () => main({ argv: ['--account', 'my', '--bind-otp'] }),
      /Provider origin must be one exact HTTPS origin\./u,
    )
    assert.equal(mockState.readlineClosed, 1)
  }

  // 2. Unsupported provider / realm / empty subject
  for (const prompts of [
    ['gitlab', 'https://github.com', 'octocat'],
    ['github', 'https://gitlab.com', 'octocat'],
    ['github', 'https://github.com', '   '],
  ]) {
    resetMocks()
    mockState.readinessResult = 'ready'
    mockState.readlineQueue.push(...prompts)
    await assert.rejects(
      () => main({ argv: ['--account', 'my', '--bind-otp'] }),
      /OTP binding currently supports one exact GitHub account on github\.com\./u,
    )
  }

  // 3. spawnSync throws -> CredentialOperationError
  resetMocks()
  mockState.readinessResult = 'ready'
  mockState.readlineQueue.push('github', 'https://github.com', 'octocat')
  mockState.spawnHandler = () => {
    throw new Error('ENOENT')
  }
  await assert.rejects(
    () => main({ argv: ['--account', 'my', '--bind-otp'] }),
    error =>
      error instanceof CredentialOperationError &&
      error.code === 'one-password-auth-pending',
  )

  // 4. spawnSync non-zero status or non-string stdout -> CredentialOperationError
  for (const result of [
    { status: 1, stdout: '[]' },
    { status: 0, stdout: null },
  ]) {
    resetMocks()
    mockState.readinessResult = 'ready'
    mockState.readlineQueue.push('github', 'https://github.com', 'octocat')
    mockState.spawnHandler = () => result
    await assert.rejects(
      () => main({ argv: ['--account', 'my', '--bind-otp'] }),
      error =>
        error instanceof CredentialOperationError &&
        error.code === 'one-password-auth-pending',
    )
  }

  // 5. Invalid JSON or primitive JSON from op
  for (const stdout of ['{bad json', 'null', '123', '"str"']) {
    resetMocks()
    mockState.readinessResult = 'ready'
    mockState.readlineQueue.push('github', 'https://github.com', 'octocat')
    mockState.spawnHandler = () => ({ status: 0, stdout })
    await assert.rejects(
      () => main({ argv: ['--account', 'my', '--bind-otp'] }),
      /1Password returned invalid account metadata\./u,
    )
  }

  // 6. Non-array records container
  resetMocks()
  mockState.readinessResult = 'ready'
  mockState.readlineQueue.push('github', 'https://github.com', 'octocat')
  mockState.spawnHandler = () => ({ status: 0, stdout: '{}' })
  await assert.rejects(
    () => main({ argv: ['--account', 'my', '--bind-otp'] }),
    /1Password returned an invalid selection list\./u,
  )

  // 7. Ambiguous or missing account match
  for (const accounts of [
    [],
    [
      { accountUuid: 'a1', shorthand: 'my' },
      { accountUuid: 'a2', shorthand: 'my' },
    ],
    [{ shorthand: 'my' }],
  ]) {
    resetMocks()
    mockState.readinessResult = 'ready'
    queueOtpSetupDefaults({ accounts })
    await assert.rejects(
      () => main({ argv: ['--account', 'my', '--bind-otp'] }),
      /1Password account did not resolve uniquely\./u,
    )
  }

  // 8. Empty vault list & out-of-range vault choice
  resetMocks()
  mockState.readinessResult = 'ready'
  queueOtpSetupDefaults({ vaults: [] })
  await assert.rejects(
    () => main({ argv: ['--account', 'my', '--bind-otp'] }),
    /1Password has no vault to select\./u,
  )

  resetMocks()
  mockState.readinessResult = 'ready'
  queueOtpSetupDefaults({
    prompts: ['github', 'https://github.com', 'octocat', '9'],
  })
  await assert.rejects(
    () => main({ argv: ['--account', 'my', '--bind-otp'] }),
    /Select one listed vault\./u,
  )

  // 9. Item get returns array -> invalid item metadata
  resetMocks()
  mockState.readinessResult = 'ready'
  queueOtpSetupDefaults({ itemDetail: [] })
  await assert.rejects(
    () => main({ argv: ['--account', 'my', '--bind-otp'] }),
    /selected 1Password item metadata is invalid\./u,
  )

  // 10. Item identity mismatch (missing fields array, wrong user, or missing/wrong urls)
  for (const itemDetail of [
    { urls: [{ href: 'https://github.com' }] },
    {
      fields: [{ purpose: 'USERNAME', value: 'other' }],
      urls: [{ href: 'https://github.com' }],
    },
    {
      fields: [{ purpose: 'USERNAME', value: 'octocat' }],
      urls: 'not-an-array',
    },
    {
      fields: [{ purpose: 'USERNAME', value: 'octocat' }],
      urls: [{ href: 'https://example.com' }],
    },
  ]) {
    resetMocks()
    mockState.readinessResult = 'ready'
    queueOtpSetupDefaults({ itemDetail })
    await assert.rejects(
      () => main({ argv: ['--account', 'my', '--bind-otp'] }),
      /username or website does not match the provider identity\./u,
    )
  }

  // 11. Zero or multiple OTP fields, or OTP field missing id
  for (const fields of [
    [{ id: 'u', purpose: 'USERNAME', value: 'octocat' }],
    [
      { id: 'u', purpose: 'USERNAME', value: 'octocat' },
      { id: 'o1', type: 'OTP' },
      { id: 'o2', type: 'TOTP' },
    ],
  ]) {
    resetMocks()
    mockState.readinessResult = 'ready'
    queueOtpSetupDefaults({
      itemDetail: { fields, urls: [{ href: 'https://github.com' }] },
    })
    await assert.rejects(
      () => main({ argv: ['--account', 'my', '--bind-otp'] }),
      /must contain exactly one OTP field\./u,
    )
  }

  resetMocks()
  mockState.readinessResult = 'ready'
  queueOtpSetupDefaults({
    itemDetail: {
      fields: [
        { id: 'u', purpose: 'USERNAME', value: 'octocat' },
        { type: 'OTP' },
      ],
      urls: [{ href: 'https://github.com' }],
    },
  })
  await assert.rejects(
    () => main({ argv: ['--account', 'my', '--bind-otp'] }),
    /selected OTP field has no stable identifier\./u,
  )
})

test('CLI entrypoint executes --describe and main via runMain', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-op-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const scriptPath = fileURLToPath(
    new URL(
      '../../../../.vowen/scripts/setup/one-password.mts',
      import.meta.url,
    ),
  )
  const readinessMock = path.join(dir, 'mock-readiness.mjs')
  const preload = path.join(dir, 'preload.mjs')

  writeFileSync(
    readinessMock,
    `export async function probeOnePasswordReadiness() { return 'ready' }\n`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (
      ctx.parentURL?.endsWith('/one-password.mts') &&
      specifier === '../auth/one-password/readiness.mts'
    ) {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(readinessMock).href)} }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const describeRun = spawnSync(
    process.execPath,
    ['--import', preload, scriptPath, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  assert.match(describeRun.stdout, /1Password desktop app/u)

  const okRun = spawnSync(
    process.execPath,
    ['--import', preload, scriptPath, '--account', 'acct-cli'],
    { encoding: 'utf8' },
  )
  assert.equal(okRun.status, 0, okRun.stderr)
})
