#!/usr/bin/env node
// goal-scope-nudge - a Stop nudge for the plan-with-DoD contract.

import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

import { defineHook, notify, runHook } from '../_shared/guard.mts'
import type { GuardResult } from '../_shared/guard.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'
import { readLastAssistantText } from '../_shared/transcript.mts'
import { resolveRepoRoot } from '../_shared/repo/root.mts'

// Forward-work intent: "I'll …", "next …", "then …", "working on …".
const INTENT_RE =
  /\b(?:going to|i(?: am| will|'ll|'m)|next(?:\s+step)?|then|working on)\b/i
// Done markers: a "dod … done/green/met/passed" note, or the dod-green tag.
const DONE_RE = /\bdod\b.*\b(?:done|green|met|passed)\b|\bdod-green\b/i
const TIMEBOX_RE = /^\s*timebox:\s*(\d+)\s*m?\s*$/gm
const SESSION_PLAN_WINDOW_MS = 6 * 60 * 60 * 1000

function listPlans(plansDir: string): string[] {
  try {
    return readdirSync(plansDir).filter(name => name.endsWith('.md'))
  } catch {
    return []
  }
}

function newestPlan(
  plansDir: string,
): { mtimeMs: number; source: string } | undefined {
  let newest: { mtimeMs: number; source: string } | undefined
  for (const name of listPlans(plansDir)) {
    const file = path.join(plansDir, name)
    const stat = statSync(file)
    if (!newest || stat.mtimeMs > newest.mtimeMs) {
      newest = { mtimeMs: stat.mtimeMs, source: readFileSync(file, 'utf8') }
    }
  }
  return newest
}

function timeboxMinutes(source: string): number | undefined {
  TIMEBOX_RE.lastIndex = 0
  const match = TIMEBOX_RE.exec(source)
  return match ? Number(match[1]) : undefined
}

export function check(payload: ToolCallPayload): GuardResult {
  const last = readLastAssistantText(payload.transcript_path)
  if (!last || !INTENT_RE.test(last) || DONE_RE.test(last)) {
    return undefined
  }

  const root = resolveRepoRoot(payload.cwd ?? import.meta.url)
  const plan = newestPlan(path.join(root, '.claude', 'plans'))
  const now = Date.now()
  if (!plan || now - plan.mtimeMs > SESSION_PLAN_WINDOW_MS) {
    return notify(
      'goal-scope-nudge: add a scoped plan with a timebox and done check.',
    )
  }
  const minutes = timeboxMinutes(plan.source)
  if (minutes !== undefined && plan.mtimeMs + minutes * 60_000 < now) {
    return notify(
      'goal-scope-nudge: timebox ended; check progress or revise the plan.',
    )
  }
  return undefined
}

export const hook = defineHook({
  check,
  event: 'Stop',
  type: 'nudge',
})

void runHook(hook, import.meta.url)
