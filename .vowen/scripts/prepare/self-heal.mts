/*
 * @file The security-layer half of `prepare`: probe the pieces that go missing
 *   between installs and repair the ones a cheap check can prove broken.
 *   WHY THESE TWO. Each is installed once by a `setup:*` step and then
 *   silently rots, and each rots into a SILENT failure rather than an error:
 *
 *   - The `x-vowen-security--vowen://` handler is registered by
 *     `setup/url-scheme.mts`, which nothing calls. A statusline link renders,
 *     the click reaches an OS with no handler, and the click is lost. The same
 *     handler also breaks by moving the checkout, since the bundle's executable
 *     names an absolute path.
 *   EVERY PROBE IS CHEAP AND FAIL-SOFT. `prepare` runs on every pnpm invocation;
 *   it checks local paths and never makes a network call.
 */

import { existsSync, readlinkSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

/**
 * A repair this module can perform: what is broken, and the script that fixes
 * it.
 */
export interface SelfHealFinding {
  /**
   * Operator-facing sentence naming what was found.
   */
  readonly detail: string
  /**
   * The `scripts/vowen` path that repairs it, relative to the repo root.
   */
  readonly script: string
  /**
   * Short slug for the step, used as the run label.
   */
  readonly step: string
}

/**
 * Whether the URL-scheme handler names a checkout that is no longer here.
 *
 * The bundle's executable hard-codes an absolute path to `vowen-url-action`,
 * so moving or re-cloning the checkout leaves a handler that launches nothing.
 * Reading the link target is enough to tell.
 */
export function urlHandlerPointsElsewhere(
  handlerPath: string,
  repoRoot: string,
): boolean {
  if (!existsSync(handlerPath)) {
    return false
  }
  let target: string
  try {
    target = readlinkSync(handlerPath)
  } catch {
    // A real file rather than a link: its contents are the executable script,
    // and reading them is the url-scheme step's own job, not a cheap probe's.
    return false
  }
  return !path.resolve(target).startsWith(path.resolve(repoRoot) + path.sep)
}

/**
 * Everything this module would repair, given the paths it was handed.
 *
 * Pure over its inputs apart from the filesystem probes, so a test can assert
 * the finding set without installing anything.
 */
export function resolveSelfHealFindings(config: {
  readonly tlsTrustStatePath?: string | undefined
  readonly tlsTrustBundlePath?: string | undefined
  readonly repoRoot: string
  readonly urlHandlerAppPath: string
}): SelfHealFinding[] {
  const opts = { __proto__: null, ...config } as typeof config
  const findings: SelfHealFinding[] = []
  if (!existsSync(opts.urlHandlerAppPath)) {
    findings.push({
      detail:
        'the x-vowen-security--vowen:// handler is not registered, so a click on a vowen link goes nowhere',
      script: '.vowen/scripts/setup/url-scheme.mts',
      step: 'url-scheme',
    })
  } else if (urlHandlerPointsElsewhere(opts.urlHandlerAppPath, opts.repoRoot)) {
    findings.push({
      detail:
        'the x-vowen-security--vowen:// handler names a different checkout, so a click launches nothing',
      script: '.vowen/scripts/setup/url-scheme.mts',
      step: 'url-scheme',
    })
  }
  if (
    opts.tlsTrustStatePath &&
    opts.tlsTrustBundlePath &&
    (!existsSync(opts.tlsTrustStatePath) ||
      !existsSync(opts.tlsTrustBundlePath))
  ) {
    findings.push({
      detail:
        'the filtered TLS trust state or replacement bundle is missing, so downloads can use unfiltered roots',
      script: '.vowen/scripts/setup/tls/run.mts',
      step: 'tls-trust',
    })
  }
  return findings
}

/**
 * The paths the findings are resolved against on this machine.
 */
export function selfHealPaths(homeDir: string): {
  tlsTrustBundlePath: string
  tlsTrustStatePath: string
  urlHandlerAppPath: string
} {
  const vowenHome = path.join(homeDir, '.vowen')
  const tlsTrustDirectory = path.join(vowenHome, 'tls-trust')
  return {
    tlsTrustBundlePath: path.join(tlsTrustDirectory, 'ca-bundle.pem'),
    tlsTrustStatePath: path.join(tlsTrustDirectory, 'state.json'),
    urlHandlerAppPath: path.join(
      vowenHome,
      'app',
      'vowen-url-handler.app',
      'Contents',
      'MacOS',
      'vowen-url-handler',
    ),
  }
}

/**
 * Repair what the probes found, one step at a time.
 *
 * `run` is injected so a test drives the decision without spawning an
 * installer. Answers the steps it ran, in order.
 */
export async function healSecurityLayer(
  findings: readonly SelfHealFinding[],
  run: (step: string, cmd: string, args: string[]) => Promise<boolean>,
): Promise<string[]> {
  const healed: string[] = []
  for (let i = 0, { length } = findings; i < length; i += 1) {
    const finding = findings[i]!
    // eslint-disable-next-line no-await-in-loop -- repairs are sequential
    const ok = await run(finding.step, process.execPath, [finding.script])
    if (ok) {
      healed.push(finding.step)
    }
  }
  return healed
}
