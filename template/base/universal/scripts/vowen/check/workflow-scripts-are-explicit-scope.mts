#!/usr/bin/env node
import { getScriptLogger } from '../process/script-output.mts'
import { sharedTemplateBaseGithubWorkflowsPath } from '../paths/util.mts'
import { sharedGithubWorkflowsPath } from '../paths/util.mts'
/*
 * @file CI workflow invocations of the scope-mode keel scripts (test /
 *   lint / check) must name their scope explicitly. Those scripts default
 *   to MODIFIED scope — right for a dev loop, fatally wrong in CI: a clean
 *   checkout has no modified files, so the run resolves to zero targets
 *   and the job passes vacuously. This false-green shipped keel-wide once
 *   (the canonical CI template's test job ran bare `pnpm test` and every
 *   member "passed" while running nothing); this gate makes the class
 *   unrepresentable. A workflow line invoking `pnpm test` / `pnpm run
 *   {test,lint,check}` / `node scripts/vowen/{test,lint,check}.mts` must
 *   carry `--ci`, `--all`, `--staged`, `--modified` (an explicit choice is
 *   reviewable), or an explicit path argument. Ordinary CI uses `--ci` so it
 *   can select tests from the Git range. Milestone coverage and release jobs
 *   use `--all` when they need the complete inventory. Compiled gh-aw `.lock.yml`
 *   files are skipped, generated, agent-runtime commands. Scans the
 *   repo's workflows plus `template/base/universal/.github/workflows/` when present,
 *   so the keel gates the seed the keel inherits. Line-based by
 *   design: workflow script args live on the invocation line (multi-line
 *   continuations of a single command are not keel style). Exit codes:
 *   0 — every invocation scoped; 1 — implicit-scope invocation(s).
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from '@fleet/lib-stable/debug/output'

import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

// Scope-mode invocation: `pnpm test` / `pnpm run test|lint|check` /
// `node scripts/vowen/{test,lint,check}.mts`. The command is captured so
// `--ci` can be honored for `test` alone. The lookahead stops
// `test:npm`-style sibling scripts from matching.
// oxlint-disable-next-line keel/require-regex-comment -- documented above
const INVOCATION_RE =
  /(?:node\s+scripts\/vowen\/|pnpm\s+(?:run\s+)?)(check|lint|test)(?:\.mts)?(?=$|[\s'"&|;)])/g

export interface ImplicitScopeFinding {
  line: number
  text: string
}

/**
 * An invocation is explicitly scoped when its line carries one of the
 * scope flags or a path argument (a token with `/`). Anything else rides
 * the modified-scope default — vacuous on a clean CI checkout.
 */
export function findImplicitScopeInvocations(
  yamlText: string,
): ImplicitScopeFinding[] {
  const findings: ImplicitScopeFinding[] = []
  const lines = yamlText.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    if (line.trimStart().startsWith('#')) {
      continue
    }
    INVOCATION_RE.lastIndex = 0
    const m = INVOCATION_RE.exec(line)
    if (!m) {
      continue
    }
    const rest = line.slice(m.index + m[0].length)
    // `--ci` is the test runner's explicit CI scope: it computes a diff-based
    // scope of its own and never rides the modified-scope default. Honor it
    // for `test` only; lint and check have no `--ci` mode and would fall to
    // the modified default, the exact false-green this guard exists to catch.
    const scoped =
      /--(?:all|modified|staged)\b/.test(rest) ||
      (m[1] === 'test' && /--ci\b/.test(rest)) ||
      rest.split(/\s+/).some(tok => tok.includes('/'))
    if (!scoped) {
      findings.push({ line: i + 1, text: line.trim() })
    }
  }
  return findings
}

function workflowFiles(dir: string): string[] {
  if (!existsSync(dir)) {
    return []
  }
  return readdirSync(dir)
    .filter(
      f =>
        (f.endsWith('.yml') || f.endsWith('.yaml')) && !f.endsWith('.lock.yml'),
    )
    .toSorted()
    .map(f => path.join(dir, f))
}

export async function main(): Promise<void> {
  const dirs = [
    sharedGithubWorkflowsPath(REPO_ROOT),
    // The keel also gates the seed every member inherits.
    sharedTemplateBaseGithubWorkflowsPath(REPO_ROOT),
  ]
  const errors: string[] = []
  for (let i = 0, { length } = dirs; i < length; i += 1) {
    const dir = dirs[i]!
    for (const file of workflowFiles(dir)) {
      const rel = path.relative(REPO_ROOT, file)
      for (const f of findImplicitScopeInvocations(
        readFileSync(file, 'utf8'),
      )) {
        errors.push(
          `${rel}:${f.line} rides the modified-scope default: ${JSON.stringify(f.text)}\n` +
            `    A clean CI checkout has no modified files — the run resolves to zero\n` +
            `    targets and passes vacuously.\n` +
            `    Fix: use --ci for ordinary CI, --all for a milestone or release,\n` +
            `    --staged/--modified for a deliberate narrow run, or explicit paths.`,
        )
      }
    }
  }
  if (errors.length) {
    logger.error(
      `workflow-scripts-are-explicit-scope: ${errors.length} finding(s):`,
    )
    for (let i = 0, { length } = errors; i < length; i += 1) {
      logger.error(`  ${errors[i]!}`)
    }
    process.exitCode = 1
    return
  }
  debugNs(
    'keel:check',
    'workflow keel-script invocations all name their scope.',
  )
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks CI workflow invocations of scope-mode keel scripts name their scope explicitly',
  help: 'Usage: node scripts/vowen/check/workflow-scripts-are-explicit-scope.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
