#!/usr/bin/env node
/**
 * @file Enforce Vowen Conventional Commits and zero-AI-attribution rules:
 *   `<type>(<scope>): <lowercase description>`, no WIP/fixup/squash prefixes,
 *   and no AI attribution trailers or signatures.
 */

import { readFileSync } from 'node:fs'

import { isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { readFlagValue } from './shared.mts'

export interface CommitMessageViolation {
  rule:
    | 'empty-commit-message'
    | 'commit-wip-or-fixup'
    | 'invalid-conventional-commit'
    | 'commit-uppercase-subject'
    | 'commit-ai-attribution'
  message: string
}

export interface CommitMessageSummary {
  ok: boolean
  subject: string
  violations: CommitMessageViolation[]
}

const VALID_TYPES =
  '(?:feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)'
const CONVENTIONAL_RE = new RegExp(
  `^${VALID_TYPES}(?:\\([a-z0-9._/-]+\\))?!?:\\s+(.+)$`,
  'u',
)
const WIP_OR_FIXUP_RE = /^(?:fixup!|squash!|amend!|wip\b)/iu
const AI_ATTRIBUTION_RE =
  /(?:^|\n)\s*(?:(?:Co-Authored-By|Signed-off-by)\s*:\s*(?:Claude|ChatGPT|Copilot|GPT|Gemini|Anthropic|OpenAI)|Generated\s+(?:with|by)\s+(?:Claude|ChatGPT|Copilot|GPT|Gemini|AI)\b)/iu

export function checkCommitMessage(rawMessage: string): CommitMessageSummary {
  const lines = rawMessage
    .replace(/\r\n/gu, '\n')
    .split('\n')
    .filter(line => !line.startsWith('#'))
  const subject = lines[0]!.trim()
  const body = lines.join('\n')
  const violations: CommitMessageViolation[] = []

  if (!subject) {
    violations.push({
      rule: 'empty-commit-message',
      message: 'Commit message subject is empty.',
    })
    return { ok: false, subject, violations }
  }

  if (WIP_OR_FIXUP_RE.test(subject)) {
    violations.push({
      rule: 'commit-wip-or-fixup',
      message: `Commit subject "${subject}" has a WIP/fixup/squash prefix; squash before landing.`,
    })
  } else {
    const match = CONVENTIONAL_RE.exec(subject)
    if (!match?.[1]) {
      violations.push({
        rule: 'invalid-conventional-commit',
        message: `Commit subject "${subject}" must follow Conventional Commits: <type>(<scope>): <lowercase description>.`,
      })
    } else if (/^[A-Z]/u.test(match[1])) {
      violations.push({
        rule: 'commit-uppercase-subject',
        message: `Commit description "${match[1]}" must start with a lowercase letter.`,
      })
    }
  }

  if (AI_ATTRIBUTION_RE.test(body)) {
    violations.push({
      rule: 'commit-ai-attribution',
      message:
        'Commit message contains AI attribution; remove AI Co-Authored-By or Generated-by lines.',
    })
  }

  return { ok: violations.length === 0, subject, violations }
}

export function runCheckCommitMsgCli(args: readonly string[]): number {
  const msgFlag = readFlagValue(args, '--message')
  const fileFlag = readFlagValue(args, '--file')
  const raw = msgFlag ?? (fileFlag ? readFileSync(fileFlag, 'utf8') : '')
  const summary = checkCommitMessage(raw)

  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(`Commit message check passed ("${summary.subject}").`)
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}]: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Validate Conventional Commits format, lowercase subject, no WIP/fixup, and no AI attribution',
  help: 'Usage: node check-commit-msg.mts (--message "<msg>" | --file <path>) [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckCommitMsgCli, meta)
}
