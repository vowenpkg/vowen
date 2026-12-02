import { getScriptArgs } from '../process/script-output.mts'
import { sharedGithubWorkflowsPath } from '../paths/util.mts'
/**
 * @file Vowen lint: run the pinned jactionlint over GitHub Actions files.
 *   Install it with `pnpm run setup:jactionlint`. Missing tool or findings
 *   fail. Usage: node .vowen/scripts/lint/actions.mts # lint all workflows node
 *   .vowen/scripts/lint/actions.mts --quiet # suppress progress output.
 */

import { existsSync } from 'node:fs'
import process from 'node:process'

import { spawnSync } from '../process/child-process.mts'
import { getScriptLogger } from '../process/script-output.mts'
import { managedJactionlintBinary } from '../setup/security/lib/jactionlint.mts'

import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

function log(
  msg: string,
  options?: { quiet?: boolean | undefined } | undefined,
): void {
  const opts = { __proto__: null, ...options } as {
    quiet?: boolean | undefined
  }
  if (!opts.quiet) {
    logger.log(msg)
  }
}

export function main(): void {
  const args = getScriptArgs()
  const quiet = args.includes('--quiet')

  const workflowsDir = sharedGithubWorkflowsPath(REPO_ROOT)
  if (!existsSync(workflowsDir)) {
    log('No .github/workflows directory found; skipping jactionlint.', {
      quiet,
    })
    return
  }

  const bin = managedJactionlintBinary()
  if (!existsSync(bin)) {
    logger.error(
      `jactionlint is not installed at ${bin}. Run \`pnpm run setup:jactionlint\`.`,
    )
    process.exitCode = 1
    return
  }

  const fileList = spawnSync(
    'git',
    [
      'ls-files',
      '--cached',
      '--others',
      '--exclude-standard',
      '-z',
      '--',
      '.github',
    ],
    { cwd: REPO_ROOT, stdio: 'pipe' },
  )
  if (fileList.status !== 0) {
    const detail = String(fileList.stderr).trim()
    logger.error(
      `Could not list GitHub Actions source files. Where: ${REPO_ROOT}. Saw git ls-files exit ${fileList.status}; wanted the repository's source files. Fix: run from a Git checkout.${detail ? ` ${detail}` : ''}`,
    )
    process.exitCode = fileList.status ?? 1
    return
  }
  const files = String(fileList.stdout).split('\0').filter(isJactionlintFile)
  if (files.length === 0) {
    log('No GitHub Actions source files found; skipping jactionlint.', {
      quiet,
    })
    return
  }

  log('Running jactionlint on GitHub Actions files…', { quiet })
  // Check correctness across workflows, composite actions, dependabot.yml and
  // the Actions lock. ShellCheck remains a separate, optional tool.
  const result = spawnSync(
    bin,
    [
      '--profile=correctness',
      '--shellcheck=',
      '--min-severity=error',
      ...files,
    ],
    {
      cwd: REPO_ROOT,
      stdio: quiet ? 'pipe' : 'inherit',
    },
  )
  if (result.status !== 0) {
    if (quiet && result.stdout) {
      logger.log(result.stdout)
    }
    process.exitCode = 1
    return
  }
  log('jactionlint passed.', { quiet })
}

function isJactionlintFile(file: string): boolean {
  return (
    /^\.github\/workflows\/.+\.(?:yml|yaml)$/u.test(file) ||
    /^\.github\/workflows\/actions\.lock$/u.test(file) ||
    /^\.github\/actions\/.+\/action\.ya?ml$/u.test(file) ||
    /^\.github\/dependabot\.ya?ml$/u.test(file)
  )
}

const SCRIPT_META: ScriptMeta = {
  describe: 'runs the pinned jactionlint over GitHub Actions files',
  help: `Usage: node .vowen/scripts/lint/actions.mts [flags]

  --quiet  suppress progress output`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
