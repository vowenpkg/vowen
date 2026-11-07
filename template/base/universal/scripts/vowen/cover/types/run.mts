import { getScriptArgs } from '../../process/script-output.mts'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'

import {
  getDefaultFormatting,
  stringifyWithFormatting,
} from '@fleet/lib-stable/json/format'
import { getScriptLogger } from '../../process/script-output.mts'

import { REPO_ROOT, TSCONFIG_CHECK_PATH } from '../../paths.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import { readCoverConfig } from '../discovery.mts'
import { measureNativeTypeCoverage } from './analysis.mts'
import type { NativeTypeCoverageGap } from './analysis.mts'

const logger = getScriptLogger()

export function parseNativeTypeCoverageOptions(
  args: readonly string[],
  options?: { minimum?: unknown | undefined } | undefined,
) {
  const opts = { __proto__: null, ...options } as typeof options
  const { values } = parseArgs({
    args: [...args],
    options: {
      project: { type: 'string', short: 'p' },
      'at-least': { type: 'string' },
      details: { type: 'string' },
    },
  })
  const requested =
    values['at-least'] === undefined ? undefined : Number(values['at-least'])
  const minimum = opts?.minimum
  for (const threshold of [requested, minimum]) {
    if (
      threshold !== undefined &&
      (typeof threshold !== 'number' ||
        !Number.isFinite(threshold) ||
        threshold < 0 ||
        threshold > 100)
    ) {
      throw new Error(
        'Invalid type coverage threshold. Where: --at-least or cover.typeThreshold. Saw: an invalid value; wanted: a finite percentage. Fix: provide a number from 0 to 100.',
      )
    }
  }
  const atLeast =
    typeof minimum === 'number'
      ? Math.max(minimum, requested ?? minimum)
      : requested
  return {
    __proto__: null,
    project: path.resolve(REPO_ROOT, values.project ?? TSCONFIG_CHECK_PATH),
    atLeast,
    details: values.details
      ? path.resolve(REPO_ROOT, values.details)
      : undefined,
  }
}

export function main({
  args = getScriptArgs(),
}: { args?: string[] | undefined } = {}): void {
  const options = parseNativeTypeCoverageOptions(args, {
    minimum: readCoverConfig(REPO_ROOT).typeThreshold,
  })
  const gaps: NativeTypeCoverageGap[] = []
  const result = options.details
    ? measureNativeTypeCoverage(options.project, {
        onUncovered: gap => gaps.push(gap),
      })
    : measureNativeTypeCoverage(options.project)
  if (options.details) {
    mkdirSync(path.dirname(options.details), { recursive: true })
    writeFileSync(
      options.details,
      stringifyWithFormatting({ ...result, gaps }, getDefaultFormatting()),
    )
  }
  logger.log(`(${result.covered} / ${result.total}) ${result.pct.toFixed(2)}%`)
  if (options.atLeast !== undefined && result.pct < options.atLeast) {
    logger.warn(
      `::warning::Type coverage below threshold. Where: ${options.project}. Saw: ${result.pct.toFixed(2)}%; wanted: ${options.atLeast}%. Fix: type the uncovered identifiers.`,
    )
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'measures typed identifiers with the installed TypeScript 7 native compiler',
  help: 'Usage: pnpm run cover:types [--project <tsconfig>] [--at-least <percent>] [--details <json-path>]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  void runMain(() => main(), SCRIPT_META)
}
