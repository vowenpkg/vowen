#!/usr/bin/env node
/**
 * @file The operator-facing view of the Anthropic key the balancer route uses.
 *   There is no `apiKeyHelper`: Claude Code spawns that runner with neither env
 *   nor cwd, so it could never read `AI_BALANCER_ENABLED`, and a helper that
 *   returns nothing renders as "apiKeyHelper failed: did not return a value" on
 *   every launch. The key now reaches a session through `CLAUDE_ENV_FILE`,
 *   written by the `ai-balancer-proxy-start` SessionStart hook, which DOES
 *   receive the env and so can gate on the flag.
 *   This module is the diagnostic beside that path: `--status` reports which
 *   sources hold a key without naming one, and a bare run prints the resolved
 *   key for an operator piping it somewhere deliberately.
 *   Usage: node .vowen/scripts/ai/balancer/anthropic/key-command.mts [--status]
 */

import type { ScriptResult } from '../../../process/script-result.mts'
import process from 'node:process'

import { getScriptLogger } from '../../../process/script-output.mts'

import {
  anthropicKeySources,
  resolveAnthropicApiKey,
} from '../../anthropic-key.mts'
import { isMainModule } from '../../../process/is-main-module.mts'
import { opencodeAuthPath } from '../../opencode/auth.mts'
import { runMain } from '../../../process/main/run.mts'

import type { ScriptMeta } from '../../../process/main/run.mts'

const logger = getScriptLogger()

/**
 * Report which sources hold a key, naming no key.
 */
export async function statusLines(): Promise<readonly string[]> {
  const sources = await anthropicKeySources()
  if (sources.length === 0) {
    return [
      'No Anthropic API key found.',
      `  Where: ANTHROPIC_API_KEY, the vowen keychain slot, and ${opencodeAuthPath()}.`,
      '  Saw:   no source holding a value shaped like sk-ant-…; wanted one.',
      '  Fix:   run `opencode auth login` and pick Anthropic, or export ANTHROPIC_API_KEY.',
    ]
  }
  return [
    `Anthropic API key available from: ${sources.join(', ')}.`,
    `  The helper will use ${sources[0]!}, the highest-priority source holding one.`,
  ]
}

export async function main(): Promise<number | ScriptResult> {
  const argv = process.argv.slice(2)

  if (argv.includes('--status')) {
    const lines = await statusLines()
    for (let i = 0, { length } = lines; i < length; i += 1) {
      logger.error(lines[i]!)
    }
    return (await anthropicKeySources()).length > 0 ? 0 : 1
  }

  const resolved = await resolveAnthropicApiKey()
  if (resolved === undefined) {
    // Nothing on stdout: Claude Code treats whatever it gets as the key, so an
    // error message here would be sent as a credential. The diagnosis goes to
    // stderr, where the client shows it and no request carries it.
    const lines = await statusLines()
    for (let i = 0, { length } = lines; i < length; i += 1) {
      logger.error(lines[i]!)
    }
    return 1
  }
  // The key, alone, no newline decoration beyond the one write. This is the
  // only place in the vowen that prints a credential, and it is the documented
  // contract of the setting that runs it.
  if (argv.includes('--json')) {
    return { exitCode: 0, data: { available: true, source: resolved.source } }
  }
  process.stdout.write(resolved.key)
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'reports the Anthropic key the balancer route would use, so an operator can see which source answers',
  help: `Usage: node .vowen/scripts/ai/balancer/anthropic/key-command.mts [flags]

  (no flags)  print the resolved API key on stdout, and nothing else
  --json      report availability and source without printing the key
  --status    report which sources hold a key, naming no key, on stderr

The vowen wires NO \`apiKeyHelper\`. Claude Code spawns that runner with
neither env nor cwd, so it could never read AI_BALANCER_ENABLED, and a helper
returning nothing renders as "apiKeyHelper failed: did not return a value" on
every launch.

The balancer route instead exports ANTHROPIC_API_KEY into CLAUDE_ENV_FILE from
the ai-balancer-proxy-start SessionStart hook, which DOES receive the env. With
the flag off nothing is exported, so the claude.ai login is the default and
needs no undo.

Sources are tried in order: ANTHROPIC_API_KEY, the vowen's keychain slot, then
the key OpenCode stored at its own login. A value that is not shaped like an
Anthropic key is skipped rather than returned, so a stale OAuth token cannot
shadow a good key.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
