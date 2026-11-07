/*
 * @file One opener for every URL a keel script hands to a human, and the only
 *   place the platform-opener ternary lives.
 *
 *   Why it exists: the platform opener alone lands the URL as a TAB in whatever
 *   browser window happens to be frontmost. On macOS `open <url>` hands the URL
 *   to the ALREADY RUNNING default browser, which appends a tab to the
 *   operator's own browsing session. A gate URL buried as tab 34 beside their
 *   real work is a URL nobody notices, and these URLs are the ones a run is
 *   blocked on.
 *
 *   A new window needs the BROWSER's own flag, not the opener's: `open`,
 *   `xdg-open`, and `start` have no new-window switch to pass. Chromium and
 *   Firefox both take `--new-window`, and a running instance answers it through
 *   its own process singleton, so invoking the binary directly opens a new
 *   window in the session the operator is already signed into. When no known
 *   browser binary is present the plain platform opener still runs, so a machine
 *   this does not recognize degrades to the previous behavior rather than
 *   failing to open anything.
 */

import { existsSync } from 'node:fs'
import process from 'node:process'
import { getNodeChildProcess } from '@fleet/lib-stable/node/child-process'

import { CHROME_APP_BINARY } from './chrome-binary.mts'

/**
 * Browser binaries that accept `--new-window`, in the order to try them. Chrome
 * leads because keel browser setup installs and validates Chrome.
 */
export const NEW_WINDOW_BROWSERS: Readonly<Record<string, readonly string[]>> =
  {
    darwin: [
      CHROME_APP_BINARY,
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Firefox.app/Contents/MacOS/firefox',
    ],
    linux: [
      '/usr/bin/google-chrome',
      '/usr/bin/chromium',
      '/usr/bin/microsoft-edge',
      '/usr/bin/firefox',
    ],
    win32: [
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    ],
  }

/**
 * The environment variable that points at a browser binary this does not know
 * about, so an operator with an unusual install is not stuck with a tab.
 */
export const BROWSER_BINARY_ENV_VAR = 'KEEL_BROWSER_BINARY'

/**
 * Set by a suite that MOCKS the injected spawn and wants to assert on the
 * opener's invocation. Without it a test run never spawns at all, which is the
 * safe default; with it the call proceeds into whatever the suite mocked.
 */
export const ALLOW_SPAWN_ENV_VAR = 'KEEL_OPEN_URL_ALLOW_SPAWN'

/**
 * True when the opener must NOT spawn: a test runner with no explicit opt-in.
 * Vitest sets `VITEST` in the worker and `NODE_ENV=test` covers the other
 * runners. Pure apart from the env read; exported for tests.
 */
export function shouldSkipSpawn(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const underRunner = Boolean(env['VITEST']) || env['NODE_ENV'] === 'test'
  return underRunner && !env[ALLOW_SPAWN_ENV_VAR]
}

/**
 * The platform's generic URL opener. It cannot ask for a new window, so it is
 * the fallback rather than the first choice.
 */
export function platformOpener(platform: NodeJS.Platform): string {
  if (platform === 'darwin') {
    return 'open'
  }
  return platform === 'win32' ? 'start' : 'xdg-open'
}

/**
 * The first `--new-window` capable browser present on this platform, or
 * undefined when none is. The env override wins outright.
 */
export function resolveNewWindowBrowser(
  options?:
    | {
        env?: Record<string, string | undefined> | undefined
        exists?: ((filePath: string) => boolean) | undefined
        platform?: NodeJS.Platform | undefined
      }
    | undefined,
): string | undefined {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const env = opts.env ?? process.env
  const exists = opts.exists ?? existsSync
  const platform = opts.platform ?? process.platform
  const override = env[BROWSER_BINARY_ENV_VAR]
  if (typeof override === 'string' && override !== '') {
    return exists(override) ? override : undefined
  }
  const candidates = NEW_WINDOW_BROWSERS[platform] ?? []
  for (let i = 0, { length } = candidates; i < length; i += 1) {
    const candidate = candidates[i]!
    if (exists(candidate)) {
      return candidate
    }
  }
  return undefined
}

/**
 * The command and args that open `url`, preferring a NEW WINDOW. Pure, so the
 * choice is unit-testable without spawning a browser.
 */
export function buildOpenUrlInvocation(
  url: string,
  options?: Parameters<typeof resolveNewWindowBrowser>[0] | undefined,
): { args: string[]; command: string; newWindow: boolean } {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const platform = opts.platform ?? process.platform
  const browser = resolveNewWindowBrowser(options)
  if (browser) {
    return { args: ['--new-window', url], command: browser, newWindow: true }
  }
  return { args: [url], command: platformOpener(platform), newWindow: false }
}

/**
 * Open `url` for the operator in a new browser window, fire-and-forget.
 *
 * Never throws and never waits: a run is not allowed to fail because a browser
 * did not launch, and every caller also prints the URL so the operator can open
 * it by hand. Answers whether a new window was requested, which is what a
 * caller reports when it wants to tell the operator where to look.
 */
export function openUrlInNewWindow(
  url: string,
  options?:
    | (Parameters<typeof resolveNewWindowBrowser>[0] & {
        spawn?: ReturnType<typeof getNodeChildProcess>['spawn'] | undefined
      })
    | undefined,
): boolean {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const platform = opts.platform ?? process.platform
  const spawnFn = opts.spawn ?? getNodeChildProcess().spawn
  const invocation = buildOpenUrlInvocation(url, options)
  // Default-deny under a runner, with two ways through: an injected `spawn`,
  // since a caller passing its own spy is asking to observe the call, or the
  // ALLOW_SPAWN_ENV_VAR opt-in for a suite that mocked the injected spawn and
  // asserts on the invocation. Forgetting both costs an assertion, never a
  // stray window.
  if (!opts.spawn && shouldSkipSpawn()) {
    return invocation.newWindow
  }
  try {
    const child = spawnFn(invocation.command, invocation.args, {
      detached: true,
      // `start` is a cmd.exe builtin rather than an executable, and only the
      // fallback lane ever reaches it.
      shell: !invocation.newWindow && platform === 'win32',
      stdio: 'ignore',
    })
    child.on('error', () => {})
    child.unref()
  } catch {
    // Best-effort: the printed URL is the fallback.
  }
  return invocation.newWindow
}
