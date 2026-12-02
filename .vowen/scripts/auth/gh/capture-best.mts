#!/usr/bin/env node
/**
 * @file Capture a GitHub credential with verified repository access and
 *   storage.
 */

import process from 'node:process'

import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import { getScriptLogger } from '../../process/script-output.mts'
import { captureFromGh } from '../capture/gh-keyring.mts'
import { captureFromOsxKeychain } from '../capture/osxkeychain.mts'

import type { ScriptMeta } from '../../process/main/run.mts'

export const SCRIPT_META: ScriptMeta = {
  describe: 'capture a verified GitHub credential into the vowen slot',
  help: 'Usage: node gh/capture-best.mts\nReads the native github.com login, opening browser login when unavailable, then tries osxkeychain. Validates repository access before storage and verifies Keychain readback. Prints metadata only.',
  json: 'result',
}

export type BestOutcome = {
  stored: boolean
  stage?: 'attention' | 'candidate' | 'storage' | undefined
  source?: string | undefined
  length?: number | undefined
  orgRepos?: boolean | undefined
  reason?: string | undefined
}

export async function captureBest(): Promise<BestOutcome> {
  const fromGh = await captureFromGh()
  if (fromGh.stored) {
    return { ...fromGh, source: 'gh-keyring', orgRepos: true }
  }
  if (fromGh.stage === 'attention' || fromGh.stage === 'storage') {
    return fromGh
  }
  const fromOsx = await captureFromOsxKeychain()
  return fromOsx.stored
    ? { ...fromOsx, source: 'osxkeychain', orgRepos: true }
    : {
        stored: false,
        reason: `gh: ${fromGh.reason}; osxkeychain: ${fromOsx.reason}`,
      }
}

async function main(): Promise<void> {
  const outcome = await captureBest()
  getScriptLogger().log(JSON.stringify(outcome))
  if (!outcome.stored) {
    process.exitCode = 1
  }
}

if (isMainModule(import.meta.url)) {
  runMain(main, SCRIPT_META)
}
