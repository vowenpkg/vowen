#!/usr/bin/env node
// Claude Code UserPromptSubmit hook — codify-route-nudge.
//
// Surfaces high-confidence matched scripts/tasks from data/actions-registry.generated.json
// without adding noise to ordinary prompts.

import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import { routeIntentWithScores } from '../../../../../check/codify/route.mts'
import type { ActionsRegistry } from '../../../../../check/codify/route.mts'
import { defineHook, notify, runHook } from '../shared/guard.mts'
import type { GuardResult } from '../shared/guard.mts'
import type { ToolCallPayload } from '../shared/payload.mts'

export const ROUTE_NUDGE_ENV = 'VOWEN_ROUTE_NUDGE'
export const CONFIDENCE_THRESHOLD = 45
const MIN_PROMPT_LENGTH = 10

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../../..',
)

export function nudgeIsOff(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[ROUTE_NUDGE_ENV] === 'off'
}

function loadRegistry(repoRoot = REPO_ROOT): ActionsRegistry | undefined {
  const registryPath = path.join(
    repoRoot,
    'data/actions-registry.generated.json',
  )
  try {
    const raw = fs.readFileSync(registryPath, 'utf8')
    const parsed = JSON.parse(raw) as Partial<ActionsRegistry>
    if (!Array.isArray(parsed.actions)) {
      return undefined
    }
    return parsed as ActionsRegistry
  } catch {
    return undefined
  }
}

export function check(
  payload: ToolCallPayload,
  repoRoot = REPO_ROOT,
): GuardResult {
  if (nudgeIsOff()) {
    return undefined
  }
  const prompt = payload?.prompt
  if (typeof prompt !== 'string') {
    return undefined
  }
  const trimmed = prompt.trim()
  if (trimmed.length < MIN_PROMPT_LENGTH || trimmed.startsWith('/')) {
    return undefined
  }

  const registry = loadRegistry(repoRoot)
  if (!registry) {
    return undefined
  }

  const matches = routeIntentWithScores(registry, trimmed, 3)
  const top = matches[0]
  if (!top || top.score < CONFIDENCE_THRESHOLD) {
    return undefined
  }

  const runHint = top.action.command

  return notify(
    `code-is-law-route-nudge: High-confidence match \`${top.action.id}\` — ${top.action.describe}\nRun: \`${runHint}\``,
  )
}

export const hook = defineHook({
  check: payload => check(payload),
  event: 'UserPromptSubmit',
  type: 'nudge',
})

void runHook(hook, import.meta.url)
