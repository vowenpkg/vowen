// Vowen tool — validate a DRAFT PR review comment against the vowen comment
// format before it is posted (docs/vowen/agents.md/pr-review-comments.md).
//
// The format exists so a reviewer can triage a comment at a glance: one
// `<details>` fold-out per major finding, a severity circle with `<abbr>`
// hover text on every summary, sections sorted most-severe first, numeric
// references that carry their item's title, `Suggestion 💡:` labels, and no AI
// attribution. This script checks the MECHANICAL half of the doc; the
// judgment half (junior-dev comprehension, no bot repetition, duplicate-PR
// scan, verified-findings-only) stays with the author. The rules themselves
// live in `./lint-pr-comment/format-rules.mts`; this file is the CLI around
// them — read the draft, print the verdict, set the exit code.
//
// Usage: node .vowen/scripts/lint/pr-comment.mts <draft.md> [--quiet]
//        gh pr view 123 --json body --jq .body | node .vowen/scripts/lint/pr-comment.mts -

import { getScriptArgs } from '../process/script-output.mts'
import { readFileSync } from 'node:fs'
import process from 'node:process'

import { getScriptLogger } from '../process/script-output.mts'

import { lintPrReviewComment } from '../lint-pr-comment/format-rules.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

export function readInput(target: string): string {
  if (target === '-' || target === '--stdin') {
    return readFileSync(0, 'utf8')
  }
  return readFileSync(target, 'utf8')
}

export function main(): void {
  const args = getScriptArgs().filter(a => a !== '--quiet')
  const quiet = process.argv.includes('--quiet')
  const target = args[0]
  if (!target) {
    logger.fail(
      '[lint-pr-comment] no input. Where: CLI args. Saw: no file path. Wanted: a draft path or "-" for stdin. Fix: node .vowen/scripts/lint/pr-comment.mts <draft.md>',
    )
    process.exitCode = 1
    return
  }
  const body = readInput(target)
  const violations = lintPrReviewComment(body)
  if (violations.length) {
    logger.fail(
      `[lint-pr-comment] ${violations.length} format violation(s) in ${target === '-' ? 'stdin' : target}:`,
    )
    for (const v of violations) {
      logger.fail(
        `  line ${v.line} [${v.rule}] saw ${v.saw}; wanted ${v.wanted}. Fix: ${v.fix}`,
      )
    }
    logger.error(
      '  Format spec: docs/vowen/agents.md/pr-review-comments.md — fix the draft, then re-run before posting.',
    )
    process.exitCode = 1
    return
  }
  if (!quiet) {
    logger.success(
      '[lint-pr-comment] draft matches the vowen PR review comment format.',
    )
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'validates a draft PR review comment against the vowen comment format',
  help: `Usage: node .vowen/scripts/lint/pr-comment.mts <draft.md> [flags]

  <draft.md>  the draft comment file, or \`-\` to read stdin
  --quiet     suppress the success message`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
