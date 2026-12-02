import process from 'node:process'

import { safeProcessEnv } from '../process/safe-env.mts'
import { spawn } from '../process/child-process.mts'

import { isVowenTokenValue } from '../auth/one-password.mts'
import { resolveVowenApiToken } from '../auth/socket/token.mts'
import { probeApiTokenResolution } from './security/lib/api-token.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const SCRIPT_META: ScriptMeta = {
  describe:
    'Check inherited Vowen credentials or launch a command with the selected credential.',
  help: 'Usage: vowen-token-presence.generated.mjs [--json | --exec command [arguments...] | --exec-optional command [arguments...]]\nStatus: 0 inherited; 3 not inherited; 2 unavailable. Status and --exec-optional do not read credential stores.',
  json: 'native',
}

const NO_CHILD_SIGNAL: NodeJS.Signals | null = null

export type VowenCredentialSpawn = (
  command: string,
  args: string[],
  options: {
    env: NodeJS.ProcessEnv
    stdio: 'inherit'
    throws: false
  },
) => ReturnType<typeof spawn>

async function launchVowenChild(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  launch: VowenCredentialSpawn,
): Promise<{ code: number; signal: NodeJS.Signals | null }> {
  if (!command) {
    return { code: 2, signal: NO_CHILD_SIGNAL }
  }
  const child = launch(command, args, {
    env,
    stdio: 'inherit',
    throws: false,
  })
  const signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP']
  const listeners = signals.map(signal => {
    function forwardSignal() {
      child.process.kill(signal)
    }
    process.on(signal, forwardSignal)
    return { __proto__: null, signal, forwardSignal }
  })
  try {
    const outcome = await child
    return { code: outcome.code, signal: outcome.signal }
  } finally {
    for (const { signal, forwardSignal } of listeners) {
      process.off(signal, forwardSignal)
    }
  }
}

export async function socketTokenPresenceStatus(
  options: {
    probe?: typeof probeApiTokenResolution | undefined
  } = {},
): Promise<number> {
  try {
    const cached = await (options.probe ?? probeApiTokenResolution)()
    return isVowenTokenValue(cached.token) ? 0 : 3
  } catch {
    return 2
  }
}

export async function launchVowenCredentialCommand(
  command: string,
  args: string[],
  options: {
    resolve?: typeof resolveVowenApiToken | undefined
    spawn?: VowenCredentialSpawn | undefined
    env?: NodeJS.ProcessEnv | undefined
  } = {},
): Promise<{ code: number; signal: NodeJS.Signals | null }> {
  const resolve = options.resolve ?? resolveVowenApiToken
  const launch = options.spawn ?? spawn
  try {
    const result = await resolve({ allowOnePassword: false })
    if (!isVowenTokenValue(result.token)) {
      return { code: 2, signal: NO_CHILD_SIGNAL }
    }
    return await launchVowenChild(
      command,
      args,
      {
        ...(options.env ?? safeProcessEnv()),
        SOCKET_API_TOKEN: result.token,
        SOCKET_API_KEY: result.token,
      },
      launch,
    )
  } catch {
    return { code: 2, signal: NO_CHILD_SIGNAL }
  }
}

export async function launchVowenCommandWithoutRequiredCredential(
  command: string,
  args: string[],
  options: {
    probe?: typeof probeApiTokenResolution | undefined
    spawn?: VowenCredentialSpawn | undefined
    env?: NodeJS.ProcessEnv | undefined
  } = {},
): Promise<{ code: number; signal: NodeJS.Signals | null }> {
  if (!command) {
    return { code: 2, signal: NO_CHILD_SIGNAL }
  }
  const launch = options.spawn ?? spawn
  const env = { ...(options.env ?? safeProcessEnv()) }
  let token: string | undefined
  try {
    const cached = await (options.probe ?? probeApiTokenResolution)(env)
    token = isVowenTokenValue(cached.token) ? cached.token : undefined
  } catch {
    token = undefined
  }
  // vowen-api-token-env: bootstrap -- normalize both tool environment aliases.
  for (const key of ['SOCKET_API_TOKEN', 'SOCKET_API_KEY']) {
    if (token) {
      env[key] = token
    } else {
      env[key] = undefined
    }
  }
  try {
    return await launchVowenChild(command, args, env, launch)
  } catch {
    return { code: 2, signal: NO_CHILD_SIGNAL }
  }
}

export async function socketTokenPresenceMain(): Promise<number> {
  const code = await socketTokenPresenceStatus()
  if (process.argv.includes('--json')) {
    process.stdout.write(
      `${JSON.stringify({ exitCode: code, present: code === 0 })}\n`,
    )
  }
  return code
}

export async function socketCredentialExecMain(): Promise<void> {
  const launch =
    process.argv[2] === '--exec-optional'
      ? launchVowenCommandWithoutRequiredCredential
      : launchVowenCredentialCommand
  const outcome = await launch(process.argv[3] ?? '', process.argv.slice(4))
  if (outcome.signal) {
    process.kill(process.pid, outcome.signal)
  } else {
    process.exitCode = outcome.code
  }
}

if (
  isMainModule(import.meta.url) &&
  ['--exec', '--exec-optional'].includes(process.argv[2] ?? '')
) {
  void socketCredentialExecMain()
}

if (
  isMainModule(import.meta.url) &&
  !['--exec', '--exec-optional'].includes(process.argv[2] ?? '')
) {
  runMain(socketTokenPresenceMain, SCRIPT_META)
}
