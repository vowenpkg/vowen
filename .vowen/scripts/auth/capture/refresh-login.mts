#!/usr/bin/env node
/**
 * @file Capture a native login, opening browser login when needed.
 */

import process from 'node:process'

import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import { getScriptLogger } from '../../process/script-output.mts'
import { captureFromGh } from './gh-keyring.mts'

import type { ScriptMeta } from '../../process/main/run.mts'

export const SCRIPT_META: ScriptMeta = {
  describe: 'capture a native gh login and verify vowen Keychain storage',
  help: 'Usage: node capture/refresh-login.mts\nReuses the native github.com login or opens browser login when unavailable, then validates and captures it. Prints metadata only.',
  json: 'result',
}

async function main(): Promise<void> {
  const outcome = await captureFromGh()
  getScriptLogger().log(JSON.stringify(outcome))
  if (!outcome.stored) {
    process.exitCode = 1
  }
}

if (isMainModule(import.meta.url)) {
  runMain(main, SCRIPT_META)
}
