/*
 * @file The security-layer half of `prepare`: probe the pieces that go missing
 *   between installs and repair the ones a cheap check can prove broken.
 *   WHY THESE THREE. Each is installed once by a `setup:*` step and then
 *   silently rots, and each rots into a SILENT failure rather than an error:
 *
 *   - The `x-keel-security--keel://` handler is registered by
 *     `setup/url-scheme.mts`, which nothing calls. A statusline link renders,
 *     the click reaches an OS with no handler, and the click is lost. The same
 *     handler also breaks by moving the checkout, since the bundle's executable
 *     names an absolute path.
 *   - The sfw PATH handle is a symlink chain: `bin/sfw` →
 *     `rack/sfw/<ver>-<flavor>` → `_dlx/<hash>/`. That last hop is a symlink AT
 *     the `_dlx` dir (install-sfw.mts's `refreshSymlink`), and lib-stable's
 *     `cleanDlxCache` recursively deletes any `_dlx` entry older than
 *     `DLX_BINARY_CACHE_TTL`, seven days. Leave sfw untouched for a week and
 *     `bin/sfw` still resolves on PATH, then fails to exec.
 *   - The persistent CA pair backs every proxied fetch. Without it, pnpm's Rust
 *     tarball fetcher, cargo, uv and go fail `UnknownIssuer` on an uncached
 *     download, which reads as a network fault rather than a missing file.
 *     EVERY PROBE IS CHEAP AND FAIL-SOFT. `prepare` runs on every pnpm
 *     invocation, so a probe is a `lstat` and never a network call, and a
 *     repair that cannot run must never be why an install fails.
 */

import { existsSync, lstatSync, readlinkSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import {
  SFW_CA_BASENAME,
  SFW_CA_HOME_RELATIVE_DIR,
} from '../../../.claude/hooks/vowen/_shared/sfw-ca.mts'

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
 * Whether a symlink chain ends at something that exists.
 *
 * `existsSync` follows links, so it answers false for a dangling one — but it
 * answers false for an ABSENT one too, and those need different words. This
 * separates them: a link that is present and points at nothing is the GC
 * casualty worth repairing.
 */
export function isDanglingLink(linkPath: string): boolean {
  let stats
  try {
    stats = lstatSync(linkPath)
  } catch {
    // Absent, which is not dangling.
    return false
  }
  if (!stats.isSymbolicLink()) {
    return false
  }
  return !existsSync(linkPath)
}

/**
 * Whether the URL-scheme handler names a checkout that is no longer here.
 *
 * The bundle's executable hard-codes an absolute path to `keel-url-action`,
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
  readonly caCertPath: string
  readonly tlsTrustStatePath?: string | undefined
  readonly tlsTrustBundlePath?: string | undefined
  readonly repoRoot: string
  readonly sfwHandlePath: string
  readonly urlHandlerAppPath: string
}): SelfHealFinding[] {
  const opts = { __proto__: null, ...config } as typeof config
  const findings: SelfHealFinding[] = []
  if (!existsSync(opts.urlHandlerAppPath)) {
    findings.push({
      detail:
        'the x-keel-security--keel:// handler is not registered, so a click on a keel link goes nowhere',
      script: 'scripts/vowen/setup/url-scheme.mts',
      step: 'url-scheme',
    })
  } else if (urlHandlerPointsElsewhere(opts.urlHandlerAppPath, opts.repoRoot)) {
    findings.push({
      detail:
        'the x-keel-security--keel:// handler names a different checkout, so a click launches nothing',
      script: 'scripts/vowen/setup/url-scheme.mts',
      step: 'url-scheme',
    })
  }
  if (isDanglingLink(opts.sfwHandlePath)) {
    findings.push({
      detail:
        'the sfw PATH handle dangles — its _dlx entry aged past the 7-day cache TTL and was collected',
      script: 'scripts/vowen/install-sfw.mts',
      step: 'install-sfw',
    })
  }
  if (!existsSync(opts.caCertPath)) {
    findings.push({
      detail:
        'the persistent sfw CA is missing, so an uncached cargo/uv/go download fails UnknownIssuer',
      script: 'scripts/vowen/setup/sfw-ca.mts',
      step: 'sfw-ca',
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
      script: 'scripts/vowen/setup/tls/run.mts',
      step: 'tls-trust',
    })
  }
  return findings
}

/**
 * The paths the findings are resolved against on this machine.
 */
export function selfHealPaths(homeDir: string): {
  caCertPath: string
  tlsTrustBundlePath: string
  tlsTrustStatePath: string
  sfwHandlePath: string
  urlHandlerAppPath: string
} {
  // Built from the canonical constants rather than re-spelled, so a CA move
  // reaches this probe instead of leaving it healing a path nothing uses.
  const socketHome = path.join(homeDir, '.vowen')
  const tlsTrustDirectory = path.join(socketHome, 'tls-trust')
  return {
    caCertPath: path.join(
      homeDir,
      ...SFW_CA_HOME_RELATIVE_DIR.split('/'),
      `${SFW_CA_BASENAME}.crt`,
    ),
    tlsTrustBundlePath: path.join(tlsTrustDirectory, 'ca-bundle.pem'),
    tlsTrustStatePath: path.join(tlsTrustDirectory, 'state.json'),
    sfwHandlePath: path.join(socketHome, '_keel', 'bin', 'sfw'),
    urlHandlerAppPath: path.join(
      socketHome,
      'app',
      'keel-url-handler.app',
      'Contents',
      'MacOS',
      'keel-url-handler',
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
