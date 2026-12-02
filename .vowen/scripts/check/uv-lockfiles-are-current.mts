#!/usr/bin/env node
/**
 * @file `check --all` gate: every Python project that opts into uv (a
 *   `pyproject.toml` with a `[tool.uv]` table) must ship a hash-verified
 *   `uv.lock` AND pin `[tool.uv] exclude-newer` to the vowen soak window.
 *   Without the lock, a CI `uv sync --locked` can't reproduce the install and
 *   an unpinned resolve pulls whatever is latest (the unpinned-`pip3` hazard uv
 *   adoption fixes); without the soak pin, a freshly-published malicious
 *   release is installable. This is the Python analog of the pnpm
 *   `--frozen-lockfile` + `minimumReleaseAge` model. Shares all policy with
 *   `_shared/uv-config.mts` (code is law, DRY). A repo with no uv project (the
 *   common case today) passes vacuously. Exit codes: 0 — every uv project
 *   compliant, or none; 1 — at least one uv project is missing its lock or
 *   soak pin, the per-project fix is printed.
 */

// Needs typed string stdout from `git ls-files`, no async.
// oxlint-disable-next-line vowen/prefer-async-spawn -- sync check script
import { runMain } from '../process/main/run.mts'
import { isMainModule } from '../process/is-main-module.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { gitSync } from '../git/exec.mts'
import process from 'node:process'

import { getScriptLogger } from '../process/script-output.mts'

import { inspectUvProject } from '../../../packages/ai/catalog/hooks/vowen/_shared/uv-config.mts'

const logger = getScriptLogger()

// Enumerate tracked pyproject.toml files via git (respects .gitignore, ignores
// node_modules / vendored trees). Empty / non-git → no files, vacuous pass.
function listPyprojects(): string[] {
  try {
    const result = gitSync(['ls-files', '*pyproject.toml'], {})
    if (result.status !== 0) {
      return []
    }
    const { stdout } = result
    return (typeof stdout === 'string' ? stdout : String(stdout))
      .split(/\r?\n/u)
      .map(s => s.trim())
      .filter(Boolean)
  } catch {
    return []
  }
}

export function main(): void {
  const pyprojects = listPyprojects()
  const statuses = pyprojects.map(p => inspectUvProject(p))
  const failing = statuses.filter(s => !s.ok)
  const uvProjects = statuses.filter(s => s.hasLock || s.issues.length > 0)

  if (failing.length === 0) {
    if (uvProjects.length === 0) {
      logger.log('uv lockfiles: no uv projects in this repo (not applicable).')
    } else {
      logger.log(
        `uv lockfiles: ${uvProjects.length} uv project(s) compliant (uv.lock + exclude-newer).`,
      )
    }
    process.exitCode = 0
  } else {
    logger.error('')
    logger.error(
      `[uv-lockfiles] ${failing.length} uv project(s) non-compliant:`,
    )
    for (let i = 0, { length } = failing; i < length; i += 1) {
      const s = failing[i]!
      logger.fail(`  ${s.pyprojectPath}`)
      for (let j = 0, jlen = s.issues.length; j < jlen; j += 1) {
        logger.error(`    - ${s.issues[j]!}`)
      }
    }
    process.exitCode = 1
  }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'checks Python project lockfiles and package soak settings',
  help: 'Usage: node .vowen/scripts/check/uv-lockfiles-are-current.mts [--json]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
