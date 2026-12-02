#!/usr/bin/env node
/**
 * @file Capture the osxkeychain GitHub credential (the 1Password login) into
 *   the vowen gh-token slot. See docs/vowen/agents.md/gh-token-hygiene.md.
 */

import process from 'node:process'

import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import { getScriptLogger } from '../../process/script-output.mts'
import { storeCaptured } from './gh-keyring.mts'
import { readOsxKeychainGithubCredential } from './keychain-sources.mts'

import type { ScriptMeta } from '../../process/main/run.mts'
import type { CaptureOutcome } from './gh-keyring.mts'

export const SCRIPT_META: ScriptMeta = {
  describe: 'capture the osxkeychain GitHub credential into the vowen slot',
  help: 'Usage: node capture/osxkeychain.mts\nForces the osxkeychain helper past the per-host gh override, reads the github.com credential, and stores it. Prints { stored, length } only.',
  json: 'result',
}

export async function captureFromOsxKeychain(): Promise<CaptureOutcome> {
  try {
    return await storeCaptured(await readOsxKeychainGithubCredential())
  } catch {
    return {
      stored: false,
      reason: 'osxkeychain credential unavailable',
      stage: 'candidate',
    }
  }
}

async function main(): Promise<void> {
  const outcome = await captureFromOsxKeychain()
  getScriptLogger().log(JSON.stringify(outcome))
  if (!outcome.stored) {
    process.exitCode = 1
  }
}

if (isMainModule(import.meta.url)) {
  runMain(main, SCRIPT_META)
}
