#!/usr/bin/env node
/*
 * @file `check --all` gate: the root `.gitignore` opens deny-by-default, and
 *   every later bare deny line earns its place. See
 *   docs/vowen/agents.md/single-gitignore.md.
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'

import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { getScriptArgs, getScriptLogger } from '../process/script-output.mts'
import { splitLines } from '../strings/lines.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

const SCRIPT_META: ScriptMeta = {
  describe:
    'Verify the root .gitignore is deny-by-default and carries no deny line that decides nothing.',
  help: 'Usage: node .vowen/scripts/check/gitignore-deny-lines-are-not-redundant.mts [--json]',
  json: 'result',
}

// Report-only: 26 of 28 members are allow-by-default, where a bare deny line
// is load-bearing. Strict once every member carries the deny-by-default header.
const MODE: 'report' | 'strict' = 'strict'

/**
 * The deny-everything pattern that opens the file.
 */
export const DENY_ALL_PATTERN = '*'

/**
 * Re-includes directories so git descends. It never makes a file tracked.
 */
export const TRAVERSAL_NEGATION = `!${DENY_ALL_PATTERN}/`

export interface GitignoreFinding {
  readonly line: number
  readonly reason: string
  readonly text: string
}

/**
 * The literal path prefix a pattern constrains.
 * `'!/.claude/hooks/'` becomes `'.claude/hooks'`.
 */
export function gitignorePatternPrefix(pattern: string): string {
  let value = pattern.trim()
  if (value.startsWith('!')) {
    value = value.slice(1)
  }
  const glob = value.search(/[*?[]/)
  if (glob !== -1) {
    value = value.slice(0, glob)
  }
  if (value.startsWith('/')) {
    value = value.slice(1)
  }
  while (value.endsWith('/')) {
    value = value.slice(0, -1)
  }
  return value
}

/**
 * True when two prefixes can constrain a common path. An empty prefix
 * constrains the whole tree.
 */
export function gitignorePrefixesOverlap(left: string, right: string): boolean {
  if (left === right || left === '' || right === '') {
    return true
  }
  return left.startsWith(`${right}/`) || right.startsWith(`${left}/`)
}

/**
 * True when `line` is a pattern rather than a comment or a blank.
 */
export function isGitignorePattern(line: string): boolean {
  const text = line.trim()
  return text !== '' && !text.startsWith('#')
}

/**
 * Every deny line that decides nothing, plus a finding when the file does not
 * open deny-by-default. Pure, so the verdict table is directly testable.
 */
export function gitignoreFindings(
  lines: readonly string[],
): readonly GitignoreFinding[] {
  const findings: GitignoreFinding[] = []
  const patterns = lines
    .map((text, index) => ({
      __proto__: null,
      line: index + 1,
      text: text.trim(),
    }))
    .filter(entry => isGitignorePattern(entry.text))
  const denyAll = patterns.findIndex(entry => entry.text === DENY_ALL_PATTERN)
  if (denyAll === -1) {
    return [
      {
        line: 1,
        reason:
          'the file does not open deny-by-default - deny everything at the top, re-include directories, then allowlist what is tracked',
        text: '',
      },
    ]
  }
  // The traversal negation re-includes directories only, so a deny line that
  // overlaps just it still decides nothing.
  const negations: string[] = []
  for (let i = denyAll + 1, { length } = patterns; i < length; i += 1) {
    const entry = patterns[i]!
    if (entry.text.startsWith('!')) {
      if (/^!\*\.[A-Za-z0-9_-]+$/u.test(entry.text)) {
        findings.push({
          line: entry.line,
          reason:
            'broad unanchored extension glob weakens deny-by-default - allow explicit tracked paths instead',
          text: entry.text,
        })
      } else if (entry.text !== TRAVERSAL_NEGATION) {
        negations.push(gitignorePatternPrefix(entry.text))
      }
      continue
    }
    const prefix = gitignorePatternPrefix(entry.text)
    const loadBearing = negations.some(negation =>
      gitignorePrefixesOverlap(prefix, negation),
    )
    if (!loadBearing) {
      findings.push({
        line: entry.line,
        reason:
          'the leading deny-everything already covers this path and no earlier negation re-includes it',
        text: entry.text,
      })
    }
  }
  return findings
}

export async function runCheck(): Promise<number> {
  const gitignorePath = path.join(REPO_ROOT, '.gitignore')
  const findings = gitignoreFindings(
    splitLines(readFileSync(gitignorePath, 'utf8')),
  )
  if (getScriptArgs().includes('--json')) {
    logger.log(JSON.stringify({ findings }, null, 2))
    return findings.length === 0 ? 0 : 1
  }
  if (findings.length === 0) {
    return 0
  }
  logger.error(`${findings.length} .gitignore deny line(s) decide nothing.`)
  logger.error('Where: .gitignore')
  logger.error('Saw: a bare deny line under a deny-by-default header')
  logger.error(
    'Fix: delete the line - the allowlist is the one place a tracked path is named',
  )
  for (const finding of findings) {
    logger.error(`  ${finding.line} ${finding.text} - ${finding.reason}`)
  }
  return MODE === 'strict' ? 1 : 0
}

if (isMainModule(import.meta.url)) {
  void (async () => {
    await runMain(runCheck, SCRIPT_META)
  })()
}
