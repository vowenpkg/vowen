import { safeProcessEnv } from '../process/safe-env.mts'
import { spawn } from '../process/child-process.mts'

import { LOCAL_CI_PASSTHROUGH_ENV } from '../ci/local/credential-contract.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { getScriptArgs, scriptStdio } from '../process/script-output.mts'
import { readFnoxCredential } from './fnox-store.mts'
import { currentLocalPrincipal } from './identity.mts'
import { readCredentialProfile } from './profile.mts'
import { credentialRequests } from './request.mts'

import type { ScriptMeta } from '../process/main/run.mts'
import type { ScriptResult } from '../process/script-result.mts'
import type { CredentialLocalPrincipal, CredentialProfile } from './types.mts'

const CHILD_ENVIRONMENT = [
  ...LOCAL_CI_PASSTHROUGH_ENV,
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
] as const

export interface CredentialRunDependencies {
  readonly environment: Readonly<Record<string, string | undefined>>
  readonly profile: () => Promise<CredentialProfile | undefined>
  readonly principal: () => CredentialLocalPrincipal
  readonly read: typeof readFnoxCredential
  readonly launch: (
    command: string,
    args: string[],
    env: NodeJS.ProcessEnv,
  ) => Promise<number>
}

export async function runWithCredentials(
  argv: readonly string[],
  dependencies: CredentialRunDependencies,
): Promise<ScriptResult> {
  const commandStart = argv.indexOf('--exec')
  const command = argv.slice(commandStart + 1)
  if (commandStart < 1 || command.length === 0 || command[0]!.startsWith('-')) {
    throw new Error(
      'Credential command is incomplete. Where: credentials. Saw no definitions or executable after --exec; wanted credential definitions and one child command. Fix: pass credentials before --exec, then the command and its arguments.',
    )
  }
  const profile = await dependencies.profile()
  if (!profile) {
    throw new Error(
      'Credential profile is missing. Where: credentials. Saw no local setup; wanted selected bindings. Fix: run setup:credentials first.',
    )
  }
  const requests = credentialRequests(
    argv.slice(0, commandStart),
    profile,
    dependencies.principal(),
  )
  const env: NodeJS.ProcessEnv = Object.create(null)
  for (const name of CHILD_ENVIRONMENT) {
    const value = dependencies.environment[name]
    if (value !== undefined) env[name] = value
  }
  for (const request of requests) {
    const value =
      dependencies.environment[request.environment] ??
      (request.record.binding.storage === 'fnox'
        ? dependencies.read(request.record.bindingId)
        : undefined)
    if (!value) {
      throw new Error(
        `Credential is unavailable. Where: ${request.environment}. Saw no selected secret in Fnox or the environment. Fix: run setup:credentials and store the selected value with Fnox.`,
      )
    }
    env[request.environment] = value
  }
  const exitCode = await dependencies.launch(command[0]!, command.slice(1), env)
  return { exitCode, data: { requested: requests.length } }
}

export async function runCredentialCommand(
  argv: readonly string[],
): Promise<ScriptResult> {
  return await runWithCredentials(argv, {
    environment: safeProcessEnv() ?? {},
    launch: async (command, args, env) => {
      const result = await spawn(command, args, {
        cwd: REPO_ROOT,
        env,
        shell: false,
        stdio: scriptStdio('inherit'),
        throws: false,
      })
      return result.code ?? 1
    },
    principal: currentLocalPrincipal,
    profile: readCredentialProfile,
    read: readFnoxCredential,
  })
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'Run one attended command with explicitly selected local credentials.',
  help: 'Usage: pnpm run credentials <definition...> --exec <command> [args...]\nFnox provides selected credentials to the child process environment.',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => runCredentialCommand(getScriptArgs()), SCRIPT_META)
}
