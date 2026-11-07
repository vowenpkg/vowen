import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { safeProcessEnv } from '@fleet/lib-stable/env/rewire'
import { spawn } from '@fleet/lib-stable/process/spawn/child'

import { isKeelTokenValue } from '../auth/one-password.mts'
import { resolveKeelApiToken } from '../auth/vowen/token.mts'
import { probeApiTokenResolution } from './security/lib/api-token.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const SCRIPT_META: ScriptMeta = {
  describe:
    'Check inherited Keel credentials or launch a command with the selected credential.',
  help: 'Usage: keel-token-presence.generated.mjs [--json | --exec command [arguments...] | --exec-optional command [arguments...]]\nStatus: 0 inherited; 3 not inherited; 2 unavailable. Status and --exec-optional do not read credential stores. The exact pnpm run setup:security command can start its MTS bootstrap without SFW when no token is inherited.',
  json: 'native',
}

const NO_CHILD_SIGNAL: NodeJS.Signals | null = null

function executableName(command: string): string {
  return path
    .basename(command)
    .replace(/\.(?:cjs|cmd|exe)$/iu, '')
    .toLowerCase()
}

export type KeelCredentialSpawn = (
  command: string,
  args: string[],
  options: {
    env: NodeJS.ProcessEnv
    stdio: 'inherit'
    throws: false
  },
) => ReturnType<typeof spawn>

async function launchKeelChild(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  launch: KeelCredentialSpawn,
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

export function resolveKeelBootstrap(
  command: string,
  args: readonly string[],
  options: {
    root?: string | undefined
    interactive?: boolean | undefined
  } = {},
): { command: string; args: string[] } | undefined {
  if (
    executableName(command) !== 'sfw' ||
    !isInteractive(options.interactive)
  ) {
    return undefined
  }
  const scriptArgs = securitySetupScriptArguments(args)
  if (!scriptArgs) {
    return undefined
  }
  const environment = safeProcessEnv()
  const root =
    options.root ?? environment?.['INIT_CWD'] ?? environment?.['PWD'] ?? '.'
  if (!hasCanonicalSecuritySetup(root)) {
    return undefined
  }
  const setupScriptPath = path.join(
    root,
    'scripts',
    'keel',
    'setup',
    'security',
    'run.mts',
  )
  if (!existsSync(setupScriptPath)) {
    return undefined
  }
  return {
    command: process.execPath,
    args: ['--experimental-strip-types', setupScriptPath, ...scriptArgs],
  }
}

function isInteractive(value: boolean | undefined): boolean {
  return value ?? Boolean(process.stdin.isTTY && process.stdout.isTTY)
}

function securitySetupScriptArguments(
  args: readonly string[],
): string[] | undefined {
  const [packageManager, operation, script, ...scriptArgs] = args
  if (
    !packageManager ||
    executableName(packageManager) !== 'pnpm' ||
    operation !== 'run' ||
    script !== 'setup:security'
  ) {
    return undefined
  }
  return scriptArgs
}

function hasCanonicalSecuritySetup(root: string): boolean {
  const packageJsonPath = path.join(root, 'package.json')
  if (!existsSync(packageJsonPath)) {
    return false
  }
  try {
    const packageJson: unknown = JSON.parse(
      readFileSync(packageJsonPath, 'utf8'),
    )
    if (
      packageJson === null ||
      typeof packageJson !== 'object' ||
      !('scripts' in packageJson) ||
      packageJson.scripts === null ||
      typeof packageJson.scripts !== 'object' ||
      !('setup:security' in packageJson.scripts) ||
      packageJson.scripts['setup:security'] !==
        'node scripts/vowen/setup/security/run.mts'
    ) {
      return false
    }
    return true
  } catch {
    return false
  }
}

export async function socketTokenPresenceStatus(
  options: {
    probe?: typeof probeApiTokenResolution | undefined
  } = {},
): Promise<number> {
  try {
    const cached = await (options.probe ?? probeApiTokenResolution)()
    return isKeelTokenValue(cached.token) ? 0 : 3
  } catch {
    return 2
  }
}

export async function launchKeelCredentialCommand(
  command: string,
  args: string[],
  options: {
    resolve?: typeof resolveKeelApiToken | undefined
    spawn?: KeelCredentialSpawn | undefined
    env?: NodeJS.ProcessEnv | undefined
  } = {},
): Promise<{ code: number; signal: NodeJS.Signals | null }> {
  const resolve = options.resolve ?? resolveKeelApiToken
  const launch = options.spawn ?? spawn
  try {
    const result = await resolve({ allowOnePassword: false })
    if (!isKeelTokenValue(result.token)) {
      return { code: 2, signal: NO_CHILD_SIGNAL }
    }
    return await launchKeelChild(
      command,
      args,
      {
        ...(options.env ?? safeProcessEnv()),
        KEEL_API_TOKEN: result.token,
        KEEL_API_KEY: result.token,
      },
      launch,
    )
  } catch {
    return { code: 2, signal: NO_CHILD_SIGNAL }
  }
}

export async function launchKeelCommandWithoutRequiredCredential(
  command: string,
  args: string[],
  options: {
    probe?: typeof probeApiTokenResolution | undefined
    bootstrap?: typeof resolveKeelBootstrap | undefined
    spawn?: KeelCredentialSpawn | undefined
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
    token = isKeelTokenValue(cached.token) ? cached.token : undefined
  } catch {
    token = undefined
  }
  // keel-api-token-env: bootstrap -- normalize both tool environment aliases.
  for (const key of ['KEEL_API_TOKEN', 'KEEL_API_KEY']) {
    if (token) {
      env[key] = token
    } else {
      env[key] = undefined
    }
  }
  try {
    const bootstrap = token
      ? undefined
      : (options.bootstrap ?? resolveKeelBootstrap)(command, args)
    if (bootstrap) {
      const bootstrapEnvironment = { ...env }
      delete bootstrapEnvironment['KEEL_SHIM_ACTIVE_PNPM']
      return await launchKeelChild(
        bootstrap.command,
        bootstrap.args,
        bootstrapEnvironment,
        launch,
      )
    }
    return await launchKeelChild(command, args, env, launch)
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
      ? launchKeelCommandWithoutRequiredCredential
      : launchKeelCredentialCommand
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
