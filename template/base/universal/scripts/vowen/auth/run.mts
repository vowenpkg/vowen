import { safeProcessEnv } from '@fleet/lib-stable/env/rewire'
import { spawn } from '@fleet/lib-stable/process/spawn/child'

import { resolveSockeyeExecutable } from '../ci/local/credentials.mts'
import { LOCAL_CI_PASSTHROUGH_ENV } from '../ci/local/credential-contract.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { getScriptArgs, scriptStdio } from '../process/script-output.mts'
import { currentLocalPrincipal } from './identity.mts'
import { readCredentialProfile } from './profile.mts'
import { credentialBrokerArguments, credentialRequests } from './request.mts'

import type { ScriptMeta } from '../process/main/run.mts'
import type { ScriptResult } from '../process/script-result.mts'
import type { CredentialLocalPrincipal, CredentialProfile } from './types.mts'

export interface CredentialRunDependencies {
  readonly environment: Readonly<Record<string, string | undefined>>
  readonly root: string
  readonly profile: () => Promise<CredentialProfile | undefined>
  readonly principal: () => CredentialLocalPrincipal
  readonly executable: typeof resolveSockeyeExecutable
  readonly launch: (command: string, args: string[]) => Promise<number>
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
  const args = ['run', ...credentialBrokerArguments(requests)]
  for (const name of LOCAL_CI_PASSTHROUGH_ENV) {
    if (dependencies.environment[name] !== undefined) {
      args.push('--pass-env', name)
    }
  }
  args.push('--cwd', dependencies.root, '--', ...command)
  const executable = dependencies.executable(
    dependencies.root,
    dependencies.environment,
  )
  const exitCode = await dependencies.launch(executable, args)
  return { exitCode, data: { requested: requests.length } }
}

export async function runCredentialCommand(
  argv: readonly string[],
): Promise<ScriptResult> {
  return await runWithCredentials(argv, {
    environment: safeProcessEnv() ?? {},
    executable: resolveSockeyeExecutable,
    async launch(command, args) {
      const result = await spawn(command, args, {
        stdio: scriptStdio('inherit'),
      })
      return result.code ?? 1
    },
    principal: currentLocalPrincipal,
    profile: readCredentialProfile,
    root: REPO_ROOT,
  })
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'Run one attended command with explicitly selected local credentials.',
  help: 'Usage: pnpm run credentials <definition...> --exec <command> [args...]\nSockeye authorizes the exact command and binding selection. Values never appear in arguments.',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => runCredentialCommand(getScriptArgs()), SCRIPT_META)
}
