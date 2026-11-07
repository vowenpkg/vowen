#!/usr/bin/env node
// Claude Code Stop hook — session-handoff-nudge.
//
// Flags assistant text that offloads context/session-management onto the user:
// "I'm deep in this session's context", "best done with fresh context", "your
// call to continue or stop here", "risk a half-finished", "running low on
// context", etc. Session/context budget is the assistant's plumbing, not the
// user's decision — surfacing it makes the user manage the model's limits.
//
// What to do instead, the nudge: when deep / near a limit, handle continuation
// seamlessly — write a handoff doc to <repo>/.claude/plans/<name>.md capturing
// done/pending/next-step state, save decisions to memory, and continue (or let
// compaction / a fresh session resume from the doc). Don't narrate it.
//
// Reminder-only, never blocks: sometimes the phrase is legitimate (e.g.
// quoting the user). Exception: if a recent user turn explicitly said
// "stop"/"pause"/"we're done", the assistant is just acknowledging — skip.

import {
  readAlerted,
  recordAlerted,
} from '../anti-prose-guard/alerted-ledger.mts'
import { defineHook, notify, runHook } from '../_shared/guard.mts'
import { resolveProjectPath } from '../_shared/paths.mts'
import type { GuardResult } from '../_shared/guard.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'
import { readAuthorizationRecords } from '../_shared/authorization-source.mts'
import {
  readLastAssistantText,
  readUserText,
  stripCodeFences,
  stripQuotedSpans,
} from '../_shared/transcript.mts'
import { countCompactions, countHumanTurns } from './health.mts'

import type { AuthorizationRecord } from '../_shared/authorization-source.mts'

const BURDEN_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  {
    label: 'deep in context / session',
    // "I'm (very) deep in this session('s) context", "deep in context".
    regex:
      /\b(?:deep\s+in\s+(?:this\s+)?(?:session(?:'?s)?\s+)?context|deep\s+in\s+(?:this\s+)?session)\b/i,
  },
  {
    label: 'fresh / new context or session',
    // "best done with fresh context", "start a new session", "fresh session".
    regex:
      /\b(?:(?:best\s+(?:built|done)\s+(?:in|with)|deserves?|in|needs?|with)\s+(?:a\s+)?(?:fresh|new)\s+(?:context|session)|fresh\s+session|start(?:ing)?\s+a\s+(?:fresh|new)\s+session)\b/i,
  },
  {
    label: 'your call to continue / stop',
    // "your call to continue", "your call on whether to stop", "up to you to continue".
    regex:
      /\b(?:up\s+to\s+you\s+(?:to|whether)|your\s+call\s+(?:on|to|whether))\b[^.?!\n]{0,40}\b(?:continue|keep\s+going|proceed|stop)\b/i,
  },
  {
    label: 'stop here cleanly / keep grinding or stop',
    regex:
      /\b(?:stop\s+here\s+cleanly|keep\s+(?:going|grinding)[^.?!\n]{0,30}\bor\s+stop)\b/i,
  },
  {
    label: 'context budget / running low on context',
    // "running low on context", "out of context", "context window/budget/limit".
    regex:
      /\b(?:running\s+(?:low|out)\s+(?:of|on)\s+context|out\s+of\s+context|context\s+(?:budget|limit|runway|window)\b[^.?!\n]{0,30}(?:exhaust|left|low|remaining|tight))\b/i,
  },
  {
    label: 'risk a half-finished / context exhaustion',
    regex:
      /\b(?:risk(?:ing)?\s+a\s+half-?finished|context\s+exhaustion|before\s+(?:I\s+)?(?:exhaust|run\s+out)\b[^.?!\n]{0,20}context)\b/i,
  },
]

export function matchContextBurden(
  text: string,
): { label: string } | undefined {
  for (let i = 0, { length } = BURDEN_PATTERNS; i < length; i += 1) {
    const entry = BURDEN_PATTERNS[i]!
    if (entry.regex.test(text)) {
      return { label: entry.label }
    }
  }
  return undefined
}

// User turns that mean "the user themselves chose to stop" — then any
// continuation phrasing is acknowledgement, not offloading. Skip.
const USER_STOP_RE =
  /\b(?:enough\s+for\s+now|hold\s+(?:off|on)|pause|stop|that'?s\s+enough|we'?re\s+done|wrap\s+up)\b/i

const HEALTH_TOKEN_PREFIX = 'thread-health:'
const COMPACTION_TRIGGER_COUNT = 2

interface ThreadHealthEvidence {
  readonly compactions: number | undefined
  readonly humanTurns: number | undefined
}

function sessionStateKey(payload: ToolCallPayload): string {
  const harness = payload.authorization_harness ?? 'claude'
  const session =
    payload.session_id ??
    payload.transcript_path ??
    payload.rollout_path ??
    payload.session_storage_path
  return `${harness}:${session ?? 'unknown'}`
}

function threadHealthEvidence(payload: ToolCallPayload): ThreadHealthEvidence {
  if (
    payload.authorization_harness === 'codex' ||
    payload.authorization_harness === 'opencode'
  ) {
    const records = readAuthorizationRecords(payload)
    return {
      compactions: countCompactions({
        authorizationHarness: payload.authorization_harness,
        rolloutPath: payload.rollout_path,
        sessionStoragePath: payload.session_storage_path,
        transcriptPath: payload.transcript_path,
      }),
      humanTurns: countHumanAuthorizationTurns(records),
    }
  }
  return {
    compactions: countCompactions({
      authorizationHarness: payload.authorization_harness,
      transcriptPath: payload.transcript_path,
    }),
    humanTurns: countHumanTurns(payload.transcript_path),
  }
}

function countHumanAuthorizationTurns(
  records: readonly AuthorizationRecord[],
): number | undefined {
  if (records.length === 0) {
    return undefined
  }
  return records.filter(
    record => record.role === 'user' && record.provenance === 'human',
  ).length
}

function healthTrigger(evidence: ThreadHealthEvidence): boolean {
  return (
    (evidence.humanTurns ?? 0) >= 100 ||
    (evidence.compactions ?? 0) >= COMPACTION_TRIGGER_COUNT
  )
}

function healthToken(evidence: ThreadHealthEvidence): string {
  return `${HEALTH_TOKEN_PREFIX}${evidence.humanTurns ?? 'unknown'}:${evidence.compactions ?? 'unknown'}`
}

function parseHealthToken(token: string): ThreadHealthEvidence | undefined {
  if (!token.startsWith(HEALTH_TOKEN_PREFIX)) {
    return undefined
  }
  const value = token.slice(HEALTH_TOKEN_PREFIX.length)
  if (!value || value === 'unknown') {
    return undefined
  }
  const tokens = value.split(':')
  const turnText = tokens[0]
  const compactionText = tokens[1]
  const humanTurns = turnText === 'unknown' ? undefined : Number(turnText)
  const compactions =
    compactionText === undefined || compactionText === 'unknown'
      ? undefined
      : Number(compactionText)
  if (
    (humanTurns !== undefined && !Number.isInteger(humanTurns)) ||
    (compactions !== undefined && !Number.isInteger(compactions))
  ) {
    return undefined
  }
  return { compactions, humanTurns }
}

function previousHealthEvidence(
  tokens: readonly string[],
): ThreadHealthEvidence | undefined {
  for (let i = tokens.length - 1; i >= 0; i -= 1) {
    const parsed = parseHealthToken(tokens[i]!)
    if (parsed !== undefined) {
      return parsed
    }
  }
  return undefined
}

function healthEvidenceAdvanced(
  current: ThreadHealthEvidence,
  previous: ThreadHealthEvidence | undefined,
): boolean {
  if (previous === undefined) {
    return true
  }
  const turnsAdvanced =
    current.humanTurns !== undefined &&
    current.humanTurns >= 100 &&
    (previous.humanTurns === undefined ||
      (previous.humanTurns < 100 && current.humanTurns >= 100) ||
      current.humanTurns >= previous.humanTurns + 25)
  const compactionsAdvanced =
    current.compactions !== undefined &&
    (previous.compactions === undefined ||
      current.compactions > previous.compactions)
  return turnsAdvanced || compactionsAdvanced
}

function healthEvidenceText(evidence: ThreadHealthEvidence): string {
  const parts: string[] = []
  if (evidence.humanTurns !== undefined) {
    parts.push(`${evidence.humanTurns} human turns`)
  }
  if (
    evidence.compactions !== undefined &&
    evidence.compactions >= COMPACTION_TRIGGER_COUNT
  ) {
    parts.push(
      `${evidence.compactions} compaction${evidence.compactions === 1 ? '' : 's'}`,
    )
  }
  return parts.join(' and ')
}

function healthNudge(payload: ToolCallPayload): GuardResult {
  const evidence = threadHealthEvidence(payload)
  if (!healthTrigger(evidence)) {
    return undefined
  }
  const now = Date.now()
  const stateKey = sessionStateKey(payload)
  const projectPath = resolveProjectPath(payload.cwd)
  const previous = previousHealthEvidence(
    readAlerted(projectPath, stateKey, now),
  )
  if (!healthEvidenceAdvanced(evidence, previous)) {
    return undefined
  }
  recordAlerted(projectPath, stateKey, [healthToken(evidence)], now)
  const evidenceText = healthEvidenceText(evidence)
  return notify(
    `session-handoff-nudge: ${evidenceText}; save goal, done, pending, next step, and tests to .claude/plans/<name>.md, then resume in a fresh thread.`,
  )
}

function recentUserStop(payload: ToolCallPayload): boolean {
  if (
    payload.authorization_harness === 'codex' ||
    payload.authorization_harness === 'opencode'
  ) {
    const records = readAuthorizationRecords(payload)
    const human = records.filter(
      record => record.role === 'user' && record.provenance === 'human',
    )
    return USER_STOP_RE.test(
      stripQuotedSpans(
        stripCodeFences(
          human
            .slice(-2)
            .map(record => record.text)
            .join('\n'),
        ),
      ),
    )
  }
  return USER_STOP_RE.test(
    stripQuotedSpans(stripCodeFences(readUserText(payload.transcript_path, 2))),
  )
}

export const check = (payload: ToolCallPayload): GuardResult => {
  if (recentUserStop(payload)) {
    return undefined
  }
  const health = healthNudge(payload)
  if (health !== undefined) {
    return health
  }
  const rawText = readLastAssistantText(payload.transcript_path)
  if (!rawText) {
    return undefined
  }
  const match = matchContextBurden(stripCodeFences(rawText))
  if (!match) {
    return undefined
  }
  return notify(
    `session-handoff-nudge: "${match.label}" - offloading session/context management onto the user; write a handoff doc to <repo>/.claude/plans/<name>.md instead of asking them to decide.`,
  )
}

export const hook = defineHook({
  check,
  event: 'Stop',
  type: 'nudge',
})
void runHook(hook, import.meta.url)
