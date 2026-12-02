#!/usr/bin/env node
/**
 * @file Enforce root `README.md` hygiene under code-is-law: require a
 *   top-level `#` heading, reject bare `[here]` / `[click here]` links, and
 *   verify relative local file links resolve on disk.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

export interface ReadmeViolation {
  line: number
  rule:
    | 'readme-missing-h1'
    | 'readme-bare-here-link'
    | 'readme-broken-local-link'
  message: string
}

export interface ReadmeCheckSummary {
  ok: boolean
  present: boolean
  violations: ReadmeViolation[]
}

const BARE_HERE_RE = /\[(?:click\s+here|here)\]\(/iu
const MD_LINK_RE = /!?\[[^\]]*\]\(([^)\s]+)\)/gu

export function checkReadmeText(
  rootDir: string,
  markdown: string,
): ReadmeViolation[] {
  const violations: ReadmeViolation[] = []
  const stripped = markdown.replace(/```[\s\S]*?```/gu, match =>
    match.replace(/[^\n]/gu, ''),
  )
  const lines = stripped.split('\n')
  const hasH1 = lines.some(line => /^#\s+\S/u.test(line))
  if (!hasH1) {
    violations.push({
      line: 1,
      rule: 'readme-missing-h1',
      message: 'README.md must include a top-level `# <Title>` heading.',
    })
  }

  for (let index = 0, { length } = lines; index < length; index += 1) {
    const line = lines[index]!
    if (BARE_HERE_RE.test(line)) {
      violations.push({
        line: index + 1,
        rule: 'readme-bare-here-link',
        message:
          'Avoid bare `[here]` or `[click here]` link text in README.md; use descriptive link text.',
      })
    }
    for (const match of line.matchAll(MD_LINK_RE)) {
      const rawTarget = match[1]!.split('#')[0]!.split('?')[0]!
      if (
        !rawTarget ||
        rawTarget.startsWith('http://') ||
        rawTarget.startsWith('https://') ||
        rawTarget.startsWith('mailto:') ||
        rawTarget.startsWith('data:') ||
        rawTarget.startsWith('/')
      ) {
        continue
      }
      if (!existsSync(path.resolve(rootDir, rawTarget))) {
        violations.push({
          line: index + 1,
          rule: 'readme-broken-local-link',
          message: `Broken local link "${rawTarget}" in README.md.`,
        })
      }
    }
  }
  return violations
}

export function checkReadme(rootDir = REPO_ROOT): ReadmeCheckSummary {
  const readmePath = path.resolve(rootDir, 'README.md')
  if (!existsSync(readmePath)) {
    return { ok: true, present: false, violations: [] }
  }
  const violations = checkReadmeText(rootDir, readFileSync(readmePath, 'utf8'))
  return {
    ok: violations.length === 0,
    present: true,
    violations,
  }
}

export function runCheckReadmeCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkReadme(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      summary.present
        ? 'README.md check passed.'
        : 'README.md check passed (no README.md present).',
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] README.md:${v.line}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Validate root README.md has a top-level heading, descriptive link text, and valid local relative links',
  help: 'Usage: node check-readme.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckReadmeCli, meta)
}
