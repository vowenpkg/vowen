// Vowen check — every skill directory is a well-formed skill.
//
// A `.claude/skills/vowen/<name>/` directory is the canonical home of a vowen
// skill. "Code is law": a skill is the DOCUMENTED layer of a discipline, so its
// SKILL.md must actually exist and carry the frontmatter the loader + the
// sibling gates rely on. This check is the structural floor:
//
//   1. The dir has a `SKILL.md`. (A dir with a `lib/` engine but no SKILL.md is
//      a half-built skill — it has no agent-facing contract, the
//      agents-skills-mirror generator can't mirror it, and a `/vowen:<name>`
//      citation to it can't resolve. This is exactly the gap that let
//      tidying-files ship an engine + test with no SKILL.md.)
//   2. The SKILL.md has frontmatter (a leading `---` … `---` block).
//   3. The frontmatter declares `name:` AND it MATCHES the directory name (the
//      loader + the mirror generator both key on name == dir).
//   4. The frontmatter declares a non-empty `description:` (the trigger text the
//      model uses to decide relevance — a skill with none is undiscoverable).
//   5. The description is short enough to fit cross-agent skill-list budgets.
//   6. The entry SKILL.md stays within the progressive-disclosure line budget;
//      detailed procedures belong in linked references.
//
// Complements: mutating-skills-have-model (model: gate) and claude-md-citations-
// resolve (every /vowen:<name> bullet resolves). Those assume a well-formed
// SKILL.md; this asserts it.
//
// `_shared` is not a skill, shared subskill libs — skipped.
//
// ERROR (exit 1): any skill dir missing SKILL.md, frontmatter, a matching name,
// a description, an oversized entry body, or a budget-sized description.
//
// Usage: node .vowen/scripts/check/skills-are-well-formed.mts [--quiet]

import { getScriptLogger } from '../process/script-output.mts'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from './debug.mts'

import { REPO_ROOT } from '../paths.mts'
import {
  CODEX_ORCHESTRATOR_SKILLS,
  CODEX_SKILLS_LIST_BUDGET,
  MANDATED_SKILL_NAME_CHARS,
  MANDATED_SKILLS_ENUMERATED,
  MANDATED_SKILLS_LIST_CHARS,
} from '../ai/client-limits.mts'
import { isMainModule } from '../process/is-main-module.mts'
// Re-exported straight from the limits registry rather than imported and
// re-listed: a pass-through that names each symbol twice is a second place for
// the set to drift.
export {
  buffered,
  CLIENT_LIMIT_BUFFER,
  CODEX_ORCHESTRATOR_SKILLS,
  CODEX_SKILL_NAME_CHARS,
  CODEX_SKILLS_LIST_BUDGET,
} from '../ai/client-limits.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'
import { sharedClaudeSkillsPath } from '../paths/util.mts'

const logger = getScriptLogger()

// Codex/OpenCode list every available skill in a fixed context slice before the
// agent can choose one, so the catalog is a shared budget rather than a per-file
// concern. Upstream states the size and the overflow behavior: the initial skills
// list gets at most 2% of the model's context window, or 8000 characters when the
// window is unknown, and past that Codex SHORTENS descriptions first, then omits
// skills from the list with a warning. Both outcomes are silent routing loss -
// a shortened description routes worse, an omitted skill never routes at all.
// (https://learn.chatgpt.com/docs/build-skills)

// The whole catalog: vowen skills plus whatever the repo adds. ONE ceiling, not
// a vowen/member split - a member's own skills share the same listing the vowen
// occupies, so splitting it only moved which repo's CI reported the overflow.
export const MAX_SKILL_CATALOG_DESCRIPTION_LENGTH = MANDATED_SKILLS_LIST_CHARS

// No separate vowen share. The split pre-allocated 600 chars to a member so
// vowen growth would fail in the vowen rather than in whichever member
// added a skill last; the allocation was arbitrary, and one ceiling is the
// thing a reader can hold. What the split was really protecting is
// ATTRIBUTION, so the overflow message still reports the vowen subtotal beside
// the total: a member can see at a glance whether its own skills tipped it.

// VOWEN-CHOSEN, and far tighter than either client. Codex hard-truncates a
// catalog description at 1024 chars with a "..." suffix
// (MAX_CATALOG_SKILL_DESCRIPTION_CHARS, codex-rs/ext/skills/src/render.rs);
// Claude enforces no per-item cap at all. Both budget the whole LISTING and
// degrade there instead: Claude at 1% of the context window x 4 bytes/token
// (8000 on a 200k window), Codex at 2% in tokens or 8000 chars when the window
// is unknown. Codex's overflow ladder is shorten-descriptions, then REMOVE
// every description ("Exceeded skills context budget. All skill descriptions
// were removed"), which leaves names with no routing information.
//
// 180 is the vowen's per-item share of that shared budget, not a client limit:
// at 86 skills the mean is 81 and the vowen tier is 32 chars from full, so one
// 1024-char description permitted upstream would eat an eighth of the catalog.
export const MAX_SKILL_DESCRIPTION_LENGTH = 180

// VOWEN-CHOSEN. No client caps SKILL.md length; this keeps an entry body
// skimmable, since the body is read in full once the skill is chosen.
export const MAX_SKILL_BODY_LINES = 500

// Vowen directory names sit far under the client cap, so a breach means a typo
// or a sentence pasted into the field. The cap and its citation live in
// _shared/client-limits.mts.
export const MAX_SKILL_NAME_LENGTH = MANDATED_SKILL_NAME_CHARS

// Codex stops listing skills past this count and says so
// ("Orchestrator skill discovery was truncated at ..."), so skill 101 exists on
// disk and is invisible to routing. A COUNT ceiling, independent of the
// character budget: a catalog can be well under 8000 chars and still lose
// entries here. The count and its citation live in _shared/client-limits.mts.
export const MAX_LISTED_SKILLS = MANDATED_SKILLS_ENUMERATED

// The loader keys on the name, so the charset is not cosmetic: upstream rejects
// anything outside lowercase letters, digits, and hyphens.
const SKILL_NAME_RE = /^[a-z0-9-]+$/

// Reserved upstream: the spec says a name cannot CONTAIN either word, and its
// examples are prefix uses (`anthropic-helper`, `claude-tools`).
const RESERVED_NAME_WORDS = ['anthropic', 'claude']

// The description is spliced into the system prompt, so a first-person opening
// reads as the assistant speaking rather than as metadata, and discovery
// degrades. Anchored at the start: "Use when the user asks…" is correct and must
// keep passing.
const FIRST_PERSON_DESCRIPTION_RE = /^\s*(?:i|we|you)\b/i

// Upstream forbids an XML tag in either field: it collides with the
// system-prompt framing the metadata is spliced into.
const XML_TAG_RE = /<[a-z][^>]*>/i

const SKILL_TIERS = ['vowen', 'repo'] as const

export interface SkillDefect {
  name: string
  reason:
    | 'no-skill-md'
    | 'no-frontmatter'
    | 'no-name'
    | 'name-mismatch'
    | 'no-description'
    | 'description-too-long'
    | 'body-too-long'
    | 'catalog-description-budget-exceeded'
    | 'listed-skill-count-exceeded'
    | 'vowen-catalog-description-budget-exceeded'
    // The upstream Agent Skills frontmatter contract.
    | 'name-too-long'
    | 'name-charset'
    | 'name-reserved'
    | 'frontmatter-xml-tag'
    | 'description-not-third-person'
  detail: string
}

/**
 * Extract the leading `---` … `---` frontmatter block of a markdown file, or
 * undefined when there isn't one. Pure — operates on the file text.
 */
export function extractFrontmatter(source: string): string | undefined {
  // Frontmatter must be the very first thing (optionally after a BOM/blank).
  const trimmed = source.replace(/^﻿/, '')
  if (!trimmed.startsWith('---')) {
    return undefined
  }
  const end = trimmed.indexOf('\n---', 3)
  if (end === -1) {
    return undefined
  }
  return trimmed.slice(trimmed.indexOf('\n') + 1, end)
}

/**
 * Read a top-level scalar frontmatter key's value, or undefined.
 */
export function frontmatterValue(
  frontmatter: string,
  key: string,
): string | undefined {
  const lines = frontmatter.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    // Top-level key, no leading whitespace, `key: value`.
    const m = new RegExp(`^${key}:[ \\t]*(.*)$`).exec(line)
    if (m) {
      // Strip one leading or trailing quote char, a YAML-style quoted scalar.
      // Described above.
      // oxlint-disable-next-line vowen/require-regex-comment -- described
      return m[1]!.trim().replace(/^['"]|['"]$/g, '')
    }
  }
  return undefined
}

/**
 * Classify a single skill dir. Returns a defect or undefined when well-formed.
 */
export function classifySkill(
  skillsDir: string,
  name: string,
): SkillDefect | undefined {
  const skillMd = path.join(skillsDir, name, 'SKILL.md')
  if (!existsSync(skillMd)) {
    return {
      name,
      reason: 'no-skill-md',
      detail: `directory has no SKILL.md (a skill needs an agent-facing contract; an engine/test alone is a half-built skill)`,
    }
  }
  const source = readFileSync(skillMd, 'utf8')
  const frontmatter = extractFrontmatter(source)
  if (frontmatter === undefined) {
    return {
      name,
      reason: 'no-frontmatter',
      detail: `SKILL.md has no leading \`---\` … \`---\` frontmatter block`,
    }
  }
  const fmName = frontmatterValue(frontmatter, 'name')
  if (!fmName) {
    return { name, reason: 'no-name', detail: `frontmatter has no \`name:\`` }
  }
  if (fmName !== name) {
    return {
      name,
      reason: 'name-mismatch',
      detail: `frontmatter \`name: ${fmName}\` does not match directory \`${name}\` (the loader + mirror key on name == dir)`,
    }
  }
  if (fmName.length > MAX_SKILL_NAME_LENGTH) {
    return {
      name,
      reason: 'name-too-long',
      detail: `frontmatter \`name:\` is ${fmName.length} chars; upstream caps it at ${MAX_SKILL_NAME_LENGTH}`,
    }
  }
  if (!SKILL_NAME_RE.test(fmName)) {
    return {
      name,
      reason: 'name-charset',
      detail: `frontmatter \`name: ${fmName}\` uses characters outside lowercase letters, digits, and hyphens, which upstream rejects`,
    }
  }
  const reserved = RESERVED_NAME_WORDS.find(word => fmName.includes(word))
  if (reserved) {
    return {
      name,
      reason: 'name-reserved',
      detail: `frontmatter \`name: ${fmName}\` contains the reserved word \`${reserved}\`; a skill named for the vendor does not load, and the failure looks like a missing skill`,
    }
  }
  const description = frontmatterValue(frontmatter, 'description')
  if (!description) {
    return {
      name,
      reason: 'no-description',
      detail: `frontmatter has no \`description:\` (the trigger text the model uses to find the skill)`,
    }
  }
  if (description.length > MAX_SKILL_DESCRIPTION_LENGTH) {
    return {
      name,
      reason: 'description-too-long',
      detail: `frontmatter \`description:\` is ${description.length} chars; keep it <= ${MAX_SKILL_DESCRIPTION_LENGTH} chars so Codex/OpenCode skill lists do not get truncated`,
    }
  }
  if (XML_TAG_RE.test(fmName) || XML_TAG_RE.test(description)) {
    return {
      name,
      reason: 'frontmatter-xml-tag',
      detail: `frontmatter \`name:\` or \`description:\` contains an XML tag, which collides with the system-prompt framing the metadata is spliced into`,
    }
  }
  if (FIRST_PERSON_DESCRIPTION_RE.test(description)) {
    return {
      name,
      reason: 'description-not-third-person',
      detail: `frontmatter \`description:\` opens in first or second person; write it in third person ("Records UI flows…", not "I can help you…") because it is injected into the system prompt and the point of view changes how reliably the skill is discovered`,
    }
  }
  const bodyLines = source.split(/\r?\n/).length
  if (bodyLines > MAX_SKILL_BODY_LINES) {
    return {
      name,
      reason: 'body-too-long',
      detail: `SKILL.md has ${bodyLines} lines; keep it <= ${MAX_SKILL_BODY_LINES} and move conditional detail into a direct references/ file`,
    }
  }
  return undefined
}

export function findSkillDefects(skillsDir: string): SkillDefect[] {
  let entries: string[]
  try {
    entries = readdirSync(skillsDir)
  } catch {
    return []
  }
  const defects: SkillDefect[] = []
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const name = entries[i]!
    if (name === '_shared' || name.startsWith('.')) {
      continue
    }
    try {
      if (!statSync(path.join(skillsDir, name)).isDirectory()) {
        continue
      }
    } catch {
      continue
    }
    const defect = classifySkill(skillsDir, name)
    if (defect) {
      defects.push(defect)
    }
  }
  defects.sort((a, b) => a.name.localeCompare(b.name))
  return defects
}

/**
 * Check every discoverable tier and enforce a catalog-wide description budget.
 */
export function findSkillCatalogDefects(skillsRoot: string): SkillDefect[] {
  const defects: SkillDefect[] = []
  let catalogDescriptionLength = 0
  // Tracked separately so an overflow names the tier that caused it.
  let vowenDescriptionLength = 0
  let listedSkillCount = 0

  for (let i = 0, { length } = SKILL_TIERS; i < length; i += 1) {
    const tier = SKILL_TIERS[i]!
    const tierDir = path.join(skillsRoot, tier)
    const tierDefects = findSkillDefects(tierDir)
    for (
      let j = 0, { length: defectCount } = tierDefects;
      j < defectCount;
      j += 1
    ) {
      const defect = tierDefects[j]!
      defects.push({ ...defect, name: `${tier}/${defect.name}` })
    }

    let names: string[]
    try {
      names = readdirSync(tierDir)
    } catch {
      continue
    }
    for (let j = 0, { length: nameCount } = names; j < nameCount; j += 1) {
      const name = names[j]!
      if (name === '_shared' || name.startsWith('.')) {
        continue
      }
      const skillMd = path.join(tierDir, name, 'SKILL.md')
      if (!existsSync(skillMd)) {
        continue
      }
      const frontmatter = extractFrontmatter(readFileSync(skillMd, 'utf8'))
      if (frontmatter === undefined) {
        continue
      }
      // Claude composes the listing entry as `${description} - ${whenToUse}`
      // when whenToUse is present (verified in the 2.1.237 bundle), so the
      // budget cost is both fields plus the 3-char joiner. Counting description
      // alone under-reports a skill that declares whenToUse, which is the one
      // way a catalog can pass here and still be truncated in the client.
      const descriptionLength =
        frontmatterValue(frontmatter, 'description')?.length ?? 0
      const whenToUse = frontmatterValue(frontmatter, 'whenToUse')
      const entryLength =
        descriptionLength + (whenToUse ? whenToUse.length + 3 : 0)
      listedSkillCount += 1
      catalogDescriptionLength += entryLength
      if (tier === 'vowen') {
        vowenDescriptionLength += entryLength
      }
    }
  }

  if (listedSkillCount > MAX_LISTED_SKILLS) {
    defects.push({
      name: 'catalog',
      reason: 'listed-skill-count-exceeded',
      detail: `${listedSkillCount} skills past the ${MAX_LISTED_SKILLS}-skill listing ceiling (Codex lists ${CODEX_ORCHESTRATOR_SKILLS}); past it a skill exists on disk and is invisible to routing. Retire one.`,
    })
  }
  if (catalogDescriptionLength > MAX_SKILL_CATALOG_DESCRIPTION_LENGTH) {
    const repoLength = catalogDescriptionLength - vowenDescriptionLength
    defects.push({
      name: 'catalog',
      reason: 'catalog-description-budget-exceeded',
      detail: `skill descriptions total ${catalogDescriptionLength} chars (vowen ${vowenDescriptionLength}, this repo ${repoLength}); keep the catalog <= ${MAX_SKILL_CATALOG_DESCRIPTION_LENGTH} chars, which holds Codex's ${CODEX_SKILLS_LIST_BUDGET}-char skills-list budget with room to spare. Past it Codex shortens descriptions, then omits skills`,
    })
  }
  return defects
}

export function main(): void {
  const quiet = process.argv.includes('--quiet')
  const skillsRoot = sharedClaudeSkillsPath(REPO_ROOT)
  const defects = findSkillCatalogDefects(skillsRoot)

  if (defects.length) {
    logger.fail(
      '[check-skills-are-well-formed] skill directory is not a well-formed skill:',
    )
    for (let i = 0, { length } = defects; i < length; i += 1) {
      const d = defects[i]!
      logger.fail(`  ${d.name} — ${d.detail}`)
    }
    process.exitCode = 1
    return
  }

  if (!quiet) {
    debugNs(
      'vowen:check',
      `[check-skills-are-well-formed] every skill has a SKILL.md with a matching name, <=${MAX_SKILL_DESCRIPTION_LENGTH}-char description, <=${MAX_SKILL_BODY_LINES}-line entry body, and <=${MAX_SKILL_CATALOG_DESCRIPTION_LENGTH}-char catalog.`,
    )
  }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'checks every skill directory is a well-formed skill',
  help: `Usage: node .vowen/scripts/check/skills-are-well-formed.mts [flags]
  --quiet  suppress the success message`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
