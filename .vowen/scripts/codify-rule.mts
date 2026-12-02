#!/usr/bin/env node
/*
 * @file Resolve a recorded MEMORY lesson into its two canonical code surfaces
 *   via the vowen-lib AI helper — so nobody hand-juggles the 40KB CLAUDE.md
 *   byte budget or the defer-to-docs split again. The flow is: (1) record the
 *   lesson as a memory file (frontmatter + the _why_); (2) point this script at
 *   it. The memory file IS the agent's source-of-truth context, so it knows
 *   what to write. The agent then:
 *
 *   1. Adds a TERSE one-line `-` bullet to the right CLAUDE.md section (the `## 📚
 *      Vowen Standards` vowen block for `--section vowen`, or the `## 🏗️
 *      …-Specific` postamble for `--section repo`), pointing at the doc.
 *   2. Creates, or extends, the detail doc at
 *      `docs/{vowen,repo}/agents.md/<topic>.md` from the memory's content. The
 *      agent owns the hard part: keeping the CLAUDE.md edit under the 40KB cap
 *      (claude-md-size-guard) and the per-section ≤8-line cap
 *      (claude-md-section-size-guard) by writing the bullet tersely and pushing
 *      all prose into the doc. Lockdown per the four-flag Programmatic-Claude
 *      rule via AI_PROFILE.create (Edit + Write, no Bash). Default dry-run;
 *      `--apply` writes. Usage: node .vowen/scripts/codify-rule.mts --memory
 *      <path/to/memory.md> [--section vowen|repo] [--topic <kebab-name>]
 *      [--apply] --section + --topic are inferred from the memory frontmatter
 *      when omitted (type: feedback|project → vowen; the memory `name:` slug →
 *      topic).
 */

import { Buffer } from 'node:buffer'
import { abortScript } from './process/script-result.mts'
import { getScriptArgs } from './process/script-output.mts'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { AI_PROFILE } from 'ai/profiles.mjs'
import { spawnAiAgent } from 'ai/spawn.mjs'
import { discoverAiAgents } from 'ai/discover.mjs'
import {
  FLOOR_EFFORT,
  FLOOR_MODEL,
  SUB_FLOOR_EFFORT,
  SUB_FLOOR_MODELS,
} from './lib/known-models.mts'
import { getScriptLogger } from './process/script-output.mts'

import type { AiAgentName, AiEffort } from 'ai/types.mjs'

import { REPO_ROOT } from './paths.mts'
import { isMainModule } from './process/is-main-module.mts'
import { runMain } from './process/main/run.mts'

import type { ScriptMeta } from './process/main/run.mts'

const logger = getScriptLogger()

export const MAX_AGENTS_MD_BYTES = 40_960
export const MAX_SECTION_BODY_LINES = 8
const MAX_DETERMINISTIC_BULLET_DESC = 160

export interface CodifyArgs {
  apply: boolean
  // The recorded memory file: frontmatter + the *why*. The agent's context.
  memory: string
  memoryPath: string
  section: 'vowen' | 'repo'
  topic: string
}

export interface AgentsMdCapsResult {
  readonly bytes: number
  readonly ok: boolean
  readonly oversizedSections: ReadonlyArray<{
    readonly heading: string
    readonly lines: number
  }>
}

export type DeterministicCodifyResult =
  | {
      readonly agentsContent: string
      readonly agentsPath: string
      readonly bullet: string
      readonly docContent: string
      readonly docPath: string
      readonly ok: true
    }
  | {
      readonly ok: false
      readonly reason: string
    }

// Floor tier fallback (haiku / low) when deterministic codification cannot
// safely apply (e.g. missing description or cap-exceeded prose folding).
const MODEL = FLOOR_MODEL
const EFFORT = FLOOR_EFFORT

export interface CodifyRung {
  readonly agent: AiAgentName
  readonly effort: AiEffort
  readonly model: string
}

/**
 * Latency-first single-rung selection for codify-rule when the `$0`
 * deterministic fast path cannot safely apply:
 *
 * - Prefer direct Claude Haiku (`FLOOR_MODEL` / `FLOOR_EFFORT`) when installed
 *   so we never stall walking slow sequential multi-provider chains.
 * - On Claude-less machines, pick the single fastest available fallback CLI
 *   (`codex`, else `opencode`).
 */
export function codifyRungs(
  discovered: Readonly<Partial<Record<AiAgentName, string>>>,
): CodifyRung[] {
  if (discovered.claude) {
    return [
      {
        agent: 'claude',
        effort: EFFORT,
        model: MODEL,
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

// Strip the leading YAML frontmatter block (`---\n…\n---`) and return the body.
export function stripFrontmatter(memory: string): string {
  return memory.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim()
}

// Convert a kebab-case topic slug (`no-network-tests`) into a title heading.
function titleFromTopic(topic: string): string {
  return topic
    .split('-')
    .filter(Boolean)
    .map(word => word[0]!.toUpperCase() + word.slice(1))
    .join(' ')
}

// Deterministically verify both CLAUDE.md / AGENTS.md size budgets:
//   1. Whole-file size <= 40960 bytes (claude-md-size-guard)
//   2. Every `###` section body <= 8 non-empty lines (claude-md-section-size-guard)
export function checkAgentsMdCaps(content: string): AgentsMdCapsResult {
  const bytes = Buffer.byteLength(content, 'utf8')
  const oversizedSections: Array<{ heading: string; lines: number }> = []
  const lines = content.split(/\r?\n/)
  let activeHeading: string | undefined
  let bodyLines = 0

  const flush = (): void => {
    if (activeHeading !== undefined && bodyLines > MAX_SECTION_BODY_LINES) {
      oversizedSections.push({ heading: activeHeading, lines: bodyLines })
    }
  }

  for (let i = 0, { length } = lines; i < length; i += 1) {
    const trimmed = lines[i]!.trim()
    if (/^###\s+/.test(trimmed)) {
      flush()
      activeHeading = trimmed
      bodyLines = 0
      continue
    }
    if (
      /^##?\s+/.test(trimmed) ||
      trimmed === '</details>' ||
      trimmed.startsWith('<!-- </vowen')
    ) {
      flush()
      activeHeading = undefined
      bodyLines = 0
      continue
    }
    if (activeHeading !== undefined && trimmed !== '') {
      bodyLines += 1
    }
  }
  flush()

  return {
    bytes,
    ok: bytes <= MAX_AGENTS_MD_BYTES && oversizedSections.length === 0,
    oversizedSections,
  }
}

// Build a deterministic terse bullet when frontmatter provides a concise
// single-line `description:`. Returns undefined when summarization is needed.
export function buildDeterministicBullet(args: CodifyArgs): string | undefined {
  const rawDesc = frontmatterValue(args.memory, 'description')
  if (!rawDesc) {
    return undefined
  }
  const desc = rawDesc
    .replace(/^['"]|['"]$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!desc || desc.length > MAX_DETERMINISTIC_BULLET_DESC) {
    return undefined
  }
  const sentence = /[.!?]$/.test(desc) ? desc : `${desc}.`
  const docRel = `docs/${args.section}/agents.md/${args.topic}.md`
  return `- ${sentence} [\`${args.topic}\`](${docRel})`
}

// Render the detail doc content deterministically from the memory body,
// creating a new markdown document or appending to an existing one idempotently.
export function renderDetailDoc(
  args: CodifyArgs,
  existingContent?: string,
): string {
  const body = stripFrontmatter(args.memory)
  const heading = `# ${titleFromTopic(args.topic)}`
  if (!existingContent || !existingContent.trim()) {
    return `${heading}\n\n${body}\n`
  }
  if (body && existingContent.includes(body)) {
    return existingContent
  }
  const trimmed = existingContent.trimEnd()
  return `${trimmed}\n\n${body}\n`
}

function insertBulletIntoAgentsMd(
  content: string,
  section: 'vowen' | 'repo',
  bullet: string,
  docRel: string,
): string | undefined {
  if (content.includes(`(${docRel})`)) {
    return content
  }
  if (section === 'vowen') {
    // Prefer inserting inside the canonical `<!-- </vowen> -->` /
    // `<!-- </vowen-canonical> -->` marker so synced bullets never land
    // outside the canonical slice when `</details>` follows the marker.
    const markerMatch = /\r?\n<!-- <\/vowen(?:-canonical)?> -->/.exec(content)
    if (markerMatch) {
      const before = content.slice(0, markerMatch.index).trimEnd()
      const after = content.slice(markerMatch.index)
      return `${before}\n${bullet}\n${after}`
    }
    const detailsClose = content.indexOf('\n</details>')
    if (detailsClose !== -1) {
      const before = content.slice(0, detailsClose).trimEnd()
      const after = content.slice(detailsClose)
      return `${before}\n${bullet}\n${after}`
    }
    return undefined
  }
  // Repo section: insert inside the `## 🏗️` section (before its `</details>`
  // when wrapped in a fold, otherwise at the end of the section).
  const repoHeading = /^##\s+🏗️[^\n]*$/m.exec(content)
  if (!repoHeading) {
    return undefined
  }
  const afterHeading = repoHeading.index + repoHeading[0].length
  const nextH2 = content.slice(afterHeading).search(/\n##\s+/)
  const sectionEnd = nextH2 === -1 ? content.length : afterHeading + nextH2
  const repoSlice = content.slice(afterHeading, sectionEnd)
  const repoDetailsClose = repoSlice.indexOf('\n</details>')
  const insertAt =
    repoDetailsClose !== -1 ? afterHeading + repoDetailsClose : sectionEnd
  const before = content.slice(0, insertAt).trimEnd()
  const after = content.slice(insertAt)
  return `${before}\n${bullet}\n${after ? `${after.replace(/^\n*/, '\n')}` : ''}`
}

// Attempt a `$0` deterministic codification before ever spawning an LLM:
// extract frontmatter, render the detail doc, insert the one-line bullet into
// the canonical section, and verify both the 40KB file cap and 8-line `###`
// section cap. Returns `{ ok: false, reason }` whenever an LLM is genuinely
// needed (missing concise description, unrecognized section layout, or cap
// overflow requiring prose compression).
export function tryDeterministicCodify(
  args: CodifyArgs,
  repoRoot = REPO_ROOT,
): DeterministicCodifyResult {
  const bullet = buildDeterministicBullet(args)
  if (!bullet) {
    return {
      ok: false,
      reason:
        'memory frontmatter lacks a concise description: — falling back to floor LLM',
    }
  }
  const docRel = `docs/${args.section}/agents.md/${args.topic}.md`
  const claudeRel =
    args.section === 'vowen'
      ? 'packages/ai/catalog/guidance/AGENTS.md'
      : 'AGENTS.md'
  const agentsPath = path.join(repoRoot, claudeRel)
  if (!existsSync(agentsPath)) {
    return { ok: false, reason: `${claudeRel} does not exist` }
  }
  const existingAgents = readFileSync(agentsPath, 'utf8')
  const nextAgents = insertBulletIntoAgentsMd(
    existingAgents,
    args.section,
    bullet,
    docRel,
  )
  if (nextAgents === undefined) {
    return {
      ok: false,
      reason: `no recognized ${args.section} section anchor in ${claudeRel}`,
    }
  }
  const caps = checkAgentsMdCaps(nextAgents)
  if (!caps.ok) {
    return {
      ok: false,
      reason: `size cap exceeded (${caps.bytes}/${MAX_AGENTS_MD_BYTES} bytes, ${caps.oversizedSections.length} oversized ### section(s)) — falling back to floor LLM`,
    }
  }
  const docPath = path.join(repoRoot, docRel)
  const existingDoc = existsSync(docPath)
    ? readFileSync(docPath, 'utf8')
    : undefined
  const docContent = renderDetailDoc(args, existingDoc)
  return {
    agentsContent: nextAgents,
    agentsPath,
    bullet,
    docContent,
    docPath,
    ok: true,
  }
}

// Pull a `key: value` from a memory file's YAML frontmatter (top `---`…`---`
// block). The key may sit nested under `metadata:`. Returns undefined when
// absent. Tolerant — memory files are small + hand-authored, not arbitrary YAML.
export function frontmatterValue(
  memory: string,
  key: string,
): string | undefined {
  // Capture the leading `---\n … \n---` frontmatter block (LF or CRLF).
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(memory)
  if (!fm) {
    return undefined
  }
  // Match `  <key>: <value>` on any frontmatter line; capture the trimmed value.
  const re = new RegExp(`^\\s*${key}:\\s*(.+)$`, 'm')
  const m = re.exec(fm[1]!)
  return m ? m[1]!.trim() : undefined
}

// The raw flags `parseArgs` reads off argv, before any file read or inference.
interface CodifyFlags {
  apply: boolean
  memoryPath: string | undefined
  sectionArg: 'vowen' | 'repo' | undefined
  topicArg: string | undefined
}

// Scan argv for the four `codify-rule` flags. An unrecognized token is ignored,
// and a `--section` that is neither `vowen` nor `repo` exits non-zero here
// rather than being carried forward as an invalid scope.
function scanCodifyFlags(argv: readonly string[]): CodifyFlags {
  let apply = false
  let memoryPath: string | undefined
  let sectionArg: 'vowen' | 'repo' | undefined
  let topicArg: string | undefined
  for (let i = 0, { length } = argv; i < length; i += 1) {
    const arg = argv[i]!
    if (arg === '--apply') {
      apply = true
    } else if (arg === '--memory') {
      memoryPath = argv[++i]
    } else if (arg === '--section') {
      const v = argv[++i]
      if (v !== 'vowen' && v !== 'repo') {
        logger.fail(`--section must be 'vowen' or 'repo' (saw ${String(v)})`)
        abortScript(1)
      }
      sectionArg = v
    } else if (arg === '--topic') {
      topicArg = argv[++i]
    }
  }
  return { apply, memoryPath, sectionArg, topicArg }
}

export function parseArgs(argv: readonly string[]): CodifyArgs {
  const { apply, memoryPath, sectionArg, topicArg } = scanCodifyFlags(argv)
  if (!memoryPath || !existsSync(memoryPath)) {
    logger.fail(
      `--memory must point at an existing memory file (saw ${String(memoryPath)})`,
    )
    abortScript(1)
  }
  const memory = readFileSync(memoryPath, 'utf8')
  if (!memory.trim()) {
    logger.fail(`Memory file is empty: ${memoryPath}`)
    abortScript(1)
  }
  // Infer section from the memory `type` when --section is omitted: feedback /
  // project lessons are vowen-wide disciplines by default; reference notes are
  // repo-scoped. Force with --section.
  const memType = frontmatterValue(memory, 'type')
  const section: 'vowen' | 'repo' =
    sectionArg ?? (memType === 'reference' ? 'repo' : 'vowen')
  // Infer topic from the memory `name:` slug (strip a feedback_/project_ prefix,
  // underscores → hyphens) when --topic is omitted.
  const rawName = frontmatterValue(memory, 'name') ?? ''
  const topic =
    topicArg ??
    rawName
      .replace(/^(?:feedback|project|reference|user)[_-]/, '')
      .replaceAll('_', '-')
  if (!topic || !/^[a-z][a-z0-9-]*$/.test(topic)) {
    logger.fail(
      `Could not derive a kebab topic (memory name=${String(rawName)}); pass --topic <kebab-name>.`,
    )
    abortScript(1)
  }
  return { apply, memory, memoryPath, section, topic }
}

// The CLAUDE.md section to append the bullet under, by scope.
function sectionAnchor(section: 'vowen' | 'repo'): string {
  return section === 'vowen'
    ? 'the `## 📚 Vowen Standards` vowen-canonical block (between the `<vowen-canonical>` markers)'
    : 'the `## 🏗️ …-Specific` project section (the repo-owned postamble, OUTSIDE the `<vowen-canonical>` markers)'
}

export function buildPrompt(args: CodifyArgs): string {
  const docRel = `docs/${args.section}/agents.md/${args.topic}.md`
  const claudeRel =
    args.section === 'vowen'
      ? 'packages/ai/catalog/guidance/AGENTS.md'
      : 'AGENTS.md'
  return [
    'You are codifying ONE recorded lesson into its two canonical code surfaces. The MEMORY below is your source of truth — it captures the rule AND the *why*. Make exactly two edits and nothing else.',
    '',
    `1. In ${claudeRel}, inside ${sectionAnchor(args.section)}, add a single terse \`-\` bullet (or fold into the nearest related bullet) that states the rule in ONE line and links to the detail doc \`${docRel}\`. HARD CONSTRAINT: the whole file must stay UNDER 40960 bytes and every \`###\` section body must stay ≤8 lines — so the bullet is a pointer + one-line "why", never the full prose. BIAS HARD TOWARD THE DOC: CLAUDE.md is an INDEX, not a manual — push every word of detail into \`docs/{vowen,repo}/agents.md/*\` and leave only the one-line rule + doc link behind. When a \`###\` section is already dense, prefer COLLAPSING its prose bullets into a compact reference list of \`[topic](docs/${args.section}/agents.md/<topic>.md)\` links (the detail already lives in those docs) rather than carrying the prose inline; if the section is near the cap, tighten or relocate neighboring wording into its doc to make room — never exceed the cap. Use the vowen voice (imperative, terse, 🚨 only for hard rules). Drop the memory's frontmatter, dates/SHAs/percentages, and any machine-local paths from what you write (generic, timeless phrasing).`,
    `2. Create or extend ${docRel} with the lesson as well-structured markdown (lowercase-kebab filename; level-1 title; sections for What / Why / How to apply / Enforcement). This doc is where all the prose lives — expand the memory's "why" + "how to apply" into full guidance. Keep it generic (no dates/SHAs/personal paths).`,
    '',
    '--- MEMORY (source of truth; do NOT copy verbatim — resolve it into the two surfaces) ---',
    args.memory.trim(),
    '--- END MEMORY ---',
    '',
    'Do not touch any other file. Do not run any command. After both edits, stop.',
  ].join('\n')
}

export async function main(repoRoot = REPO_ROOT): Promise<void> {
  const args = parseArgs(getScriptArgs())
  const docRel = `docs/${args.section}/agents.md/${args.topic}.md`
  const claudeRel =
    args.section === 'vowen'
      ? 'packages/ai/catalog/guidance/AGENTS.md'
      : 'AGENTS.md'
  const deterministic = tryDeterministicCodify(args, repoRoot)

  logger.log(`codify-rule: section=${args.section} topic=${args.topic}`)
  logger.log(`  AGENTS.md:  ${claudeRel} (add/fold a terse bullet)`)
  logger.log(`  detail doc: ${docRel} (create/extend)`)

  if (!args.apply) {
    logger.log('')
    if (deterministic.ok) {
      logger.log(
        'DRY RUN (deterministic $0 path) — pass --apply to write directly without spawning an LLM:',
      )
      logger.log(`  bullet: ${deterministic.bullet}`)
      return
    }
    logger.log(
      `DRY RUN (${deterministic.reason}) — pass --apply to spawn the floor agent. Prompt preview:`,
    )
    logger.log('')
    logger.log(buildPrompt(args))
    return
  }

  if (deterministic.ok) {
    mkdirSync(path.dirname(deterministic.docPath), { recursive: true })
    writeFileSync(deterministic.docPath, deterministic.docContent, 'utf8')
    writeFileSync(deterministic.agentsPath, deterministic.agentsContent, 'utf8')
    logger.log(
      `Codified ${args.topic} deterministically ($0): bullet in ${claudeRel} + detail in ${docRel}. Review the diff, then commit + sync.`,
    )
    return
  }

  const prompt = buildPrompt(args)
  const discovered = await discoverAiAgents({ repoRoot })
  const rungs = codifyRungs(discovered)
  if (rungs.length === 0) {
    logger.fail(
      'claude CLI not on PATH (and no opencode/codex sub-floor CLI found) — cannot codify. Install one or run dry.',
    )
    process.exitCode = 1
    return
  }

  // AI_PROFILE.create: Edit + Write, must create the doc, NO Bash — the
  // four-flag lockdown the Programmatic-Claude rule mandates. Route directly to
  // the single lowest-latency available CLI (`claude` Haiku/low when installed)
  // when deterministic insertion cannot safely apply.
  const rung = rungs[0]!
  const { exitCode, stderr } = await spawnAiAgent({
    ...AI_PROFILE.create,
    agent: rung.agent,
    cwd: repoRoot,
    effort: rung.effort,
    model: rung.model,
    prompt,
    timeoutMs: 5 * 60 * 1000,
  })
  if (exitCode === 0) {
    logger.log(
      `Codified ${args.topic}: bullet in ${claudeRel} + detail in ${docRel}. Review the diff, then commit + sync.`,
    )
    return
  }
  logger.fail(`codify agent exited ${exitCode}: ${stderr.slice(0, 800)}`)
  process.exitCode = 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'resolves a recorded memory lesson into a CLAUDE.md bullet plus its detail doc via the AI helper',
  help: `Usage: node .vowen/scripts/codify-rule.mts --memory <path/to/memory.md> [flags]

  --memory <path>        the recorded memory file the agent works from (required)
  --section vowen|repo   target CLAUDE.md section; inferred from frontmatter when omitted
  --topic <kebab-name>   detail-doc topic slug; inferred from the memory name when omitted
  --apply                write the edits (default is dry-run)`,
  json: 'result',
  intents: [
    'codify memory lesson into claude md rule',
    'turn memory into agents doc rule',
  ],
}

// Entrypoint-guarded: importing this module (unit tests of its exported
// helpers) must not execute the script.
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
