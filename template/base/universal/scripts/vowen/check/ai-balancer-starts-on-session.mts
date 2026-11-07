#!/usr/bin/env node
/*
 * @file The balancer must actually start, in the keel and in every member.
 *   The routing setup is a chain, and every link is silent when it breaks. A
 *   session points `ANTHROPIC_BASE_URL` at :7778 whether or not anything is
 *   listening, so a missing starter does not fail loudly — it fails as
 *   `ConnectionRefused` on every request, which reads as a Claude Code outage
 *   rather than a hook that was never wired. That is the outage this check
 *   exists to make impossible:
 *
 *   1. SessionStart dispatch is wired at all, so hooks run on entry.
 *   2. `ai-balancer-proxy-start` is in the dispatch table for SessionStart, so the
 *      balancer is started when a session opens.
 *   3. UserPromptSubmit dispatch is wired, and `ai-balancer-watchdog` is in its
 *      table — the ONLY event that can revive a balancer that dies mid-session,
 *      since a refused connection produces no tool call and so fires neither
 *      PreToolUse nor PostToolUse. Checked per REPO rather than centrally: the
 *      keel and each member each own a settings file and a dispatch
 *      table, and a cascade that lands the hook but not the wiring leaves a
 *      repo that looks configured and starts nothing.
 */

import { getScriptLogger } from '../process/script-output.mts'
import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { REPO_ROOT } from '../paths.mts'

import type { ScriptMeta } from '../process/main/run.mts'
import { sharedClaudeSettingsJsonPath } from '../paths/util.mts'

const logger = getScriptLogger()

/**
 * The hook that starts the balancer, and the event each must be bound to.
 * `ai-balancer-watchdog` is not optional: without it a balancer that dies
 * mid-session stays dead for the rest of it.
 */
export const REQUIRED_BALANCER_HOOKS: Readonly<Record<string, string>> = {
  'ai-balancer-proxy-start': 'SessionStart',
  'ai-balancer-watchdog': 'UserPromptSubmit',
}

/**
 * Whether a settings document dispatches `event` to the keel hook runner.
 *
 * Matches the dispatch entry point rather than an exact command string: a repo
 * may reach it through `index.cjs` or the snapshot `dispatch-launcher`, and
 * both are correct.
 */
export function wiresEvent(settings: unknown, event: string): boolean {
  if (!isPlainObject(settings)) {
    return false
  }
  const hooks = settings['hooks']
  if (!isPlainObject(hooks)) {
    return false
  }
  const groups = hooks[event]
  if (!Array.isArray(groups)) {
    return false
  }
  for (const group of groups) {
    if (!isPlainObject(group)) {
      continue
    }
    const rows = group['hooks']
    if (!Array.isArray(rows)) {
      continue
    }
    for (const row of rows) {
      const command = isPlainObject(row) ? row['command'] : undefined
      if (
        typeof command === 'string' &&
        (command.includes('dispatch-launcher') ||
          command.includes('hooks/vowen/index.cjs'))
      ) {
        return true
      }
    }
  }
  return false
}

/**
 * Whether the generated dispatch table binds `hook` under `event`.
 *
 * Read as text on purpose: the table is generated code that imports every hook
 * in the repo, so importing it to inspect it would run that whole graph for a
 * question answerable from the source.
 */
export function tableBinds(
  table: string,
  event: string,
  hook: string,
): boolean {
  const start = table.indexOf(`'${event}': [`)
  if (start === -1) {
    return false
  }
  const end = table.indexOf('\n  ],', start)
  const block = end === -1 ? table.slice(start) : table.slice(start, end)
  return block.includes(`name: '${hook}'`)
}

export function main(): number {
  const settingsPath = sharedClaudeSettingsJsonPath(REPO_ROOT)
  const tablePath = path.join(
    REPO_ROOT,
    '.claude',
    'hooks',
    'keel',
    '_shared',
    'dispatch-table.generated.mts',
  )
  // A repo with no keel hook tree is not a keel repo; nothing to hold.
  if (!existsSync(tablePath)) {
    logger.log(
      '[ai-balancer-starts-on-session] no keel dispatch table here; not a keel checkout.',
    )
    return 0
  }
  let settings: unknown
  try {
    settings = JSON.parse(readFileSync(settingsPath, 'utf8'))
  } catch {
    settings = undefined
  }
  const table = readFileSync(tablePath, 'utf8')

  const failures: string[] = []
  for (const [hook, event] of Object.entries(REQUIRED_BALANCER_HOOKS)) {
    if (!wiresEvent(settings, event)) {
      failures.push(
        `${event} is not dispatched in .claude/settings.json, so ${hook} never runs`,
      )
    }
    if (!tableBinds(table, event, hook)) {
      failures.push(`${hook} is not bound under ${event} in the dispatch table`)
    }
  }
  if (failures.length) {
    logger.error('[ai-balancer-starts-on-session] FAILED:')
    logger.fail(
      '  What:  this checkout points sessions at the balancer but does not start it.',
    )
    for (let i = 0, { length } = failures; i < length; i += 1) {
      logger.fail(`         ${failures[i]}`)
    }
    logger.fail(`  Where: ${settingsPath} + ${tablePath}`)
    logger.fail(
      '  Saw:   a broken link in the start chain; wanted every link present. The',
    )
    logger.fail(
      '         symptom of a break is ConnectionRefused on every request, which',
    )
    logger.fail('         reads as a client outage rather than a missing hook.')
    logger.fail(
      '  Fix:   node scripts/vowen/gen/hook-dispatch.mts, then re-run the cascade.',
    )
    return 1
  }
  logger.log(
    `[ai-balancer-starts-on-session] OK — ${Object.keys(REQUIRED_BALANCER_HOOKS).length} balancer hook(s) wired and bound.`,
  )
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks this checkout starts the ai-balancer on session entry and can revive it mid-session',
  help: 'Usage: node scripts/vowen/check/ai-balancer-starts-on-session.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
