/**
 * @file Live `--watch` and `--affected` runners for `.vowen/scripts/check.mts`.
 *   Uses `fs.watch({ recursive: true })` (FSEvents on macOS) and the
 *   auto-traced `deps + dirDeps + scopes` dependency graph to re-run only
 *   affected checks on each save with sub-second feedback.
 */

import { watch } from 'node:fs'
import { performance } from 'node:perf_hooks'
import process from 'node:process'

import { normalizePath } from '../paths/normalize.mts'
import { getScriptLogger } from '../process/script-output.mts'
import { tryRunViaCheckDaemon } from './daemon-client.mts'
import type { CheckStep } from './steps.mts'
import { isCheckAffectedByFiles } from './verdict-cache.mts'
import type { CheckEngineCacheState } from './verdict-cache.mts'

// Matches `.mts` script literal inside an anonymous step wrapper.
const STEP_SCRIPT_RE = /['"]([^'"]+\.mts)['"]/
const WATCH_DEBOUNCE_MS = 150

function isIgnoredWatchPath(rel: string): boolean {
  return (
    rel.startsWith('.git/') ||
    rel === '.git' ||
    rel.startsWith('.cache/') ||
    rel === '.cache' ||
    rel.startsWith('node_modules/') ||
    rel === 'node_modules'
  )
}

export function filterStepsAffectedByDirty(
  steps: readonly CheckStep[],
  dirtyRelPaths: readonly string[],
  cache: CheckEngineCacheState,
): CheckStep[] {
  return steps.filter(step => {
    const match = STEP_SCRIPT_RE.exec(String(step))
    if (!match) {
      return true
    }
    return isCheckAffectedByFiles(cache, match[1]!, [], dirtyRelPaths)
  })
}

export async function runWatchLoop(config: {
  readonly repoRoot: string
  readonly argv: readonly string[]
  readonly runOnce: (extraArgs: readonly string[]) => Promise<number>
}): Promise<number> {
  const { argv, repoRoot, runOnce } = config
  const logger = getScriptLogger()
  const baseArgs = argv.filter(a => a !== '--watch')

  const execute = async (changedLabel?: string): Promise<void> => {
    const start = performance.now()
    const daemonRes = await tryRunViaCheckDaemon({
      repoRoot,
      argv: changedLabel ? [...baseArgs, '--affected'] : baseArgs,
      autoStart: true,
    })
    const exitCode = daemonRes
      ? (() => {
          if (daemonRes.stdout) {
            logger.write(daemonRes.stdout)
          }
          if (daemonRes.stderr) {
            process.stderr.write(daemonRes.stderr)
          }
          return daemonRes.exitCode
        })()
      : await runOnce(changedLabel ? [...baseArgs, '--affected'] : baseArgs)
    const elapsed = Math.round(performance.now() - start)
    const status = exitCode === 0 ? 'PASS' : 'FAIL'
    const prefix = changedLabel ? `[watch] ${changedLabel} -> ` : '[watch] '
    logger.info(`${prefix}${status} (${elapsed} ms)`)
  }

  await execute()
  logger.info('[watch] watching repository for changes (Ctrl+C to stop)...')

  return await new Promise<number>(resolve => {
    const changed = new Set<string>()
    let timer: ReturnType<typeof setTimeout> | undefined
    let running = false

    const flush = async (): Promise<void> => {
      if (running || changed.size === 0) {
        return
      }
      running = true
      const batch = [...changed]
      changed.clear()
      const label =
        batch.length <= 2
          ? batch.join(', ')
          : `${batch[0]} (+${batch.length - 1} more)`
      try {
        await execute(label)
      } finally {
        running = false
        if (changed.size > 0) {
          void flush()
        }
      }
    }

    const watcher = watch(repoRoot, { recursive: true }, (_ev, filename) => {
      if (!filename) {
        return
      }
      const rel = normalizePath(String(filename))
      if (isIgnoredWatchPath(rel)) {
        return
      }
      changed.add(rel)
      if (timer) {
        clearTimeout(timer)
      }
      timer = setTimeout(() => {
        timer = undefined
        void flush()
      }, WATCH_DEBOUNCE_MS)
    })

    const stop = (): void => {
      if (timer) {
        clearTimeout(timer)
      }
      watcher.close()
      resolve(0)
    }
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
  })
}
