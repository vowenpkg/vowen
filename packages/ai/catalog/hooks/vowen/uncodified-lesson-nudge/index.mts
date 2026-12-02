#!/usr/bin/env node
// Claude Code Stop hook — uncodified-lesson-nudge.
//
// The missing connector between "lesson recorded in memory" and "lesson
// codified into enforcing code." When this turn WROTE a durable memory lesson
// (a `feedback`/`project` entry with an enforceable "always/never/MUST" shape)
// but the memory carries NO enforcer citation (no `vowen/<rule>`, no
// `.claude/hooks/`, no `.vowen/scripts/check/`), nudge: "memory alone doesn't
// enforce — run /codifying-disciplines (or .vowen/scripts/codify-rule.mts) to
// turn it into a hook / lint rule / check + agents.md doc."
//
// Non-blocking, exit 0, fail-open. Scoped strictly to the memory-write signal
// so it does NOT overlap compound-lessons-nudge (which fires on a REPEAT
// finding made without rule-promotion) — one surface per concern.
//
// Nor does it overlap memories-are-codified-at-edit. That guard is a
// PreToolUse BLOCK on a mechanical, decidable invariant: the frontmatter must
// carry an `enforcement:` key at all. This nudge is a Stop-time JUDGMENT on a
// stamped memory's substance: the lesson has an enforceable shape but cites no
// real enforcer, so go codify it. Mechanical/blocking and judgment/advisory are
// different concerns; keep them on separate surfaces.
//
// Detection (the turn's own tool calls, never memory CONTENT beyond the write):
//   - a Write/Edit/MultiEdit to a path under a memory store
//     (`…/.claude/projects/<slug>/memory/*.md`), whose written content has
//     `type: feedback|project` in frontmatter AND an enforceable phrasing AND
//     no enforcer citation.
//
// Fail-open on parse / payload errors.

import process from 'node:process'

import { defineHook, notify, runHook } from '../_shared/guard.mts'
import type { GuardResult } from '../_shared/guard.mts'
import {
  recordOccurrence,
  RECURRENCE_THRESHOLD,
} from '../_shared/learning-ledger.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'
import { readLastAssistantToolUses } from '../_shared/transcript.mts'
import type { ToolUseEvent } from '../_shared/transcript.mts'
import { isMemoryStorePath } from '../_shared/memory-store.mts'
import { resolveProjectPath } from '../_shared/paths.mts'
import { verdictLine } from '../_shared/verdict.mts'

export { isMemoryStorePath as isMemoryPath }

// An enforceable lesson: a feedback/project memory whose body states an
// always/never/MUST-shaped rule or a build/release step. Reference/user memories
// pointers, who-the-user-is, are NOT codification candidates.
export function isEnforceableLesson(content: string): boolean {
  // frontmatter `type:` (possibly nested under metadata:) is feedback|project.
  const typeMatch = /^\s*type:\s*(?:feedback|project)\b/m.exec(content)
  if (!typeMatch) {
    return false
  }
  // An imperative/invariant shape worth enforcing.
  return /\b(?:always|ban(?:ned)?|do not|don'?t|forbid|must|never|require[ds]?)\b/i.test(
    content,
  )
}

// True when the memory already cites a code enforcer — then it's codified, no
// nudge. Matches a hook dir, a vowen/<rule>, or a check script path.
export function citesEnforcer(content: string): boolean {
  return (
    content.includes('.claude/hooks/') ||
    /\bsocket\/[a-z][a-z-]*/.test(content) ||
    content.includes('.vowen/scripts/check/')
  )
}

// The written text of one edit: Write carries `content`, Edit carries
// `new_string`. MultiEdit edits are an array, so fall back to the stringified
// input and let the shape scan still see the lesson text.
function writtenLessonText(input: Record<string, unknown>): string {
  if (typeof input['content'] === 'string') {
    return input['content']
  }
  if (typeof input['new_string'] === 'string') {
    return input['new_string']
  }
  return JSON.stringify(input)
}

// Picks the memory-store writes in this turn whose body states an enforceable
// rule but cites no enforcer. Paths are reported memory-relative; bodies ride
// along for the cross-session recurrence ledger.
function collectUncodifiedLessons(toolUses: readonly ToolUseEvent[]): {
  paths: string[]
  contents: string[]
} {
  const paths: string[] = []
  const contents: string[] = []
  for (let i = 0, { length } = toolUses; i < length; i += 1) {
    const evt = toolUses[i]!
    if (
      evt.name !== 'Edit' &&
      evt.name !== 'MultiEdit' &&
      evt.name !== 'Write'
    ) {
      continue
    }
    const filePath =
      typeof evt.input['file_path'] === 'string' ? evt.input['file_path'] : ''
    if (!filePath || !isMemoryStorePath(filePath)) {
      continue
    }
    const content = writtenLessonText(evt.input)
    if (isEnforceableLesson(content) && !citesEnforcer(content)) {
      paths.push(filePath.replace(/^.*\/memory\//, 'memory/'))
      contents.push(content)
    }
  }
  return { paths, contents }
}

// Records each still-uncodified lesson in the cross-session ledger and returns
// the worst count. A lesson re-written uncodified in a LATER session escalates:
// recording the same memory content twice without an enforcer is the strongest
// "codify it now" signal. Fail-open — a broken ledger yields 0 and the base
// nudge still fires.
function maxLessonRecurrence(
  projectDir: string,
  sessionId: string,
  contents: readonly string[],
): number {
  let maxOccurrences = 0
  for (let i = 0, { length } = contents; i < length; i += 1) {
    const n = recordOccurrence(projectDir, {
      sessionId,
      text: `uncodified: ${contents[i]!}`,
      type: 'convention',
    })
    if (n > maxOccurrences) {
      maxOccurrences = n
    }
  }
  return maxOccurrences
}

export const check = (payload: ToolCallPayload): GuardResult => {
  const { contents, paths: flagged } = collectUncodifiedLessons(
    readLastAssistantToolUses(payload?.transcript_path),
  )
  if (flagged.length === 0) {
    return undefined
  }
  const maxOccurrences = maxLessonRecurrence(
    resolveProjectPath(process.env['CLAUDE_PROJECT_DIR'] ?? payload?.cwd),
    payload?.transcript_path ?? 'unknown-session',
    contents,
  )
  const recurrence =
    maxOccurrences >= RECURRENCE_THRESHOLD
      ? ` (uncodified across ${maxOccurrences} sessions - codify THIS turn)`
      : ''
  return notify(
    verdictLine(
      'info',
      'uncodified-lesson-nudge',
      `lesson with no code enforcer "${flagged.join(', ')}" - run /codifying-disciplines or \`node .vowen/scripts/codify-rule.mts --memory <path> --apply\`${recurrence}\n`,
    ),
  )
}

export const hook = defineHook({
  check,
  event: 'Stop',
  type: 'nudge',
})
void runHook(hook, import.meta.url)
