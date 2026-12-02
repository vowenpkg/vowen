/**
 * @file AI-assisted below-the-fold summaries for auto-landed commits.
 *   land-work composes each grouped commit's deterministic SUBJECT + per-
 *   directory file digest (land-work/message.mts, always). This module adds the
 *   optional value-add: ONE floor-tier AI call per auto-land that reads the
 *   grouped diffs and returns a high-level "what & why" for each multi-file
 *   group, which land-work inserts below the fold, above the digest.
 *   Code-first-then-AI: this is the residue the deterministic composer cedes.
 *   Every failure path — no claude CLI, model unavailable/overloaded, a
 *   non-zero exit, unparseable output, the LAND_WORK_NO_AI opt-out — returns an
 *   empty map and the commit keeps its deterministic body. The AI never gates a
 *   land.
 *   Recursion: land-work sets VOWEN_LAND_WORK_ACTIVE for its run, which the
 *   headless child inherits (spawnAiAgent forwards process.env), so the child's
 *   own auto-land-on-stop hook no-ops — the read-only profile also lets it
 *   mutate nothing.
 *   Keyless fallback: when no claude CLI resolves, a repo that opted into
 *   `ai.localAssist` in `.config/repo/vowen.json` gets the same
 *   below-the-fold summaries from the aiah CLI — on-device, summary-class,
 *   no ANTHROPIC_API_KEY (_shared/aiah.mts). Same fail-open contract: any
 *   skip or failure keeps the deterministic body, and the whole leg is
 *   bounded by a total budget so a cold local model never stalls a land.
 */

import { discoverAiAgents } from '../ai/discover.mjs'
import { AI_PROFILE } from '../ai/profiles.mjs'
import { spawnAiAgent } from '../ai/spawn.mjs'
// One bounded read per group before the commit loop.
// oxlint-disable-next-line vowen/prefer-async-spawn -- sequential git plumbing
import { gitSync } from '../git/exec.mts'

import {
  FLOOR_EFFORT,
  FLOOR_MODEL,
  SUB_FLOOR_EFFORT,
  SUB_FLOOR_MODELS,
} from '../lib/known-models.mts'
import { localAssistEnabled, resolveAiahBin, runAiah } from '../ai/aiah.mts'

import type { AiAgentName, AiEffort } from '../ai/types.mjs'
import type { CommitGroup } from '../land.mts'
import { getEnvValue } from '../env/rewire.mts'

// Bounds — keep the prompt cheap and the summaries terse. A large diff is
// truncated (the summary is high-level; it needs signal, not the whole patch).
const MAX_DIFF_CHARS_PER_GROUP = 6000
const MAX_PROMPT_CHARS = 40_000
const MAX_SUMMARY_CHARS = 400
// A commit subject stays scannable in `git log --oneline`; keep the on-device
// description well under the ~72-char convention.
const MAX_SUBJECT_DESC_CHARS = 72
// Bounded so a slow/cold AI never stalls turn-end for long — fail-open on timeout.
const SUMMARY_TIMEOUT_MS = 30_000
// Keyless-fallback bounds. aiah is one call PER GROUP — small local models
// can't hold a multi-group prompt — so each call gets a per-prompt budget
// wide enough for a cold headless-Chrome bridge launch, and the loop stops at
// a total budget so a long land never queues minutes of local inference.
const AIAH_PROMPT_TIMEOUT_MS = 45_000
const AIAH_TOTAL_BUDGET_MS = 90_000

interface SummaryRung {
  readonly agent: AiAgentName
  readonly effort: AiEffort
  readonly model: string
}

// Latency-first single-rung cloud selection:
//   - Prefer direct Claude floor (claude-haiku-4-5 / low) for a single-shot
//     multi-group summary call instead of walking sequential multi-provider
//     fallback chains.
//   - On Claude-less machines, pick the single fastest available fallback CLI
//     (codex, else opencode).
function cloudSummaryRungs(
  discovered: Readonly<Partial<Record<AiAgentName, string>>>,
): SummaryRung[] {
  if (discovered.claude) {
    return [
      {
        agent: 'claude',
        effort: FLOOR_EFFORT,
        model: FLOOR_MODEL,
      },
    ]
  }
  if (discovered.codex) {
    return [
      {
        agent: 'codex',
        effort: SUB_FLOOR_EFFORT,
        model: SUB_FLOOR_MODELS.openai,
      },
    ]
  }
  if (discovered.opencode) {
    return [
      {
        agent: 'opencode',
        effort: SUB_FLOOR_EFFORT,
        model: 'fireworks-ai/accounts/fireworks/models/deepseek-v4-flash-0731',
      },
    ]
  }
  return []
}

function groupDiff(cwd: string, paths: readonly string[]): string {
  // Tracked-file changes only — new/untracked files never appear in a HEAD
  // diff, and the deterministic digest already names them. Read raw + cap.
  const r = gitSync(['diff', 'HEAD', '--', ...paths], {
    cwd,
    stdioString: false,
    timeout: 20_000,
  })
  const out = String(r.stdout ?? '')
  return out.length > MAX_DIFF_CHARS_PER_GROUP
    ? `${out.slice(0, MAX_DIFF_CHARS_PER_GROUP)}\n… (truncated)`
    : out
}

function buildPrompt(cwd: string, groups: readonly CommitGroup[]): string {
  const sections: string[] = []
  for (const g of groups) {
    const diff = groupDiff(cwd, g.paths)
    sections.push(
      `### ${g.scope} (${g.paths.length} files)\n` +
        `Files:\n${g.paths.join('\n')}\n` +
        `Diff (may be truncated; new files omitted):\n${diff || '(no tracked-file diff — new or renamed files)'}`,
    )
  }
  let body = sections.join('\n\n')
  if (body.length > MAX_PROMPT_CHARS) {
    body = `${body.slice(0, MAX_PROMPT_CHARS)}\n… (truncated)`
  }
  return (
    'You are writing the body summary for several auto-generated git commits. ' +
    'Each section is one commit, grouping changed files under a scope. For each ' +
    'scope, write a high-level summary (1-3 short sentences) of WHAT changed and ' +
    'why, for a teammate skimming git log. Do not list file names (the commit ' +
    'already lists them). Return ONLY a JSON object mapping each scope name to ' +
    `its summary string — no markdown, no code fences.\n\n${body}`
  )
}

/**
 * Parse the model's stdout into a scope→summary map. Tolerates an accidental.
 *
 * ```fence;
 * collapses whitespace and caps length. Never throws — a bad payload yields an
 * empty map (the caller then keeps the deterministic body). Pure.
 * ```
 */
export function parseSummaries(
  stdout: string,
  scopes: readonly string[],
): Map<string, string> {
  const out = new Map<string, string>()
  let text = stdout.trim()
  // Strips a markdown code fence the model may wrap its JSON in: optional
  // ```json (or bare ```) opener, captures everything up to the closing ```
  // (group 1 is the fenced body), anchored to the whole trimmed string.
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(text)
  if (fence) {
    text = fence[1]!.trim()
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return out
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return out
  }
  const known = new Set(scopes)
  for (const [key, value] of Object.entries(parsed)) {
    if (known.has(key) && typeof value === 'string') {
      const clean = value
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, MAX_SUMMARY_CHARS)
      if (clean) {
        out.set(key, clean)
      }
    }
  }
  return out
}

/**
 * Produce a scope→summary map for the multi-file groups in `groups`, ordered
 * fastest-first:
 *
 * 1. Single-shot lowest-latency cloud CLI (`claude` Haiku/low when installed,
 *    else `codex` or `opencode`), summarizing all groups in one call.
 * 2. Keyless local on-device fallback (`aiah`) ONLY when no cloud CLI resolved
 *    or the cloud call returned no summaries and `ai.localAssist` is enabled —
 *    avoiding cold-starting slow per-group local Chrome inference ahead of a
 *    ready cloud CLI.
 *
 * Returns an empty map on any opt-out / unavailable / failure path — the caller
 * always has the deterministic body to fall back to, so this never blocks or
 * fails a land.
 */
export async function summarizeGroups(
  cwd: string,
  groups: readonly CommitGroup[],
): Promise<Map<string, string>> {
  if (getEnvValue('LAND_WORK_NO_AI')) {
    return new Map()
  }
  const multi = groups.filter(g => g.paths.length > 1)
  if (multi.length === 0) {
    return new Map()
  }
  // Priority 1 (lowest latency): one single-shot call to the fastest available
  // cloud CLI covers all multi-file groups together.
  const discovered = await discoverAiAgents({ repoRoot: cwd })
  const rungs = cloudSummaryRungs(discovered)
  if (rungs.length > 0) {
    const rung = rungs[0]!
    const prompt = buildPrompt(cwd, multi)
    const scopes = multi.map(g => g.scope)
    try {
      // Read-only profile (no Bash/Edit/Write) so the headless child mutates
      // nothing; effort is always pinned alongside the model.
      const result = await spawnAiAgent({
        ...AI_PROFILE.read,
        agent: rung.agent,
        cwd,
        effort: rung.effort,
        model: rung.model,
        prompt,
        timeoutMs: SUMMARY_TIMEOUT_MS,
      })
      if (result.exitCode === 0 && !result.unavailable && !result.overloaded) {
        const parsed = parseSummaries(result.stdout, scopes)
        if (parsed.size > 0) {
          return parsed
        }
      }
    } catch {
      // Fall through to keyless local fallback if configured.
    }
  }
  // Priority 2 (keyless fallback): on-device aiah when no cloud CLI resolved
  // or the cloud pass returned no summaries.
  return await aiahSummaries(cwd, multi)
}

/**
 * Keyless fallback: summarize each multi-file group's diff through the aiah
 * CLI. Runs ONLY when the repo opted into `ai.localAssist` and a aiah binary
 * resolves — otherwise an empty map, same as every other unavailable path.
 * One `aiah summarize` call per group because small on-device models can't
 * hold the multi-group prompt the claude path sends; the loop stops on the
 * first failure and at the total budget, and any partial result is fine —
 * groups without a summary keep their deterministic body.
 */
export async function aiahSummaries(
  cwd: string,
  groups: readonly CommitGroup[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  if (!localAssistEnabled(cwd)) {
    return out
  }
  const bin = resolveAiahBin()
  if (!bin) {
    return out
  }
  const deadline = Date.now() + AIAH_TOTAL_BUDGET_MS
  for (const g of groups) {
    if (Date.now() >= deadline) {
      break
    }
    const diff = groupDiff(cwd, g.paths)
    if (!diff) {
      continue
    }
    const run = await runAiah('summarize', diff, {
      bin,
      cwd,
      timeoutMs: AIAH_PROMPT_TIMEOUT_MS,
    })
    if (run.outcome !== 'ok') {
      // A skip means no backend at all and a failure would repeat per group —
      // either way the remaining groups keep their deterministic bodies.
      break
    }
    const value = run.value as { summary?: unknown | undefined }
    if (typeof value?.summary === 'string') {
      const clean = value.summary
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, MAX_SUMMARY_CHARS)
      if (clean) {
        out.set(g.scope, clean)
      }
    }
  }
  return out
}

/**
 * Strip a leading Conventional-Commit prefix (`type`, optional `(scope)`,
 * optional `!`, colon) from an on-device commit-msg suggestion, returning just
 * the description on one line, whitespace-collapsed and capped. land-work
 * re-attaches the structural `type(scope):` it already derived, so only the
 * description is borrowed from the model. Pure.
 */
export function subjectDescription(raw: string): string {
  const firstLine = raw.split(/\r?\n/)[0] ?? ''
  const stripped = firstLine.trim().replace(/^\w+(\([^)]+\))?!?:\s*/, '')
  return stripped.replace(/\s+/g, ' ').trim().slice(0, MAX_SUBJECT_DESC_CHARS)
}

/**
 * Keyless commit subjects: for each multi-file group, ask the on-device
 * `commit-msg` task for a Conventional-Commit subject and keep only its
 * description. Same opt-in, budget-bounded, fail-open contract as
 * aiahSummaries — any opt-out / unavailable / skip / failure yields no entry
 * and the group keeps its deterministic `update <areas>` subject.
 */
export async function aiahSubjects(
  cwd: string,
  groups: readonly CommitGroup[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  if (!localAssistEnabled(cwd)) {
    return out
  }
  // EVERY group, single-file included. A path is not a subject:
  // `chore(scripts): update scripts/.../block-splicers.mts` says which file
  // changed and nothing about what changed. Single-file groups are also the
  // common case, since scope-keyed grouping splits most work into one file per
  // scope, so skipping them would leave most commits unsummarized.
  const targets = groups.slice()
  if (targets.length === 0) {
    return out
  }
  const bin = resolveAiahBin()
  if (!bin) {
    return out
  }
  const deadline = Date.now() + AIAH_TOTAL_BUDGET_MS
  for (let i = 0, { length } = targets; i < length; i += 1) {
    const g = targets[i]!
    if (Date.now() >= deadline) {
      break
    }
    const diff = groupDiff(cwd, g.paths)
    if (!diff) {
      continue
    }
    const run = await runAiah('commit-msg', diff, {
      bin,
      cwd,
      timeoutMs: AIAH_PROMPT_TIMEOUT_MS,
    })
    if (run.outcome !== 'ok') {
      break
    }
    const value = run.value as { subject?: unknown | undefined }
    if (typeof value?.subject === 'string') {
      const desc = subjectDescription(value.subject)
      if (desc) {
        out.set(g.scope, desc)
      }
    }
  }
  return out
}
