#!/usr/bin/env node
/**
 * @file Provider login for the balancer. Vendor browser flows own their tokens
 *   and refresh; API keys use the same keychain slots the balancer reads.
 */
import { getScriptArgs } from '../../process/script-output.mts'
import { spawn } from '@fleet/lib-stable/process/spawn/child'
import { getScriptLogger } from '../../process/script-output.mts'

import process from 'node:process'
import { createInterface } from 'node:readline'
import { Writable } from 'node:stream'
import { parseArgs } from 'node:util'

import {
  CREDENTIAL_SLOTS,
  storeCredentialCommand,
} from '../provider-credentials.mts'
import type { CredentialName } from '../provider-credentials.mts'
import { writeManagedCatalogCredential } from '../../auth/resolve.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import { authorizeCopilot } from '../copilot-login.mts'
import { resolveManagedAiClient } from '../../setup/ai-client-tools.mts'
import {
  advanceFireworksAuthorization,
  authorizeFireworks,
} from '../fireworks-login.mts'
import { saveFireworksCredential } from '../fireworks-store.mts'
import { withBrowserAuthNavigation } from '../browser/auth-navigation.mts'
import { enterDeviceCodeInBrowser } from '../../registry/gh-device-code.mts'
import { verifyTypeSafeProviderApiKey } from './typesafe-client.mts'
import { resolveLoginMethod } from './login-method.mts'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'

const logger = getScriptLogger()

export interface LoginProvider {
  readonly id: string
  readonly label: string
  readonly methods: readonly string[]
  readonly slot?: CredentialName | undefined
}

export const LOGIN_PROVIDERS: readonly LoginProvider[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    methods: ['chatgpt-browser', 'chatgpt-headless', 'key'],
  },
  {
    id: 'github-copilot',
    label: 'GitHub Copilot',
    methods: ['device'],
    slot: 'githubCopilotToken',
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    methods: ['key'],
    slot: 'anthropicApiKey',
  },
  {
    id: 'fireworks-ai',
    label: 'Fireworks AI',
    methods: ['browser', 'key'],
    slot: 'fireworksApiKey',
  },
  {
    id: 'synthetic',
    label: 'Synthetic',
    methods: ['key'],
    slot: 'syntheticApiKey',
  },
  {
    id: 'typesafe',
    label: 'TypeSafe',
    methods: ['key'],
    slot: 'typesafeApiKey',
  },
  {
    id: 'opencode',
    label: 'OpenCode Zen',
    methods: ['key'],
    slot: 'opencodeZenApiKey',
  },
  {
    id: 'opencode-go',
    label: 'OpenCode Go',
    methods: ['key'],
    slot: 'opencodeGoApiKey',
  },
]

export interface LoginRequest {
  readonly provider: LoginProvider
  readonly method: string
  readonly stdin: boolean
}

export function parseLoginArgs(
  argv: readonly string[],
): LoginRequest | undefined {
  if (argv.length === 0 || (argv.length === 1 && argv[0] === 'list')) {
    return undefined
  }
  const args = [...argv]
  if (args[0] === 'login') {
    args.shift()
  }
  if (args.length === 0) {
    return undefined
  }
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      method: { type: 'string' },
      stdin: { type: 'boolean', default: false },
    },
  })
  if (positionals.length !== 1) {
    throw new Error(
      'Expected one provider. API keys must not be passed in arguments.',
    )
  }
  const id = positionals[0]
  const provider = LOGIN_PROVIDERS.find(
    item => item.id === (id === 'fireworks' ? 'fireworks-ai' : id),
  )
  if (!provider) {
    throw new Error('Unknown provider. Run ai-balancer:auth list.')
  }
  const method = resolveLoginMethod(provider.methods, {
    requestedMethod: values.method,
  })
  const stdin = values.stdin
  if (stdin && method !== 'key') {
    throw new Error('--stdin requires --method key.')
  }
  if (stdin && provider.id === 'typesafe') {
    throw new Error('TypeSafe key enrollment requires hidden terminal input.')
  }
  return { provider, method, stdin }
}

/**
 * Select by provider/method ID or the displayed number. No secrets enter this
 * prompt.
 */
export async function promptLoginChoice(
  label: string,
  choices: readonly string[],
  options: { signal?: AbortSignal | undefined } = {},
): Promise<string> {
  const { signal } = { __proto__: null, ...options } as typeof options
  if (signal?.aborted) {
    throw new Error('Login cancelled.')
  }
  const rl = createInterface({
    input: process.stdin,
    output: process.stderr,
    terminal: true,
  })
  const cancel = () => rl.close()
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    for (const [index, choice] of choices.entries()) {
      logger.stderr.write(`  ${index + 1}. ${choice}\n`)
    }
    const answer = await new Promise<string>((resolve, reject) => {
      rl.once('close', () => reject(new Error('Login cancelled.')))
      rl.once('SIGINT', () => rl.close())
      rl.question(`${label}: `, resolve)
    })
    return choices[Number(answer.trim()) - 1] ?? answer.trim()
  } finally {
    signal?.removeEventListener('abort', cancel)
    rl.close()
  }
}

export async function selectLoginRequest(
  options: { choose?: typeof promptLoginChoice | undefined } = {},
): Promise<LoginRequest> {
  const { choose = promptLoginChoice } = {
    __proto__: null,
    ...options,
  } as typeof options
  const id = await choose(
    'Select provider',
    LOGIN_PROVIDERS.map(provider => provider.id),
  )
  const provider = LOGIN_PROVIDERS.find(item => item.id === id)
  if (!provider) {
    throw new Error('Unknown provider selection.')
  }
  const method = resolveLoginMethod(provider.methods)
  return { provider, method, stdin: false }
}

export function validateApiKey(value: string): string {
  const key = value.trim()
  // Whitespace and ASCII control bytes cannot occur inside an API key.
  if (!key || /\s|[\x00-\x1f\x7f]/u.test(key) || key.length > 16_384) {
    throw new Error('Expected one nonempty API key without whitespace.')
  }
  return key
}

export async function readLoginKey(stdin: boolean): Promise<string> {
  if (stdin) {
    if (process.stdin.isTTY) {
      throw new Error('--stdin requires piped input.')
    }
    let value = ''
    for await (const chunk of process.stdin) {
      value += String(chunk)
      if (value.length > 16_386) {
        throw new Error('API key input is too long.')
      }
    }
    return validateApiKey(value)
  }
  if (!process.stdin.isTTY) {
    throw new Error('Use --stdin to read an API key from a pipe.')
  }
  const muted = new Writable({
    write(chunk, encoding, callback) {
      void chunk
      void encoding
      callback()
    },
  })
  const rl = createInterface({
    input: process.stdin,
    output: muted,
    terminal: true,
  })
  logger.stderr.write('API key (hidden): ')
  try {
    return validateApiKey(
      await new Promise<string>((resolve, reject) => {
        rl.once('close', () => reject(new Error('Login cancelled.')))
        rl.once('SIGINT', () => rl.close())
        rl.question('', resolve)
      }),
    )
  } finally {
    rl.close()
    logger.stderr.write('\n')
  }
}

export async function runLoginCommand(
  command: string,
  args: readonly string[],
  options: { input?: string | undefined } = {},
): Promise<void> {
  const { input } = { __proto__: null, ...options } as typeof options
  const deviceAuth =
    command === 'codex' &&
    args.length === 2 &&
    args[0] === 'login' &&
    args[1] === '--device-auth'
  if (input === undefined && !deviceAuth) {
    throw new Error(
      `${command} browser login is unavailable. Where: native login command. Saw: no supported browser-suppression control; wanted shared browser navigation. Fix: use the device-auth or API-key login method.`,
    )
  }
  try {
    const child = spawn(resolveManagedAiClient(command) ?? command, args, {
      // Key-mode output is suppressed so a vendor error cannot echo the key.
      stdio: input === undefined ? 'inherit' : ['pipe', 'ignore', 'ignore'],
      throws: false,
    })
    const interrupt = () => child.process.kill('SIGINT')
    const terminate = () => child.process.kill('SIGTERM')
    process.once('SIGINT', interrupt)
    process.once('SIGTERM', terminate)
    let inputFailed = false
    try {
      if (input !== undefined) {
        child.process.stdin?.on('error', () => {
          inputFailed = true
        })
        child.process.stdin?.end(`${input}\n`)
      }
      const result = await child
      if (result.code !== 0 || inputFailed) {
        throw new Error('Vendor login failed.')
      }
    } finally {
      process.removeListener('SIGINT', interrupt)
      process.removeListener('SIGTERM', terminate)
    }
  } catch {
    // Vendor exceptions may carry stderr or arguments. Return only our message.
    throw new Error(
      `${command} login did not complete. Check installation and retry.`,
    )
  }
}

export interface LoginDependencies {
  readonly copilot?: typeof authorizeCopilot | undefined
  readonly enterCopilotDeviceCode?: typeof enterDeviceCodeInBrowser | undefined
  readonly fireworks?: typeof authorizeFireworks | undefined
  readonly saveFireworks?: typeof saveFireworksCredential | undefined
  readonly choose?: typeof promptLoginChoice | undefined
  readonly readKey: typeof readLoginKey
  readonly command: typeof runLoginCommand
  readonly store: (slot: CredentialName, key: string) => Promise<void>
  readonly verifyTypeSafe?: ((key: string) => Promise<void>) | undefined
}

export async function connectProvider(
  request: LoginRequest,
  deps: LoginDependencies,
): Promise<void> {
  const { provider, method } = request
  if (provider.id === 'github-copilot') {
    const controller = new AbortController()
    const cancel = () => controller.abort()
    process.once('SIGINT', cancel)
    process.once('SIGTERM', cancel)
    try {
      const credential = await (deps.copilot ?? authorizeCopilot)({
        signal: controller.signal,
        present: async ({ code, expiresAt }) => {
          const login = await (
            deps.enterCopilotDeviceCode ?? enterDeviceCodeInBrowser
          )(code, {
            deadline: expiresAt,
            signal: controller.signal,
          })
          if (!login) {
            throw new Error('GitHub device authorization did not complete.')
          }
        },
      })
      await deps.store('githubCopilotToken', JSON.stringify(credential))
    } finally {
      process.removeListener('SIGINT', cancel)
      process.removeListener('SIGTERM', cancel)
    }
    return
  }
  if (method === 'key') {
    const key = validateApiKey(await deps.readKey(request.stdin))
    if (provider.id === 'openai') {
      // codex-shim runs codex exec. Use its own store and refresh implementation.
      await deps.command('codex', ['login', '--with-api-key'], { input: key })
      return
    }
    if (!provider.slot) {
      throw new Error('Provider has no API key storage slot.')
    }
    if (provider.id === 'typesafe') {
      await (deps.verifyTypeSafe ?? verifyTypeSafeProviderApiKey)(key)
    }
    await deps.store(provider.slot, key)
    return
  }
  if (provider.id === 'openai') {
    await deps.command(
      'codex',
      method === 'chatgpt-headless' ? ['login', '--device-auth'] : ['login'],
    )
    return
  }
  const controller = new AbortController()
  const signal = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(300_000),
  ])
  const cancel = () => controller.abort()
  process.once('SIGINT', cancel)
  process.once('SIGTERM', cancel)
  try {
    const credential = await withBrowserAuthNavigation(
      'fireworks-login',
      async open =>
        await (deps.fireworks ?? authorizeFireworks)({
          signal,
          present: async url => {
            if (getEnvValue('SSH_CONNECTION') || getEnvValue('SSH_TTY')) {
              throw new Error(
                'Fireworks browser login requires the local shared browser. Run login locally or use --method key.',
              )
            }
            await open(url)
            logger.write(
              'Fireworks authorization opened in the shared browser.\n',
            )
          },
          chooseAccount: accounts => {
            if (!deps.choose && !process.stdin.isTTY) {
              throw new Error(
                'Multiple Fireworks accounts found. Retry browser login in an interactive terminal.',
              )
            }
            return (deps.choose ?? promptLoginChoice)(
              'Select Fireworks account',
              accounts,
              { signal },
            )
          },
        }),
      {
        authCommand: 'fireworks:auth login',
        onOpened: async task =>
          await advanceFireworksAuthorization(
            task,
            'https://fireworks.auth.us-west-2.amazoncognito.com',
          ),
      },
    )
    await (deps.saveFireworks ?? saveFireworksCredential)(credential)
  } finally {
    process.removeListener('SIGINT', cancel)
    process.removeListener('SIGTERM', cancel)
  }
}

export async function main(): Promise<number> {
  const args = getScriptArgs()
  let parsed: LoginRequest | undefined
  try {
    parsed = parseLoginArgs(args)
  } catch {
    // Invalid option text can contain a pasted key; never echo argv errors.
    throw new Error('Invalid login arguments. Run ai-balancer:auth --help.')
  }
  const request =
    parsed ??
    (process.stdin.isTTY && !args.includes('list')
      ? await selectLoginRequest()
      : undefined)
  if (!request) {
    for (let i = 0, { length } = LOGIN_PROVIDERS; i < length; i += 1) {
      const provider = LOGIN_PROVIDERS[i]!
      logger.write(`${provider.id}: ${provider.methods.join(', ')}\n`)
    }
    return 0
  }
  await connectProvider(request, {
    readKey: readLoginKey,
    command: runLoginCommand,
    store: async (name, key) => {
      try {
        await writeManagedCatalogCredential(
          CREDENTIAL_SLOTS[name].definitionId,
          key,
        )
      } catch (error) {
        if (
          error instanceof Error &&
          error.message.startsWith('Credential binding')
        ) {
          throw new Error(
            `Credential setup is required. Where: ${CREDENTIAL_SLOTS[name].definitionId}. Saw no selected managed Keychain binding. Fix: run ${storeCredentialCommand(name)} in a foreground terminal, select this credential's actual account and managed Keychain storage, then retry login.`,
          )
        }
        throw new Error(
          'Could not save the credential. Unlock or configure the OS credential store and retry.',
        )
      }
    },
  })
  logger.write(
    `${request.provider.label} login saved. Run pnpm run ai-balancer:refresh to reload a supervised balancer’s credentials. Restart an unmanaged balancer.\n`,
  )
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'connects balancer providers through vendor login or the OS credential store',
  help: `Usage: pnpm run ai-balancer:auth [list | [login] <provider> [--method <method>] [--stdin]]

With no arguments, select a provider interactively; noninteractive runs list methods.
Login defaults to browser OAuth, then device OAuth, then browser key provisioning, then API key entry.
OpenAI: chatgpt-browser, chatgpt-headless, key (Codex owns auth and refresh).
GitHub Copilot: device (GitHub.com).
Fireworks: browser (creates a keel API key), key. Anthropic, Synthetic, TypeSafe, OpenCode: key.
--stdin reads an API key from a pipe; otherwise input is hidden at the terminal. TypeSafe requires hidden input.
Login changes credentials only. Use the balancer launch commands to change client routing.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
