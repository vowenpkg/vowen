#!/usr/bin/env node
import process from 'node:process'

import { isMainModule } from './process/is-main-module.mts'
import { runMain } from './process/main/run.mts'
import { runWithNativeGhCredential } from './auth/gh/sockeye.mts'
import { runSockeyeSigningBootstrap } from './auth/gh/bootstrap-sockeye-signing.mts'
import { main as runGhAuth } from './gh/auth.mts'
import { loginToGitHub } from './auth/gh/login.mts'
import { logoutOfGitHub } from './auth/gh/logout.mts'

import type { ScriptMeta } from './process/main/run.mts'

export const SCRIPT_META: ScriptMeta = {
  describe: 'run GitHub CLI with the protected credential',
  help: 'Usage: pnpm gh <gh arguments>\nExample: pnpm gh pr list\nUse `pnpm gh login` or `pnpm gh logout` for authentication.',
  json: 'native',
  passthroughArgs: true,
}

export async function runGhCommand(args: readonly string[]) {
  if (args[0] === 'bootstrap:sockeye-signing') {
    return runSockeyeSigningBootstrap(args.slice(1))
  }
  return await runWithNativeGhCredential(['gh', ...args])
}

export async function main(): Promise<void> {
  const args = process.argv.slice(2)
  if (
    [
      'login',
      'logout',
      'status',
      'refresh',
      'scope:add',
      'scope:drop',
    ].includes(args[0] ?? '')
  ) {
    process.exitCode =
      args[0] === 'login'
        ? await loginToGitHub()
        : args[0] === 'logout'
          ? await logoutOfGitHub()
          : await runGhAuth(args)
    return
  }
  const { code } = await runGhCommand(args)
  process.exitCode = code
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
