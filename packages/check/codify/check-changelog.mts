#!/usr/bin/env node
/**
 * @file Enforce `CHANGELOG.md` integrity when present: block empty release
 *   sections (consecutive `##` headings with no content), AI attribution, and
 *   personal filesystem paths.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface ChangelogViolation {
  line: number
  rule:
    | 'changelog-empty-section'
    | 'changelog-ai-attribution'
    | 'changelog-personal-path'
  message: string
}

export interface ChangelogCheckSummary {
  ok: boolean
  present: boolean
  violations: ChangelogViolation[]
}

const RELEASE_HEADING_RE = /^##\s+\S/u
const AI_ATTR_RE =
  /\b(?:Co-Authored-By\s*:\s*(?:Claude|ChatGPT|Copilot|Gemini)|Generated\s+(?:with|by)\s+(?:Claude|ChatGPT|Copilot|AI))\b/iu
const PERSONAL_PATH_RE =
  /(?:\/Users\/|\/home\/|[A-Z]:\\Users\\)(?!(?:example|user|dev|alice|bob|you|runner|<))[a-zA-Z0-9._-]+(?:\/|\\)/u

export function checkChangelogText(text: string): ChangelogViolation[] {
  const violations: ChangelogViolation[] = []
  const lines = text.split('\n')
  let activeHeadingLine = 0
  let activeHeadingHasBody = true

  for (let index = 0, { length } = lines; index < length; index += 1) {
    const line = lines[index]!
    const trimmed = line.trim()

    if (RELEASE_HEADING_RE.test(trimmed)) {
      if (activeHeadingLine > 0 && !activeHeadingHasBody) {
        violations.push({
          line: activeHeadingLine,
          rule: 'changelog-empty-section',
          message: `Release heading at line ${activeHeadingLine} has no changelog entries.`,
        })
      }
      activeHeadingLine = index + 1
      activeHeadingHasBody = false
    } else if (trimmed.length > 0 && activeHeadingLine > 0) {
      activeHeadingHasBody = true
    }

    if (AI_ATTR_RE.test(line)) {
      violations.push({
        line: index + 1,
        rule: 'changelog-ai-attribution',
        message: 'AI attribution is forbidden in CHANGELOG.md.',
      })
    }
    if (PERSONAL_PATH_RE.test(line)) {
      violations.push({
        line: index + 1,
        rule: 'changelog-personal-path',
        message: 'Personal filesystem path is forbidden in CHANGELOG.md.',
      })
    }
  }

  if (activeHeadingLine > 0 && !activeHeadingHasBody) {
    violations.push({
      line: activeHeadingLine,
      rule: 'changelog-empty-section',
      message: `Release heading at line ${activeHeadingLine} has no changelog entries.`,
    })
  }
  return violations
}

export function checkChangelog(rootDir = REPO_ROOT): ChangelogCheckSummary {
  if (!hasRepoFile(rootDir, 'CHANGELOG.md')) {
    return { ok: true, present: false, violations: [] }
  }
  const violations = checkChangelogText(readTextCached(rootDir, 'CHANGELOG.md'))
  return {
    ok: violations.length === 0,
    present: true,
    violations,
  }
}

export function runCheckChangelogCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkChangelog(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      summary.present
        ? 'CHANGELOG.md check passed.'
        : 'CHANGELOG.md check passed (no CHANGELOG.md present).',
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] CHANGELOG.md:${v.line}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Validate CHANGELOG.md has no empty release sections, AI attribution, or personal paths',
  help: 'Usage: node check-changelog.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckChangelogCli, meta)
}
