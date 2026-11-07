#!/usr/bin/env node
/*
 * @file Every `stage approve` invocation names the stage id it promotes.
 *
 *   pnpm 12.1 made `pnpm stage approve` approve SEVERAL staged packages in one
 *   call: run it with no stage id and it offers an interactive multi-select
 *   over everything currently staged, or takes a list of ids. That is a
 *   convenience for a human at a terminal and a hazard for a pipeline. An
 *   approve is the moment a package becomes public and a published version can
 *   never be republished, so a call that does not say WHAT it promotes can
 *   promote something no gate looked at.
 *
 *   The keel's promote path already does the right thing: `npm/approve.mts`
 *   runs the pre-approve integrity gate, then loops one invocation per verified
 *   entry with that entry's id. Nothing here changes behavior. This check
 *   exists so the id cannot QUIETLY go missing later - dropping it would look
 *   like a simplification, would pass review, and would widen the blast radius
 *   of every future release from "the entry we verified" to "whatever is
 *   staged".
 *
 *   Scope is the argv arrays that actually run, not prose. A doc or a comment
 *   naming the command teaches an operator something; only a built argument
 *   list promotes a package.
 *
 *   Exit: 0 clean; 1 at least one id-less invocation.
 */

import { getScriptLogger } from '../process/script-output.mts'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from '@fleet/lib-stable/debug/output'
import { spawn } from '@fleet/lib-stable/process/spawn/child'

import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { REPO_ROOT } from '../paths.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

/**
 * A `'stage'` element immediately followed by an `'approve'` element in an
 * array literal. Both quote styles, arbitrary whitespace between.
 */
const STAGE_APPROVE_RE = /(['"])stage\1\s*,\s*(['"])approve\2/g

/**
 * Test files are skipped: a suite covering this rule has to spell the bad form
 * as a fixture, and a check that reports its own fixtures is one people learn
 * to skim.
 */
const SKIP_RE = /(?:^|\/)test\//

export type IdlessApproval = {
  file: string
  line: number
  text: string
}

/**
 * Whether what follows a matched `'stage', 'approve'` pair names an id.
 *
 * An id is any further argument that is not a flag: a variable (`stageId`), a
 * spread (`...ids`), a string, or a template literal. A closing bracket means
 * the argv ends at `approve`, and a leading `-` means the next argument is a
 * flag such as `--yes`, which selects everything rather than naming anything.
 */
export function namesAnId(after: string): boolean {
  const rest = after.replace(/^\s*/, '')
  if (!rest.startsWith(',')) {
    // No further element at all: `['stage', 'approve']`.
    return false
  }
  const next = rest.slice(1).replace(/^\s*/, '')
  if (next.startsWith(']') || next.length === 0) {
    // A trailing comma before the close is still an empty argv tail.
    return false
  }
  // `'--yes'`, `"--otp"`, or a bare `--yes` all read as a flag.
  return !/^(?:['"`])?-/.test(next)
}

/**
 * Every id-less `stage approve` argv in one file's text. Pure, so the suite
 * drives it without a repo.
 */
export function findIdlessApprovals(
  file: string,
  text: string,
): IdlessApproval[] {
  const out: IdlessApproval[] = []
  const lines = text.split(/\r?\n/)
  STAGE_APPROVE_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = STAGE_APPROVE_RE.exec(text)) !== null) {
    const end = match.index + match[0].length
    if (namesAnId(text.slice(end, end + 64))) {
      continue
    }
    const line = text.slice(0, match.index).split(/\r?\n/).length
    const lineText = lines[line - 1] ?? match[0]
    // A comment invokes nothing. Documenting the shape - in this file's own
    // header, in a rationale beside a call, in a rule doc - has to stay
    // possible, or the check reports the very examples that explain it.
    if (isCommentLine(lineText)) {
      continue
    }
    out.push({ file, line, text: lineText.trim() })
  }
  return out
}

/**
 * Whether a line is comment text: a `//` line, a `/*` opener, or a block
 * comment's interior `*` continuation.
 */
export function isCommentLine(line: string): boolean {
  const trimmed = line.trim()
  return (
    trimmed.startsWith('//') ||
    trimmed.startsWith('/*') ||
    trimmed.startsWith('*')
  )
}

/**
 * Tracked source worth scanning. Sourced from git so vendored and ignored trees
 * never enter the sweep.
 */
async function trackedSources(): Promise<string[]> {
  const result = await spawn('git', ['ls-files', '-z', '*.mts', '*.ts'], {
    cwd: REPO_ROOT,
    stdioString: true,
  })
  return String(result.stdout ?? '')
    .split('\0')
    .filter(Boolean)
}

export async function main(): Promise<void> {
  const hits: IdlessApproval[] = []
  const files = await trackedSources()
  for (let i = 0, { length } = files; i < length; i += 1) {
    const rel = files[i]!
    if (SKIP_RE.test(rel)) {
      continue
    }
    const abs = path.join(REPO_ROOT, rel)
    if (!existsSync(abs)) {
      continue
    }
    let text = ''
    try {
      text = readFileSync(abs, 'utf8')
    } catch {
      continue
    }
    hits.push(...findIdlessApprovals(rel, text))
  }
  if (!hits.length) {
    if (!process.argv.includes('--quiet')) {
      debugNs(
        'keel:check',
        '[stage-approvals-have-ids] every stage approve names its id.',
      )
    }
    return
  }
  logger.fail(
    `[stage-approvals-have-ids] ${hits.length} stage approve(s) promote whatever is staged.`,
  )
  logger.group()
  logger.error(
    'What: a `stage approve` argv that names no stage id. pnpm 12.1 approves every staged package when none is given.',
  )
  logger.error('Where:')
  for (let i = 0, { length } = hits; i < length; i += 1) {
    const hit = hits[i]!
    logger.error(`${hit.file}:${hit.line} - ${hit.text}`)
  }
  logger.error(
    'Saw: an id-less promote that can publish an entry no gate verified; wanted every approve to name what it promotes. A published version cannot be taken back.',
  )
  logger.error(
    "Fix: pass the id - `['stage', 'approve', stageId]` - one call per entry that passed the pre-approve integrity gate.",
  )
  logger.groupEnd()
  process.exitCode = 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks every `stage approve` argv names the stage id it promotes, so no call approves whatever happens to be staged',
  help: `Usage: node scripts/vowen/check/stage-approvals-have-ids.mts

pnpm 12.1 turned a bare \`pnpm stage approve\` into a multi-select over every
staged package. An approve is irreversible, so a call that does not name what
it promotes can publish an entry no gate verified.

Fix a finding by passing the id - \`['stage', 'approve', stageId]\` - one call
per entry that passed the pre-approve integrity gate.`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
