// Vowen check — the vowen hook bundle build emits ZERO rolldown warnings.
//
// `.vowen/scripts/build/hook-bundle.mts` bundles every dispatch-path hook into
// `_dist/vowen-pack.generated.cjs`. A rolldown warning there is never cosmetic: an
// UNRESOLVED_IMPORT is a module the bundle cannot resolve (a lazy runtime
// require left dangling, or a dependency the vowen context does not see),
// and an INVALID_ANNOTATION is a `#__PURE__`/`#__NO_SIDE_EFFECTS__` comment
// rolldown cannot interpret — both either break the bundle at require time or
// silently mis-shake the tree. This check runs the build, captures its output,
// and fails (exit 1) on any warning line, naming each one. Strict on purpose:
// warnings are tracked to zero, not tolerated.
//
// Each hook tree builds into a temporary directory. A bundle-only member has
// no hook source to build from — the source repo validates the build.
//
// Usage: node .vowen/scripts/check/hook-bundle-build-is-clean.mts [--quiet]

import { isWin32, safeDelete } from './_shared/utils.mts'
import { debugNs } from './debug.mts'
// sync check runner; the build spawn is a one-shot gate, not parallel work.
// oxlint-disable-next-line vowen/prefer-async-spawn -- sync one-shot gate
// prefer-async-spawn: sync-required -- this check requires synchronous results
import { spawnSync } from '../process/child-process.mts'

import { ROLLDOWN_BIN, ROLLDOWN_CONFIG } from '../build/hook-bundle.mts'
import { VOWEN_HOOKS_DIR, REPO_ROOT } from '../paths.mts'
import { sharedTemplateBaseClaudeHooksVowenPath } from '../paths/util.mts'
import { hasVowenHookSource } from '../member/vowen-source-present.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

// Rolldown warning markers. Kept as a single regex so a one-pass scan collects
// every kind. `Could not resolve` and `annotation that Rolldown` are the human
// prose rolldown wraps the bracketed codes in; the bracketed codes are the
// stable machine surface. Add new codes here as rolldown grows them.
const ROLLDOWN_WARNING_RE =
  /(?:Could not resolve|\[(?:CIRCULAR_DEPENDENCY|INVALID_ANNOTATION|INVALID_CONFIG|MISSING_EXPORT|PLUGIN_ERROR|UNRESOLVED_EXPORT|UNRESOLVED_IMPORT|WARNING)\]|annotation that Rolldown)/i

/**
 * The rolldown warning lines in `buildOutput` (combined stdout+stderr), empty
 * when the build is clean. Pure so a unit test can drive it without spawning
 * the build.
 */
export function hookBundleBuildWarnings(buildOutput: string): string[] {
  return buildOutput
    .split(/\r?\n/)
    .filter(line => ROLLDOWN_WARNING_RE.test(line))
}

export async function main(): Promise<void> {
  const quiet = process.argv.includes('--quiet')
  // A bundle-only member carries no per-hook SOURCE dirs to build from; the
  // build is validated at the source repo.
  if (!hasVowenHookSource(REPO_ROOT)) {
    if (!quiet) {
      logger.log(
        '[check-hook-bundle-build-is-clean] no vowen hook source (bundle-only) — build validated at the source repo.',
      )
    }
    return
  }
  const roots = [VOWEN_HOOKS_DIR]
  const templateHooks = sharedTemplateBaseClaudeHooksVowenPath(REPO_ROOT)
  if (existsSync(templateHooks)) {
    roots.push(templateHooks)
  }
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'hook-bundle-check-'))
  try {
    for (let index = 0, { length } = roots; index < length; index += 1) {
      const outputPath = path.join(scratch, `vowen-pack-${index}.cjs`)
      const result = spawnSync(ROLLDOWN_BIN, ['-c', ROLLDOWN_CONFIG], {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          VOWEN_HOOKS_ROOT: roots[index]!,
          VOWEN_HOOK_BUNDLE_OUT: outputPath,
        },
        shell: isWin32(),
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      const combined = `${result.stdout ?? ''}\n${result.stderr ?? ''}`
      const warnings = hookBundleBuildWarnings(combined)
      if (warnings.length > 0) {
        logger.fail(
          '[check-hook-bundle-build-is-clean] rolldown emitted build warnings.',
        )
        for (const line of warnings) {
          logger.error(`  ${line.replace(/\u001B\[[0-9;]*m/g, '').trim()}`)
        }
        logger.error('  Fix: resolve each warning at its source and rebuild.')
        process.exitCode = 1
        return
      }
      if (result.status !== 0 || !existsSync(outputPath)) {
        logger.fail(
          '[check-hook-bundle-build-is-clean] hook bundle build failed.',
        )
        logger.error(
          `  Where: ${roots[index]}; saw exit ${String(result.status)}; wanted exit 0 and a bundle.`,
        )
        logger.error(
          `  Fix: resolve the build failure and retry. ${result.error?.message ?? combined.trim()}`,
        )
        process.exitCode = 1
        return
      }
    }
  } finally {
    await safeDelete(scratch)
  }
  if (!quiet) {
    debugNs(
      'vowen:check',
      '[check-hook-bundle-build-is-clean] hook bundle build is warning-free.',
    )
  }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'fails when the vowen hook bundle build emits any rolldown warning',
  help: `Usage: node .vowen/scripts/check/hook-bundle-build-is-clean.mts [flags]

  --quiet  suppress the pass message`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
