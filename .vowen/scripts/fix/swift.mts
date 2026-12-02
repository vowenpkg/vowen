/**
 * @file Composite Swift auto-fix lane: run `lint-swift.mts --fix`
 *   (swiftlint's machine-applicable autofixes) then `fmt-swift.mts`
 *   (swift-format) — autofix first, formatter owns final wrapping, the same
 *   ordering `fix-go.mts` uses for golangci-lint/gofmt. Mode:
 *   node .vowen/scripts/fix/swift.mts   # swiftlint --fix, then swift-format
 *   Both steps run even when the first fails, so a swiftlint miss never
 *   blocks swift-format from still formatting the tree; the exit code
 *   aggregates non-zero if either step failed. Its parts are `lint-swift.mts`
 *   and `fmt-swift.mts`.
 */

// prefer-async-spawn: sync-required — sequential CLI gates, exit-code
// aggregation.
import { scriptStdio } from '../process/script-output.mts'
import { spawnSync } from '../process/child-process.mts'
import process from 'node:process'

import { getScriptLogger } from '../process/script-output.mts'

import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { REPO_ROOT } from '../paths.mts'

const logger = getScriptLogger()

/**
 * The ordered `node <script> [flags]` argv for each step of the composite fix
 * lane. Pure + exported so a test asserts the order (lint --fix before fmt)
 * and the exact flags without spawning either script.
 */
export function planFixSwiftSteps(): Array<{ args: string[]; label: string }> {
  return [
    {
      args: ['.vowen/scripts/lint/swift.mts', '--fix'],
      label: 'lint-swift --fix',
    },
    {
      args: ['.vowen/scripts/fmt/swift.mts'],
      label: 'fmt-swift',
    },
  ]
}

export function main(): void {
  const steps = planFixSwiftSteps()
  let failed = false
  for (let i = 0, { length } = steps; i < length; i += 1) {
    const step = steps[i]!
    logger.info(`fix-swift: ${step.label} (node ${step.args.join(' ')})`)
    const result = spawnSync(process.execPath, step.args, {
      cwd: REPO_ROOT,
      stdio: scriptStdio('inherit'),
    })
    if (result.status !== 0) {
      failed = true
    }
  }
  if (failed) {
    logger.fail(
      'fix-swift: lint-swift --fix or fmt-swift failed. Fix: resolve the ' +
        'swiftlint/swift-format output above, then rerun ' +
        'node .vowen/scripts/fix/swift.mts.',
    )
    process.exitCode = 1
    return
  }
  logger.info('fix-swift: clean.')
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'runs the Swift auto-fix pair: swiftlint --fix, then swift-format, in that order',
  help: `Usage: node .vowen/scripts/fix/swift.mts

  Runs node .vowen/scripts/lint/swift.mts --fix, then node .vowen/scripts/fmt/swift.mts.
  swiftlint's autofixes go first so swift-format owns the final wrapping.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
