#!/usr/bin/env node
// Claude Code PreToolUse hook — token-spend-guard.
//
// Reminds (exit 2, non-fatal nudge) when a KNOWN-MECHANICAL command runs on a
// premium model or high reasoning effort. Mechanical work — cascades, lint-
// autofix sweeps, rename/path migrations — is dumb-bit propagation that a
// cheap/fast model at low/medium effort handles fine; spending `opus` +
// `high`/`xhigh`/`max` tokens on it is wasted money. Design work (architecture,
// ambiguous debugging, security review) is what the premium tier is for.
//
// Two signals, both observable to a PreToolUse hook:
//   - effort: the `$CLAUDE_EFFORT` env var (low|medium|high|xhigh|max), set by
//     the harness for tool-use-context hooks.
//   - model: read from the transcript's most-recent assistant event `model`
//     field (the payload itself carries no model outside SessionStart).
//
// Only fires on a command whose shape is unambiguously mechanical, so it never
// nags during real work. Reminder, not a hard block — but it sets exit 2 so the
// agent sees it and either drops the model/effort or types a bypass.
//
// Bypass: "Allow model bypass", keep the premium model, or "Allow effort
// bypass", keep high effort, in a recent user turn, or skip the whole check
// on a subagent turn — a subagent can't change its own model/effort, can't
// delegate further, and can't type a bypass, so firing here would only trap
// it.

import process from 'node:process'

import { bashGuard, block, defineHook, runHook } from '../_shared/guard.mts'
import {
  bypassPhrasePresent,
  mostRecentAssistantIsSidechain,
  readLines,
} from '../_shared/transcript.mts'

const MODEL_BYPASS = ['Allow model bypass', 'Allow model-spend bypass'] as const
const EFFORT_BYPASS = ['Allow effort bypass'] as const

// Effort levels that count as "premium" — the tiers worth conserving on
// mechanical work. low/medium are already cheap, so they never trigger.
//
// `high` is NOT in this set. It is the keel's working default, and a guard that
// fires on the default fires on everything: it nagged on every cascade, lint
// sweep and format run, which trains the reader to skip it and costs the two
// tiers above it their warning. Only xhigh and max are exceptional enough that
// a mechanical command running on one is worth stopping for.
const PREMIUM_EFFORT = new Set(['max', 'xhigh'])

// A model id is "premium" when it's an Opus OR a Fable/Mythos (the apex tier,
// ~2× the cost of Opus). Sonnet/Haiku are the cheap/fast tier the guard nudges
// toward. Matches both alias and full-id shapes (`opus`, `claude-opus-4-8`,
// `claude-opus-4-8[1m]`, `fable`, `claude-fable-5`, `claude-mythos-5`).
function isPremiumModel(model: string): boolean {
  return (
    /\b(?:fable|mythos|opus)\b/i.test(model) ||
    /claude-(?:fable|mythos|opus)/i.test(model)
  )
}

// Command shapes that are unambiguously mechanical. Kept deliberately narrow:
// a false trigger on real work would train the agent to reflex-bypass, which
// defeats the rule. Each entry is a substring/RE checked against the command.
const MECHANICAL_RE = [
  // Keel cascade sync + its commit.
  /\bpnpm\s+run\s+sync\b/,
  /chore\(keel\):\s*cascade\b/,
  // Mass autofix / format sweeps, the whole-tree variants, not a single file.
  /\b(?:pnpm\s+(?:exec|run)\s+)?(?:eslint|oxlint)\b[^\n]*--fix\b[^\n]*(?:--all|\s\.)\b/,
  /\b(?:pnpm\s+run\s+)?fix\b\s+--all\b/,
  /\boxfmt\b[^\n]*--write\b[^\n]*\s\.(?:\s|$)/,
] as const

function isMechanical(command: string): boolean {
  return MECHANICAL_RE.some(re => re.test(command))
}

// Read the model from the most-recent assistant event in the transcript.
// Returns '' when unreadable — the guard then can't judge the model and only
// considers effort.
function readCurrentModel(transcriptPath: string | undefined): string {
  const lines = readLines(transcriptPath)
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]
    if (!line || !line.includes('"model"')) {
      continue
    }
    try {
      const evt = JSON.parse(line) as {
        model?: unknown | undefined
        type?: unknown | undefined
      }
      if (typeof evt.model === 'string' && evt.model) {
        return evt.model
      }
    } catch {
      // Skip malformed lines.
    }
  }
  return ''
}

export const check = bashGuard((command, payload) => {
  if (!isMechanical(command)) {
    return undefined
  }

  // A subagent can't act on this nudge: it can't change its own model/effort
  // (the parent sets those at spawn time — see ai-spawns-have-paired-effort),
  // can't delegate (no Agent tool), and can't type a human-only bypass. Firing
  // here only traps it. The nudge belongs at spawn time, so skip subagent turns.
  if (mostRecentAssistantIsSidechain(payload.transcript_path)) {
    return undefined
  }

  const effort = String(process.env['CLAUDE_EFFORT'] ?? '').toLowerCase()
  const model = readCurrentModel(payload.transcript_path)

  const effortIsPremium = PREMIUM_EFFORT.has(effort)
  const modelIsPremium = !!model && isPremiumModel(model)

  // Each dimension is independently bypassable, so only flag the dimensions
  // that are both premium AND not bypassed for this turn.
  // Low-risk cost nudge, token spend only, nothing security — `bypass` optional.
  const flagModel =
    modelIsPremium &&
    !bypassPhrasePresent(payload.transcript_path, MODEL_BYPASS, {
      optionalSuffix: true,
    })
  const flagEffort =
    effortIsPremium &&
    !bypassPhrasePresent(payload.transcript_path, EFFORT_BYPASS, {
      optionalSuffix: true,
    })

  if (!flagModel && !flagEffort) {
    return undefined
  }

  const dimensions: string[] = []
  if (flagModel) {
    dimensions.push(
      `model "${model}" (drop: /model sonnet, keep: user types "Allow model bypass")`,
    )
  }
  if (flagEffort) {
    dimensions.push(
      `effort "${effort}" (drop: /effort low, keep: user types "Allow effort bypass")`,
    )
  }
  // Name the delegation exactly, rather than "use a cheap subagent". The
  // agents that carry mechanical work are pinned to sonnet in their own
  // definitions, so routing to one is a single call with no model argument to
  // get wrong - and a nudge that names the call gets taken, where a nudge that
  // names a principle gets read and skipped.
  return block(
    `token-spend-guard: mechanical command on premium ${dimensions.join(' + ')}.` +
      `\nFix: route it through an Agent tool passing no model (subagent_type 'offload' runs it off-seat; 'fix'/'refactor-cleaner' run sonnet), or run it here on a cheap setting.`,
  )
})

export const hook = defineHook({
  bypass: ['model', 'model-spend', 'effort'],
  bypassMode: 'manual',
  bypassOptional: true,
  check,
  event: 'PreToolUse',
  matcher: ['Bash'],
  type: 'guard',
})

void runHook(hook, import.meta.url)
