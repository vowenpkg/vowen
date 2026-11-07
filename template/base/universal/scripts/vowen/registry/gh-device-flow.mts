/*
 * @file Run `gh`'s device flow and hand the one-time code to the operator for
 *   attended approval in the sanctioned keel browser.
 *
 *   Split out of `gh-auth.mts` because two callers need it and only one of
 *   them is the router: the scope lease (`gh-scope-lease.mts`) grants a scope
 *   through the SAME flow a login uses, and a lease that reached back into the
 *   CLI entry for it would make the entry a dependency of the pipeline that
 *   calls it. The router now owns argv routing and nothing else.
 *
 *   Nothing here writes a code, a token, or a scope to any surface but the
 *   operator's own terminal, and the code is teed rather than intercepted so
 *   it stays visible even when the browser step cannot start.
 */

import process from 'node:process'

import { debugNs } from '@fleet/lib-stable/debug/output'
import { errorMessage } from '@fleet/lib-stable/errors/message'
import { getDefaultLogger } from '@fleet/lib-stable/logger/default'
import { spawn } from '@fleet/lib-stable/process/spawn/child'

import { assertBrowserBridgeReady } from '../ai/browser/bridge.mts'

import {
  DEVICE_LOGIN_URL,
  enterDeviceCodeInBrowser,
} from './gh-device-code.mts'

const logger = getDefaultLogger()

const DEBUG_NS = 'keel:gh-auth'

// The standing read-only organization scope supports repository and team
// inspection. Workflow and package access cover their named keel needs.
export const GH_LOGIN_SCOPES: readonly string[] = [
  'read:org',
  'read:packages',
  'workflow',
]

// The full argv of the canonical browser login. Exported so tests can hold
// it in lock-step with the Fix line formatGhAuthFailure prescribes.
export const GH_LOGIN_ARGS: readonly string[] = [
  'auth',
  'login',
  '--hostname',
  'github.com',
  '--git-protocol',
  'ssh',
  '--scopes',
  GH_LOGIN_SCOPES.join(','),
  '--web',
]

/**
 * The canonical login command as one pasteable string, for gates and docs.
 */
export function renderGhLoginCommand(): string {
  return `gh ${GH_LOGIN_ARGS.join(' ')}`
}

/**
 * Gh's device code, as printed by `First copy your one-time code: FC47-DB80`.
 *
 * Two groups of four from gh's own alphabet. Anchored on word boundaries so a
 * hash or a version string in surrounding output cannot match.
 */
const DEVICE_CODE_RE = /\b([0-9A-Z]{4}-[0-9A-Z]{4})\b/

// A chunk boundary can land inside the code, so matching is done against a
// rolling tail rather than each chunk alone. Two codes' worth is plenty.
const TAIL_LIMIT = 64

/**
 * Pass every byte of `source` through to `sink`, watching for the device code.
 *
 * `onCode` fires once per stream. The device flow deduplicates both streams.
 */
export function teeWatchingForDeviceCode(
  source: NodeJS.ReadableStream | null | undefined,
  sink: NodeJS.WritableStream | null,
  onCode: (code: string) => void,
  options?: { readonly isRedundant?: (() => boolean) | undefined } | undefined,
): void {
  const opts = { __proto__: null, ...options } as typeof options
  if (!source) {
    return
  }
  const isRedundant = opts?.isRedundant
  let tail = ''
  let found = false
  source.on('data', (chunk: Buffer | string) => {
    const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    // The mirror stays on until the caller says gh has nothing left to add.
    // Everything before that point — the code, the URL beside it, any prompt —
    // is what an operator falls back to when the browser cannot be driven, and
    // the code line in particular has no substitute if DEVICE_CODE_RE ever
    // stops matching gh's format.
    if (sink && !isRedundant?.()) {
      sink.write(text)
    } else {
      debugNs(DEBUG_NS, text.trimEnd())
    }
    if (found) {
      return
    }
    // Match the WHOLE arrival, then keep a tail for next time. Trimming first
    // drops the code whenever a chunk is longer than the limit: gh emits the
    // code line and the URL line together, about 120 characters, so the last
    // 64 are the URL and the code is gone before the regex runs.
    const arrival = tail + text
    const match = DEVICE_CODE_RE.exec(arrival)
    tail = arrival.slice(-TAIL_LIMIT)
    if (match) {
      found = true
      onCode(match[1]!)
    }
  })
}

/**
 * A `BROWSER` value that opens nothing, so gh does not race us to a window.
 *
 * Gh opens the operator's default browser as soon as the device code is
 * printed. That window is not the keel session — no agent banner, no tab
 * mark, and possibly a different GitHub account — so it is suppressed and the
 * sanctioned session is driven instead. gh reads `$BROWSER` as a command line
 * and appends the URL, so any command that ignores its arguments and exits 0
 * will do.
 *
 * Node is that command: `true` is not on PATH on Windows, but the binary
 * running this script is by definition present everywhere this script runs.
 * Quoted because an execPath can contain spaces.
 */
export function noOpBrowserCommand(execPath: string): string {
  return `"${execPath}" -e ""`
}

/**
 * Say so when the browser step never started.
 *
 * Gh exiting is not evidence the code was carried: gh prints the code, waits
 * for an approval it never learns the source of, and exits the same way whether
 * this wrapper drove a window or did nothing at all. So the only honest signal
 * is whether the code was ever SEEN, and it has to be stated rather than
 * inferred from an exit code.
 *
 * Silence here is the failure this exists to stop. An operator watching a
 * terminal that printed a code and then nothing has no way to tell "the window
 * is opening" from "no window is coming", and the flow has an expiring window,
 * so the wrong guess costs the whole login. `wired` separates the two causes:
 * streams that never arrived (a spawn-shape change) from streams that carried
 * no code (gh changed its wording, or it exited before printing one).
 */
export function reportSkippedBrowserStep(state: {
  sawCode: boolean
  wired: boolean
}): void {
  if (state.sawCode) {
    return
  }
  logger.warn(
    state.wired
      ? 'gh:auth: gh exited without printing a device code this run, so the browser ' +
          'step never started. Nothing is wrong with your login state — re-run, and if ' +
          `gh prints a code again, enter it at ${DEVICE_LOGIN_URL} by hand.`
      : `gh:auth: the browser step never started. Enter the code gh printed at ${DEVICE_LOGIN_URL}.`,
  )
}

export interface GhDeviceFlowOptions {
  args?: readonly string[] | undefined
  expectedLogin?: string | undefined
  repository?: string | undefined
  signal?: AbortSignal | undefined
  timeoutMs?: number | undefined
}

const DEVICE_FLOW_TIMEOUT_MS = 13 * 60_000

function reportManualDeviceFallback(reason: string): void {
  logger.warn(
    `gh:auth: ${reason}. Enter the code printed above at ${DEVICE_LOGIN_URL} to finish login.`,
  )
}

function waitForGhBrowserPreflight(
  deadline: number,
  signal: AbortSignal | undefined,
): Promise<boolean> {
  return new Promise(resolve => {
    let finished = false
    const timer = setTimeout(
      () =>
        finish({
          ready: false,
          error: new Error('browser preflight timed out'),
        }),
      Math.max(1, deadline - Date.now()),
    )
    function finish(result: {
      ready: boolean
      error?: unknown | undefined
    }): void {
      if (finished) {
        return
      }
      finished = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
      if (result.error !== undefined) {
        logger.warn(
          `gh:auth: browser preflight failed (${errorMessage(result.error)}). The login will continue with manual approval.`,
        )
      }
      resolve(result.ready)
    }
    function cancel(): void {
      finish({ ready: false })
    }
    signal?.addEventListener('abort', cancel, { once: true })
    if (signal?.aborted) {
      cancel()
      return
    }
    try {
      void assertBrowserBridgeReady().then(
        () => finish({ ready: true }),
        error => finish({ ready: false, error }),
      )
    } catch (error) {
      finish({ ready: false, error })
    }
  })
}

export async function spawnGhDeviceFlowWith(
  spawnFn: (
    command: string,
    args: string[],
    options: Record<string, unknown>,
  ) => Promise<unknown>,
  options: GhDeviceFlowOptions = {},
): Promise<number> {
  if (options.signal?.aborted) {
    return 1
  }
  const requestedTimeout = options.timeoutMs ?? DEVICE_FLOW_TIMEOUT_MS
  if (!Number.isSafeInteger(requestedTimeout) || requestedTimeout <= 0) {
    return 1
  }
  const deadline =
    Date.now() + Math.min(requestedTimeout, DEVICE_FLOW_TIMEOUT_MS)
  const ready = await waitForGhBrowserPreflight(deadline, options.signal)
  if (options.signal?.aborted || Date.now() >= deadline) {
    return 1
  }
  const timeoutMs = deadline - Date.now()
  const loginDone = new AbortController()
  return await new Promise<number>(resolve => {
    let finished = false
    let sawCode = false
    let browserApprovalCompleted = false
    let child:
      | {
          kill?: ((signal: NodeJS.Signals) => boolean) | undefined
          stdout?: NodeJS.ReadableStream | null | undefined
          stderr?: NodeJS.ReadableStream | null | undefined
        }
      | undefined
    const timer = setTimeout(
      () => stop('device authorization timed out'),
      timeoutMs,
    )
    function finish(code: number): void {
      if (finished) {
        return
      }
      finished = true
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', cancel)
      loginDone.abort()
      resolve(code)
    }
    function stop(reason: string): void {
      if (finished) {
        return
      }
      let detail = reason
      try {
        child?.kill?.('SIGKILL')
      } catch (error) {
        detail += `; child termination failed (${errorMessage(error)})`
      }
      finish(1)
      logger.warn(
        `gh:auth: ${detail}. Run \`pnpm run ai:drive:doctor\`, then retry this command.`,
      )
    }
    function cancel(): void {
      stop('device authorization was cancelled')
    }
    function announce(code: string): void {
      if (sawCode || finished) {
        return
      }
      sawCode = true
      if (!ready) {
        reportManualDeviceFallback('Browser automation is unavailable')
        return
      }
      void enterDeviceCodeInBrowser(code, {
        deadline,
        expectedLogin: options.expectedLogin,
        signal: loginDone.signal,
      }).then(
        user => {
          if (finished) {
            return
          }
          if (!user) {
            reportManualDeviceFallback('Browser approval was not confirmed')
            return
          }
          browserApprovalCompleted = true
          logger.success(`gh:auth: device approval completed as ${user}.`)
        },
        (error: unknown) => {
          if (!finished) {
            reportManualDeviceFallback(
              `Browser approval failed (${errorMessage(error)})`,
            )
          }
        },
      )
    }
    options.signal?.addEventListener('abort', cancel, { once: true })
    try {
      const running = spawnFn('gh', [...(options.args ?? GH_LOGIN_ARGS)], {
        env: {
          ...process.env,
          BROWSER: noOpBrowserCommand(process.execPath),
          GH_BROWSER: noOpBrowserCommand(process.execPath),
        },
        input: '\n',
        stdio: ['pipe', 'pipe', 'pipe'],
        timeout: timeoutMs,
      })
      child = (running as { process?: typeof child | undefined }).process
      void running.then(
        () => {
          if (!finished) {
            reportSkippedBrowserStep({ sawCode, wired: Boolean(child) })
            finish(0)
          }
        },
        (error: unknown) => {
          if (!finished) {
            reportSkippedBrowserStep({ sawCode, wired: Boolean(child) })
            const code = (error as { code?: number | undefined } | null)?.code
            finish(typeof code === 'number' && code !== 0 ? code : 1)
          }
        },
      )
      if (!child?.stdout && !child?.stderr) {
        stop(
          'spawned gh has no readable streams; the browser step cannot start',
        )
        return
      }
      teeWatchingForDeviceCode(child.stdout, process.stdout, announce, {
        isRedundant: () => browserApprovalCompleted,
      })
      teeWatchingForDeviceCode(child.stderr, process.stderr, announce)
    } catch (error) {
      stop(`could not start device authorization (${errorMessage(error)})`)
    }
  })
}

/**
 * Run the canonical browser login through the real spawn.
 */
export async function spawnGhLogin(
  options: {
    expectedLogin?: string | undefined
    repository?: string | undefined
  } = {},
): Promise<number> {
  return await spawnGhDeviceFlowWith(
    spawn as unknown as (
      command: string,
      args: string[],
      options: Record<string, unknown>,
    ) => Promise<unknown>,
    options,
  )
}
