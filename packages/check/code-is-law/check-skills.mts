#!/usr/bin/env node
/**
 * @file Enforce Agent Skills hygiene across skill catalogs: every skill dir
 *   must contain SKILL.md with valid frontmatter (matching name, non-empty
 *   description), consistent mcp-expose/internal flags, no symlinks, and no
 *   broken relative markdown links.
 */

import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'

import {
  isCleanBlobCacheDisabled,
  loadSkillsCache,
  saveSkillsCache,
} from './blob-cache.mts'
import type { SkillsCacheState } from './blob-cache.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import {
  getActiveRepoFileIndex,
  getGitDirtyFiles,
  getGitTrackedFileSet,
  readFlagValue,
  readTextCached,
  toPosix,
} from './shared.mts'

export interface SkillViolation {
  skill: string
  rule:
    | 'missing-skill-md'
    | 'missing-frontmatter'
    | 'name-mismatch'
    | 'missing-description'
    | 'conflicting-mcp-expose'
    | 'skill-symlink'
    | 'broken-skill-link'
    | 'non-kebab-skill-dir'
    | 'empty-skill-body'
  path: string
  message: string
}

export interface SkillsCheckSummary {
  ok: boolean
  checkedSkills: number
  violations: SkillViolation[]
}

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---/u
const MD_LINK_RE = /\[[^\]]+\]\(([^)\s]+)\)/gu
const KEBAB_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u

function stripQuotes(raw: string): string {
  const trimmed = raw.trim()
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

export function parseSkillFrontmatter(markdown: string): {
  name?: string
  description?: string
  internal?: string
  mcpExpose?: string
} | null {
  const match = FRONTMATTER_RE.exec(markdown)
  if (!match?.[1]) {
    return null
  }
  const fields: {
    name?: string
    description?: string
    internal?: string
    mcpExpose?: string
  } = {}
  for (const line of match[1].split('\n')) {
    const kv = /^\s*([a-zA-Z0-9_-]+)\s*:\s*(.+?)\s*$/u.exec(line)
    if (!kv) {
      continue
    }
    const key = kv[1]!
    const value = stripQuotes(kv[2]!)
    if (key === 'name' && !fields.name) {
      fields.name = value
    } else if (key === 'description' && !fields.description) {
      fields.description = value
    } else if (key === 'internal') {
      fields.internal = value
    } else if (key === 'mcp-expose') {
      fields.mcpExpose = value
    }
  }
  return fields
}

function findSymlinks(
  rootDir: string,
  currentDir: string,
  relDir: string,
  out: string[],
): void {
  const index = getActiveRepoFileIndex(rootDir)
  if (index) {
    if (index.symlinks.length === 0) {
      return
    }
    const prefix = `${relDir}/`
    for (const sym of index.symlinks) {
      if (sym.startsWith(prefix)) {
        out.push(sym)
      }
    }
    return
  }
  const entries = readdirSync(currentDir, { withFileTypes: true }).toSorted(
    (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
  )
  for (const entry of entries) {
    const full = path.join(currentDir, entry.name)
    const childRel = `${relDir}/${entry.name}`
    if (entry.isSymbolicLink()) {
      out.push(childRel)
    } else if (entry.isDirectory()) {
      findSymlinks(rootDir, full, childRel, out)
    }
  }
}

function extractRelativeLinks(body: string): string[] {
  if (!body.includes('](')) {
    return []
  }
  const links: string[] = []
  const stripped = body
    .replace(/```[\s\S]*?```/gu, '')
    .replace(/`[^`\n]+`/gu, ' ')
  for (const match of stripped.matchAll(MD_LINK_RE)) {
    const rawTarget = match[1]!.split('#')[0]!
    if (
      !rawTarget ||
      rawTarget.startsWith('http://') ||
      rawTarget.startsWith('https://') ||
      rawTarget.startsWith('mailto:') ||
      rawTarget.startsWith('skill://') ||
      rawTarget.startsWith('/')
    ) {
      continue
    }
    links.push(rawTarget)
  }
  return links
}

function verifyRelativeLinks(
  skillSlug: string,
  skillDir: string,
  relSkillDir: string,
  relLinks: readonly string[],
  rootDir: string,
): SkillViolation[] {
  if (relLinks.length === 0) {
    return []
  }
  const index = getActiveRepoFileIndex(rootDir)
  const violations: SkillViolation[] = []
  for (const rawTarget of relLinks) {
    let targetExists: boolean
    if (index) {
      const normalized = path.posix
        .normalize(`${relSkillDir}/${rawTarget}`)
        .replace(/\/+$/u, '')
      targetExists =
        !normalized.startsWith('..') &&
        (index.fileSet.has(normalized) || index.dirChildren.has(normalized))
          ? true
          : existsSync(path.resolve(skillDir, rawTarget))
    } else {
      targetExists = existsSync(path.resolve(skillDir, rawTarget))
    }
    if (!targetExists) {
      violations.push({
        skill: skillSlug,
        rule: 'broken-skill-link',
        path: `${relSkillDir}/SKILL.md`,
        message: `Broken relative link "${rawTarget}" in ${skillSlug}/SKILL.md.`,
      })
    }
  }
  return violations
}

function checkSingleSkill(
  rootDir: string,
  skillDir: string,
  relSkillDir: string,
  slug: string,
  skillsCache?: SkillsCacheState,
): SkillViolation[] {
  const violations: SkillViolation[] = []
  const symlinks: string[] = []
  findSymlinks(rootDir, skillDir, relSkillDir, symlinks)
  for (const sym of symlinks) {
    violations.push({
      skill: slug,
      rule: 'skill-symlink',
      path: sym,
      message: `Skill "${slug}" contains symlink "${sym}".`,
    })
  }
  const skillMdPath = path.join(skillDir, 'SKILL.md')
  const relSkillMd = `${relSkillDir}/SKILL.md`
  if (!KEBAB_SLUG_RE.test(slug)) {
    violations.push({
      skill: slug,
      rule: 'non-kebab-skill-dir',
      path: relSkillDir,
      message: `Skill directory "${slug}" must use lowercase-with-hyphens naming.`,
    })
  }
  const index = getActiveRepoFileIndex(rootDir)
  const hasSkillMd = index
    ? index.fileSet.has(relSkillMd)
    : existsSync(skillMdPath)
  if (!hasSkillMd) {
    violations.push({
      skill: slug,
      rule: 'missing-skill-md',
      path: relSkillDir,
      message: `Skill directory "${slug}" has no SKILL.md.`,
    })
    return violations
  }
  const oid =
    skillsCache && index?.dirtyFiles && !index.dirtyFiles.has(relSkillMd)
      ? index.gitSnapshot?.blobOids?.get(relSkillMd)
      : undefined
  const cachedSkill = oid ? skillsCache?.entries.get(oid) : undefined
  if (cachedSkill && cachedSkill.slug === slug) {
    violations.push(
      ...verifyRelativeLinks(
        slug,
        skillDir,
        relSkillDir,
        cachedSkill.relLinks,
        rootDir,
      ),
    )
    return violations
  }
  const text = readTextCached(rootDir, relSkillMd)
  const fm = parseSkillFrontmatter(text)
  if (!fm) {
    violations.push({
      skill: slug,
      rule: 'missing-frontmatter',
      path: relSkillMd,
      message: `Skill "${slug}" is missing YAML frontmatter.`,
    })
    return violations
  }
  const startCount = violations.length
  if (fm.name !== slug) {
    violations.push({
      skill: slug,
      rule: 'name-mismatch',
      path: relSkillMd,
      message: `Frontmatter name "${fm.name ?? ''}" does not match directory "${slug}".`,
    })
  }
  if (!fm.description) {
    violations.push({
      skill: slug,
      rule: 'missing-description',
      path: relSkillMd,
      message: `Skill "${slug}" is missing a frontmatter description.`,
    })
  }
  if (fm.mcpExpose === 'true' && fm.internal !== 'false') {
    violations.push({
      skill: slug,
      rule: 'conflicting-mcp-expose',
      path: relSkillMd,
      message: `Skill "${slug}" sets mcp-expose: true without internal: "false".`,
    })
  }
  const body = text.replace(FRONTMATTER_RE, '')
  if (!body.trim()) {
    violations.push({
      skill: slug,
      rule: 'empty-skill-body',
      path: relSkillMd,
      message: `Skill "${slug}" SKILL.md has an empty instruction body after frontmatter.`,
    })
  }
  const relLinks = extractRelativeLinks(body)
  if (oid && skillsCache && violations.length === startCount) {
    skillsCache.entries.set(oid, { slug, relLinks })
    skillsCache.dirty = true
  }
  violations.push(
    ...verifyRelativeLinks(slug, skillDir, relSkillDir, relLinks, rootDir),
  )
  return violations
}

export function checkSkillsCatalog(
  rootDir = REPO_ROOT,
  options: { roots?: readonly string[] } = {},
): SkillsCheckSummary {
  const roots = options.roots ?? ['packages/ai/catalog/skills/vowen', 'skills']
  const index = getActiveRepoFileIndex(rootDir)
  let skillsCache: SkillsCacheState | undefined
  if (index && !isCleanBlobCacheDisabled() && getGitTrackedFileSet(rootDir)) {
    getGitDirtyFiles(rootDir)
    if (!index.skillsCache) {
      index.skillsCache = loadSkillsCache(rootDir)
    }
    skillsCache = index.skillsCache
  }
  const violations: SkillViolation[] = []
  let checkedSkills = 0
  for (const relRoot of roots) {
    const absRoot = path.resolve(rootDir, relRoot)
    if (!existsSync(absRoot)) {
      continue
    }
    const entries = readdirSync(absRoot, { withFileTypes: true }).toSorted(
      (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
    )
    const normalizedRoot = toPosix(relRoot).replace(/\/+$/u, '')
    for (const entry of entries) {
      if (entry.name.startsWith('_') || entry.name.startsWith('.')) {
        continue
      }
      if (!entry.isDirectory() || entry.isSymbolicLink()) {
        continue
      }
      const skillDir = path.join(absRoot, entry.name)
      const relSkillDir = `${normalizedRoot}/${entry.name}`
      checkedSkills += 1
      violations.push(
        ...checkSingleSkill(
          rootDir,
          skillDir,
          relSkillDir,
          entry.name,
          skillsCache,
        ),
      )
    }
  }
  if (skillsCache) {
    saveSkillsCache(rootDir, skillsCache)
  }
  return {
    ok: violations.length === 0,
    checkedSkills,
    violations,
  }
}

export function runCheckSkillsCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const rootsRaw = readFlagValue(args, '--roots')
  const roots = rootsRaw
    ? rootsRaw
        .split(',')
        .map(item => item.trim())
        .filter(Boolean)
    : undefined
  const summary = checkSkillsCatalog(rootDir, roots ? { roots } : {})
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Skills catalog check passed (${summary.checkedSkills} skill(s) verified).`,
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] ${v.skill} (${v.path}): ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Verify SKILL.md frontmatter, mcp-expose/internal consistency, symlink absence, and relative links',
  help: 'Usage: node check-skills.mts [--roots a,b] [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckSkillsCli, meta)
}
