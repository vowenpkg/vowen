import { writeFileSync } from 'node:fs'
import path from 'node:path'

import { REPO_CACHE_DIR, REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { getScriptArgs } from '../process/script-output.mts'
import {
  fallowCheckArguments,
  fallowProjectScope,
  spawnFallowCommand,
  writeFallowProjectConfig,
} from './util.mts'

import type { ScriptMeta } from '../process/main/run.mts'

function fallowErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message || 'Unknown error'
  }
  if (error === null || error === undefined) {
    return 'Unknown error'
  }
  const message = String(error)
  return message === '' || message === '[object Object]'
    ? 'Unknown error'
    : message
}

export function parseFallowCheck(
  stdout: string,
  status: number | null,
  kind: string,
) {
  if (status !== 0 && status !== 1) {
    throw new Error(
      `Fallow check failed with exit ${status}. Repair the installed CLI before retrying.`,
    )
  }
  const report: unknown = JSON.parse(stdout)
  if (
    !report ||
    typeof report !== 'object' ||
    !('kind' in report) ||
    report.kind !== kind
  ) {
    throw new TypeError(
      'Fallow check returned an invalid report. Reinstall the pinned CLI and retry.',
    )
  }
  const findings = countFallowFindings(report, kind)
  return { __proto__: null, report, exitCode: findings > 0 ? 1 : status }
}

function countFallowFindings(report: object, kind: string): number {
  const summary: unknown = Reflect.get(
    report,
    kind === 'dupes' ? 'stats' : 'summary',
  )
  const count: unknown =
    summary !== null && typeof summary === 'object'
      ? Reflect.get(summary, kind === 'dupes' ? 'clone_groups' : 'total_issues')
      : undefined
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
    throw new TypeError(
      'Fallow finding count is invalid. Reinstall the pinned CLI and retry.',
    )
  }
  return count
}

export function runFallowCheck(argv: readonly string[]) {
  const args = fallowCheckArguments(argv, fallowProjectScope(REPO_ROOT))
  const directory = path.join(REPO_CACHE_DIR, 'fallow')
  const config = writeFallowProjectConfig(REPO_ROOT, directory)
  const result = spawnFallowCommand(REPO_ROOT, args, config)
  try {
    const checked = parseFallowCheck(result.stdout, result.status, args[0]!)
    const reportPath = path.join(directory, `${args[0]}.json`)
    writeFileSync(reportPath, JSON.stringify(checked.report))
    return {
      __proto__: null,
      exitCode: checked.exitCode,
      data: { report: checked.report, reportPath, cleanupEligible: false },
    }
  } catch (error) {
    return {
      __proto__: null,
      exitCode: 2,
      error: `${fallowErrorMessage(error)} ${result.stderr}`.trim(),
    }
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks deterministic dead-code or duplication findings without modifying source',
  heavyJob: 'type',
  help: 'Usage: pnpm run check:deadcode [--json]\n       pnpm run check:duplication [--json]\nFindings exit 1; invalid analysis exits 2. Public package entry exports remain API roots. Reports: .cache/repo/fallow/.',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => runFallowCheck(getScriptArgs()), SCRIPT_META)
}
