#!/usr/bin/env node
/**
 * @file Enforce `.editorconfig` LF line-ending and UTF-8 (no BOM) conventions
 *   when `.editorconfig` is present.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface EditorconfigViolation {
  line: number
  rule: 'editorconfig-crlf-eol' | 'editorconfig-utf8-bom'
  message: string
}

export interface EditorconfigSummary {
  ok: boolean
  present: boolean
  violations: EditorconfigViolation[]
}

const CRLF_RE = /^end_of_line\s*=\s*crlf\b/iu
const BOM_RE = /^charset\s*=\s*utf-8-bom\b/iu

export function checkEditorconfigText(text: string): EditorconfigViolation[] {
  const violations: EditorconfigViolation[] = []
  const lines = text.split('\n')
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.trim()
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';')) {
      continue
    }
    if (CRLF_RE.test(trimmed)) {
      violations.push({
        line: index + 1,
        rule: 'editorconfig-crlf-eol',
        message: 'Use `end_of_line = lf` in .editorconfig instead of `crlf`.',
      })
    }
    if (BOM_RE.test(trimmed)) {
      violations.push({
        line: index + 1,
        rule: 'editorconfig-utf8-bom',
        message:
          'Use `charset = utf-8` in .editorconfig instead of `utf-8-bom`.',
      })
    }
  }
  return violations
}

export function checkEditorconfig(rootDir = REPO_ROOT): EditorconfigSummary {
  if (!hasRepoFile(rootDir, '.editorconfig')) {
    return { ok: true, present: false, violations: [] }
  }
  const violations = checkEditorconfigText(
    readTextCached(rootDir, '.editorconfig'),
  )
  return {
    ok: violations.length === 0,
    present: true,
    violations,
  }
}

export function runCheckEditorconfigCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkEditorconfig(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      summary.present
        ? '.editorconfig check passed.'
        : '.editorconfig check passed (no .editorconfig present).',
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] .editorconfig:${v.line}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe: 'Validate .editorconfig uses LF line endings and UTF-8 without BOM',
  help: 'Usage: node check-editorconfig.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckEditorconfigCli, meta)
}
