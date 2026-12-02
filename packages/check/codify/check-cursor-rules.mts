#!/usr/bin/env node
/**
 * @file Enforce Cursor AI rules hygiene (`.cursorrules`, `.cursor/rules/*.mdc`
 *   / `*.md`): require YAML frontmatter on `.mdc` rule files, forbid
 *   `curl|wget` shell pipes, forbid instructing agents to bypass git hooks or
 *   TLS (`--no-verify`, `NODE_TLS_REJECT_UNAUTHORIZED=0`), and forbid embedded
 *   API keys/tokens.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readRepoDirFiles, readTextCached } from './shared.mts'

export interface CursorRulesViolation {
  file: string
  line: number
  rule:
    | 'cursor-rule-missing-frontmatter'
    | 'cursor-rule-curl-pipe-shell'
    | 'cursor-rule-safety-bypass'
    | 'cursor-rule-embedded-secret'
  message: string
}

export interface CursorRulesSummary {
  ok: boolean
  checkedFiles: number
  violations: CursorRulesViolation[]
}

const FRONTMATTER_RE = /^---\r?\n[\s\S]*?\r?\n---/u
const CURL_PIPE_RE = /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh)\b/u
const SAFETY_BYPASS_RE =
  /(?:\bgit\s+(?:commit|push)\b[^\n]*--no-verify\b|\bNODE_TLS_REJECT_UNAUTHORIZED\s*=\s*0\b)/u
const SECRET_RE =
  /\b(?:AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{36}|sk-[A-Za-z0-9]{20,})\b/u

export function checkCursorRuleText(
  relFile: string,
  text: string,
): CursorRulesViolation[] {
  const violations: CursorRulesViolation[] = []
  if (relFile.endsWith('.mdc') && !FRONTMATTER_RE.test(text)) {
    violations.push({
      file: relFile,
      line: 1,
      rule: 'cursor-rule-missing-frontmatter',
      message: `${relFile} must start with YAML frontmatter (--- ... ---).`,
    })
  }
  const lines = text.split('\n')
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const line = lines[index]!
    const lineNo = index + 1
    if (CURL_PIPE_RE.test(line)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'cursor-rule-curl-pipe-shell',
        message: 'Avoid curl|sh or wget|sh instructions in Cursor rules.',
      })
    }
    if (SAFETY_BYPASS_RE.test(line)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'cursor-rule-safety-bypass',
        message:
          'Do not instruct agents to bypass git hooks (--no-verify) or TLS in Cursor rules.',
      })
    }
    if (SECRET_RE.test(line)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'cursor-rule-embedded-secret',
        message: 'Never embed API keys or tokens in Cursor rule files.',
      })
    }
  }
  return violations
}

function findCursorRuleFiles(rootDir: string): string[] {
  const found: string[] = []
  if (hasRepoFile(rootDir, '.cursorrules')) {
    found.push('.cursorrules')
  }
  const names = readRepoDirFiles(rootDir, '.cursor/rules')
  if (names) {
    for (const name of names) {
      if (name.endsWith('.mdc') || name.endsWith('.md')) {
        found.push(`.cursor/rules/${name}`)
      }
    }
  }
  return found.toSorted()
}

export function checkCursorRules(rootDir = REPO_ROOT): CursorRulesSummary {
  const files = findCursorRuleFiles(rootDir)
  const violations: CursorRulesViolation[] = []
  for (const rel of files) {
    violations.push(...checkCursorRuleText(rel, readTextCached(rootDir, rel)))
  }
  return { ok: violations.length === 0, checkedFiles: files.length, violations }
}

export function runCheckCursorRulesCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkCursorRules(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Cursor rules check passed (${summary.checkedFiles} file(s) verified).`,
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] ${v.file}:${v.line}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Enforce Cursor AI rules hygiene (.mdc frontmatter, no curl-pipe-sh, no safety bypasses or embedded secrets)',
  help: 'Usage: node check-cursor-rules.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckCursorRulesCli, meta)
}
