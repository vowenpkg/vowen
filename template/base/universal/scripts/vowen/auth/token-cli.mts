#!/usr/bin/env node
/**
 * @file Credential metadata reads only inherited environment values. Explicit
 *   execution can resolve stored credentials and inject them into one child.
 */

import {
  findApiToken,
  probeApiTokenResolution,
} from '../setup/security/lib/api-token.mts'
import { safeProcessEnv } from '@fleet/lib-stable/env/rewire'
import process from 'node:process'
import { scriptStdio } from '../process/script-output.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { getScriptLogger } from '../process/script-output.mts'
import { spawn } from '@fleet/lib-stable/process/spawn/child'
import { isWin32 } from '@fleet/lib-stable/constants/platform'
import { REPO_ROOT } from '../paths.mts'
import { secretResolversFromSetting } from './resolvers.mts'

import type { ScriptMeta } from '../process/main/run.mts'
import type { ScriptResult } from '../process/script-result.mts'

export const SCRIPT_META: ScriptMeta = {
  commandBoundary: '--exec',
  describe:
    'resolve the Keel API token; print metadata or run a command with it injected',
  help: `Usage: pnpm run credentials:token [--json]
       pnpm run credentials:token [--json] --exec <command> [args…]

Without a command, checks only inherited environment values and prints
{ source, length } metadata — never the token or a credential prompt.
With \`--exec <command>\`, resolves the token and runs <command> with
KEEL_API_TOKEN and KEEL_API_KEY in its environment.
Use one \`--exec <shell>\` per work session; run related commands inside that
child shell to reuse its credentials. Closing it ends the in-memory session.
Flags before --exec control this wrapper. Arguments after --exec belong to the child.`,
  json: 'result',
}

export async function main(
  options?: { readonly argv?: readonly string[] | undefined } | undefined,
): Promise<ScriptResult> {
  const { argv } = {
    __proto__: null,
    ...options,
  } as { argv?: readonly string[] | undefined }
  const supplied = [...(argv ?? process.argv.slice(2))]
  const boundary = supplied.indexOf('--exec')
  const wrapperArgs = boundary < 0 ? supplied : supplied.slice(0, boundary)
  const args = boundary < 0 ? [] : supplied.slice(boundary + 1)
  if (
    wrapperArgs.some(argument => argument !== '--json') ||
    (boundary >= 0 && (args.length === 0 || args[0]!.startsWith('-')))
  ) {
    throw new Error(
      'Credential command is invalid. Where: credentials:token arguments. Saw: unsupported wrapper option or missing executable. Fix: use credentials:token [--json] --exec <command> [args].',
    )
  }
  if (args.length > 0) {
    const lookup = await findApiToken({
      secretResolvers: await secretResolversFromSetting(REPO_ROOT),
    })
    if (!lookup.token) {
      throw new Error(
        'Credential resolution failed. Where: credentials:token. Saw: no token discovered from the environment, the managed keychain, or 1Password. Fix: refresh the 1Password item tagged keel-api-token, or export KEEL_API_TOKEN.',
      )
    }
    const result = await spawn(args[0]!, args.slice(1), {
      cwd: REPO_ROOT,
      env: {
        ...safeProcessEnv(),
        KEEL_API_TOKEN: lookup.token,
        KEEL_API_KEY: lookup.token,
      },
      shell: isWin32(),
      stdio: scriptStdio('inherit', { argv: wrapperArgs }),
      throws: false,
    })
    process.exitCode = result.code ?? 1
    return { exitCode: Number(process.exitCode) }
  }
  const lookup = await probeApiTokenResolution()
  const data = {
    source: lookup.source ?? undefined,
    length: lookup.token?.length ?? 0,
  }
  if (!wrapperArgs.includes('--json')) {
    getScriptLogger({ argv: wrapperArgs }).log(JSON.stringify(data))
  }
  return { exitCode: 0, data }
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
