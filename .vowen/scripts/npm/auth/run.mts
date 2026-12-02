#!/usr/bin/env node
/*
 * @file PTY wrapper for npm's browser-based 2FA web-auth flow, for `npm
 *   publish|login|deprecate|owner|access|...` run from a NON-interactive agent
 *   shell. WHY THIS EXISTS. npm's write operations require 2FA. On a real
 *   terminal npm runs a web-auth flow: it prints "Authenticate your account
 *   at:" plus a `https://www.npmjs.com/auth/cli/<id>` URL, opens the browser,
 *   and polls the registry until the human approves. Two things break that flow
 *   under an agent:
 *
 *   1. NO TTY. The agent's Bash channel is not a terminal, so npm decides it
 *      cannot do an interactive/web flow and errors `EOTP` instead of opening
 *      the browser and staying alive to poll.
 *   2. MASKED OUTPUT. The agent harness redacts the auth URL in displayed tool
 *      output as `auth/cli/***`, so the URL can never be relayed by reading
 *      what the terminal shows. THE FIX. Run npm under a pseudo-terminal so it
 *      believes it has a TTY and performs its native open-and-poll web flow,
 *      staying alive until the human authenticates. `script -q /dev/null npm
 *      ...` is the zero-dependency PTY on macOS and BSD; util-linux `script -q
 *      -c '<cmd>' /dev/null` is the Linux form. We stream npm's output straight
 *      through to the caller AND watch the RAW process stream for the auth URL.
 *      The raw URL goes only to the constrained Browse task. Displayed
 *      output redacts its query, fragment, and CLI grant path. The wrapper also
 *      suppresses the CLI's own browser opener. An `--otp=<code>` operation
 *      needs no browser, so it runs directly with inherited stdio. TOOL
 *      SELECTION. `login` and
 *      `adduser` run through `pnpm login` when pnpm is on PATH: pnpm 11 drives
 *      the SAME browser web-auth flow (verified 2026-07-28 — it prints
 *      "Authenticate your account at:" + an npmjs.com/login URL this watcher
 *      already matches) and, being pnpm, it passes the `devEngines` gate that
 *      makes bare `npm login` fail EBADDEVENGINES inside every pnpm-enforced
 *      vowen repo (the aiah 0.0.1 release hit exactly that). The tokens SPLIT,
 *      though: pnpm 11's web login keeps its token in pnpm's own config, and
 *      bare npm keeps reading ~/.npmrc — a green `pnpm login` can leave every
 *      npm op 401ing minutes later (three trust-sweep rounds, 2026-07-31).
 *      The split-token guard below makes one `login` mean BOTH tools hold a
 *      live token. `--npm` forces npm (stripped before exec), and an
 *      `--otp` run stays on npm since `pnpm login` takes no OTP flag. Every
 *      other operation stays on npm. Usage: node
 *      .vowen/scripts/npm/auth/run.mts
 *      <publish|login|deprecate|owner|access|...> [args] [--npm]
 */

import process from 'node:process'
import { reapAbandonedAuthFlows } from '../../agent-orphan-sweep.mts'
import { readPnpmRegistryToken } from '../auth-token.mts'
import { npmAuthUsage, parseNpmAuthArgs } from './arguments.mts'
import { saveExplicitNpmBrowserSelection } from './selection.mts'
import { stripVTControlCharacters } from 'node:util'

import { errorMessage } from '../../errors/message.mts'

import {
  getScriptArgs,
  getScriptLogger,
  scriptStdio,
  writeScriptStderr,
  writeScriptStdout,
} from '../../process/script-output.mts'
import { spawn, spawnSync } from '../../process/child-process.mts'
import { isWin32 } from '../../constants/platform.mts'

import { isMainModule } from '../../process/is-main-module.mts'
import {
  createNpmAuthBrowserFlow,
  finishNpmAuthBrowser,
  openNpmAuthBrowser,
  verifyExplicitNpmBrowserSelection,
} from '../auth-browser-flow.mts'
import { redactNativeNpmGrantOutput } from '../../registry/npm/native-login.mts'
import { runMain } from '../../process/main/run.mts'
import { npmScratchCwd } from '../../registry/npm/shared.mts'

import type { ScriptMeta } from '../../process/main/run.mts'
import type { NpmPublishContext } from '../../registry/npm/publish-context.mts'
import { getEnvValue } from '../../env/rewire.mts'
import { createStateMachine } from '../../state-machine.mts'
import {
  resolveNpmLoginRequestIdentity,
  withPendingNpmLoginExitCode,
} from './pending.mts'
import {
  installNpmToken,
  npmWhoamiWithToken,
  persistNpmLoginToken,
  resolveNpmAuth,
  storeKeychainNpmToken,
} from './credentials.mts'

const logger = getScriptLogger()

// Operations that carry NO package/repo context — auth and registry-settings
// ops that work identically from any directory. These default to
// npmScratchCwd(): run from a vowen repo they otherwise die on the
// devEngines pnpm veto before ever reaching auth (burned two sweep rounds,
// 2026-07-31). Package-context ops (publish, deprecate, access, owner…) keep
// the caller's cwd — publish MUST run where the package lives.
const CWD_FREE_OPS: ReadonlySet<string> = new Set([
  'adduser',
  // `dist-tag` names its target explicitly (`add <pkg>@<version> <tag>`), so it
  // never needs the package's directory — and running it from one trips the
  // devEngines veto this set exists to avoid.
  'dist-tag',
  'login',
  'logout',
  'stage',
  'token',
  'trust',
  'whoami',
])

/**
 * The cwd an operation runs from: an explicit caller cwd always wins; a
 * cwd-free op falls back to the scratch dir; package-context ops keep the
 * process cwd. Pure; exported for tests.
 */
export function resolveOpCwd(
  operation: string | undefined,
  injected: string | undefined,
): string | undefined {
  if (injected !== undefined) {
    return injected
  }
  return operation !== undefined && CWD_FREE_OPS.has(operation)
    ? npmScratchCwd()
    : undefined
}

// The npm subcommands whose write path triggers the 2FA web-auth flow. Used by
// --help text and the sibling npm-2fa-needs-pty-guard; kept here so the one list
// of auth-gated operations lives beside the runner that services them.
export const AUTH_OPERATIONS: readonly string[] = [
  'access',
  'deprecate',
  // Moving or deleting a dist-tag is an account-level write: npm answers a bare
  // `npm dist-tag add|rm` with EOTP and masks the auth URL as `auth/cli/***`,
  // which is precisely what this runner un-masks.
  'dist-tag',
  'login',
  'owner',
  'publish',
  // Reading or rewriting a package's trusted-publisher binding is 2FA-gated
  // the same way, and `npm trust` is the only lane that can WRITE one: npm's
  // bot management rejects state-changing transactions from a driven browser.
  'trust',
  'unpublish',
]

// The two prompt phrases npm prints immediately before the web-auth URL: the
// happy path and the error/authorize path. Detection is anchored on one of
// these so arbitrary npmjs.com URLs elsewhere in the output can never be
// mistaken for the auth URL.
const AUTH_PROMPT_RE =
  /Authenticate your account at:|Open this URL in your browser to authenticate:|Login at:/i

// A concrete npm web-auth URL: an npmjs.com host with an `/auth/cli/<id>` or a
// `/login` path. The character classes EXCLUDE `*` on purpose — the agent
// harness renders the redacted URL as `auth/cli/***`, so a masked display can
// never satisfy this pattern. We only ever extract from the raw process stream,
// and this makes that guarantee structural rather than incidental.
const NPM_AUTH_URL_CANDIDATE_RE = /https?:\/\/[^\s]+/giu

/**
 * Extract the npm web-auth URL from a chunk of npm output. Returns the FIRST
 * `https://www.npmjs.com/auth/cli/<id>` or login URL that appears after one of
 * npm's auth prompts, or `undefined` when no prompt-anchored, unmasked URL is
 * present. ANSI/spinner noise around the phrase and URL is tolerated because
 * the scan is a forward regex from the prompt, not a line-exact parse.
 */
export function extractNpmAuthUrl(text: string): string | undefined {
  const plainText = stripVTControlCharacters(text)
  const prompt = AUTH_PROMPT_RE.exec(plainText)
  if (!prompt) {
    return undefined
  }
  const candidates =
    plainText.slice(prompt.index).match(NPM_AUTH_URL_CANDIDATE_RE) ?? []
  return candidates.find(isNpmAuthUrl)
}

function isNpmAuthUrl(candidate: string): boolean {
  let url: URL
  try {
    url = new URL(candidate)
  } catch {
    return false
  }
  if (
    url.protocol !== 'https:' ||
    (url.hostname !== 'npmjs.com' && url.hostname !== 'www.npmjs.com') ||
    url.username ||
    url.password ||
    url.port ||
    url.hash
  ) {
    return false
  }
  if (/^\/auth\/cli\/[a-z0-9._-]+$/iu.test(url.pathname)) {
    return !url.search
  }
  if (url.pathname !== '/login') {
    return false
  }
  const keys = [...url.searchParams.keys()]
  const next = url.searchParams.get('next')
  return (
    keys.every(key => key === 'next') &&
    (next === null || (next.startsWith('/') && !next.startsWith('//')))
  )
}

export function redactNpmAuthOutput(text: string): string {
  return redactNativeNpmGrantOutput(text)
}

/**
 * True when the npm args already carry an `--otp` flag (`--otp <code>` or
 * `--otp=<code>`). With an OTP supplied npm needs no browser, so the wrapper
 * passes straight through to npm.
 */
export function hasOtpFlag(args: readonly string[]): boolean {
  return args.some(a => a === '--otp' || a.startsWith('--otp='))
}

export interface AuthToolPlan {
  readonly tool: 'npm' | 'pnpm'
  readonly args: readonly string[]
}

/**
 * Whether this plan is a pnpm web login, the one plan that must NOT get a PTY.
 *
 * Pnpm skips its open-in-browser prompt when stdin is not a TTY, and its web
 * login is headless: print the URL, poll the done endpoint. `script` hands it
 * a pty, so it prompts, nothing types, and the run dies on
 * ERR_PNPM_WEBAUTH_TIMEOUT. Pure; exported for tests.
 */
export function isPnpmWebLogin(plan: AuthToolPlan): boolean {
  return plan.tool === 'pnpm' && plan.args[0] === 'login'
}

/**
 * Pick the tool that runs this operation. `login`/`adduser` and the staged-
 * publish ops (`stage list|approve|reject`) go through pnpm when it is
 * available — same browser web-auth flow, and pnpm 11 keeps its OWN valid
 * token in config.yaml while a stale ~/.npmrc entry can leave bare npm
 * 401ing (the aiah 0.0.1 release hit exactly that: pnpm whoami answered
 * while npm whoami failed). pnpm is also immune to the `devEngines` gate
 * that fails bare npm inside a vowen repo. `--npm` forces npm, stripped
 * from the args before exec, and an `--otp` run stays on npm, which owns
 * that flag. Everything else stays npm. Pure; exported for tests.
 */
export function resolveAuthTool(
  argv: readonly string[],
  config: { pnpmAvailable: boolean },
): AuthToolPlan {
  const opts = { __proto__: null, ...config } as { pnpmAvailable: boolean }
  const forceNpm = argv.includes('--npm')
  const args = argv.filter(a => a !== '--npm')
  const operation = args[0]
  const isLogin = operation === 'adduser' || operation === 'login'
  const isStage = operation === 'stage'
  if (
    (isLogin || isStage) &&
    opts.pnpmAvailable &&
    !forceNpm &&
    !hasOtpFlag(args)
  ) {
    return {
      tool: 'pnpm',
      args: isLogin ? ['login', ...args.slice(1)] : args,
    }
  }
  return { tool: 'npm', args }
}

export interface PtyInvocation {
  readonly command: string
  readonly args: readonly string[]
}

/**
 * Build the `script`-based PTY invocation that runs `npm <npmArgs>` under a
 * pseudo-terminal. macOS/BSD `script` takes the command as trailing args after
 * the typescript file; util-linux `script` takes it via `-c`. Returns
 * `undefined` on platforms without `script` (Windows), where the caller falls
 * back to running npm directly.
 */
export function buildPtyInvocation(
  platform: NodeJS.Platform,
  npmArgs: readonly string[],
  tool: 'npm' | 'pnpm' = 'npm',
): PtyInvocation | undefined {
  if (platform === 'win32') {
    return undefined
  }
  if (platform === 'linux') {
    const inner = [tool, ...npmArgs].map(quoteForShell).join(' ')
    return { command: 'script', args: ['-q', '-c', inner, '/dev/null'] }
  }
  // macOS + the BSDs: `script -q /dev/null <tool> <args...>`.
  return { command: 'script', args: ['-q', '/dev/null', tool, ...npmArgs] }
}

// Minimal single-quote shell escaping for the Linux `script -c` command string.
// Array-based spawn args stay unquoted; only the Linux `-c` path joins into one
// string, so this is the one place a token needs escaping.
function quoteForShell(token: string): string {
  return `'${token.replaceAll("'", `'\\''`)}'`
}

export interface RunConfig {
  readonly browserId?: string | undefined
  readonly publishContext?: NpmPublishContext | undefined
  readonly reauthenticate?: boolean | undefined
  readonly argv: readonly string[]
  readonly platform: NodeJS.Platform
  readonly isTty?: boolean | undefined
  readonly env: NodeJS.ProcessEnv
  // Working directory for the npm child. Programmatic callers (the
  // placeholder reservation script publishes from an assembled temp dir) set
  // it; the CLI leaves it undefined = the caller's cwd.
  readonly cwd?: string | undefined
  readonly output?: ((chunk: Uint8Array) => void) | undefined
  readonly onBrowserTaskStarted?: (() => void) | undefined
  readonly onBrowserTaskFinished?:
    | ((account: string | undefined) => void)
    | undefined
}

/**
 * True when the operation cannot launch authentication or an OTP is supplied.
 */
export function isPassthrough(config: {
  readonly args: readonly string[]
}): boolean {
  const operation = config.args[0]
  const stageOperation = config.args[1]
  const needsBrowserAuth =
    (operation !== undefined && AUTH_OPERATIONS.includes(operation)) ||
    (operation === 'stage' &&
      (stageOperation === 'approve' || stageOperation === 'reject'))
  return operation === undefined || !needsBrowserAuth || hasOtpFlag(config.args)
}

// Run `cmd args` inheriting all stdio and resolve with its exit code. The direct
// (non-PTY) path for the TTY / --otp passthrough and for platforms without
// `script`.
// Stdio is inherited and the exact child exit code is propagated.
function runInherit(
  cmd: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  cwd?: string | undefined,
): Promise<number> {
  return new Promise(resolve => {
    const child = spawn(cmd, [...args], {
      stdio: scriptStdio('inherit'),
      env,
      cwd,
      throws: false,
    })
    child.process.on('error', () => resolve(1))
    child.process.on('exit', code => resolve(code ?? 1))
    void child.catch(() => undefined)
  })
}

// Run npm under the PTY: stream npm's output through to the caller while
// watching the raw stream for the auth URL, opening it on first match. Resolves
// with npm's exit code.
// PTY web-auth requires streaming stdio and a live URL watcher on the raw child
// stream.
function runUnderPty(
  pty: PtyInvocation,
  config: RunConfig,
  stdin: 'ignore' | 'inherit' = 'inherit',
): Promise<number> {
  const flow = createNpmAuthBrowserFlow(
    () =>
      logger.warn(
        'npm browser cleanup was not confirmed. The attended tab remains open.',
      ),
    {
      onBrowserTaskFinished: account => config.onBrowserTaskFinished?.(account),
    },
  )
  return new Promise<number>(resolve => {
    const child = spawn(pty.command, [...pty.args], {
      stdio: [stdin, 'pipe', 'pipe'],
      env: {
        ...config.env,
        BROWSER: `"${process.execPath}" -e ""`,
      },
      cwd: config.cwd,
      throws: false,
    })
    flow.child = child.process
    let buffer = ''
    let pendingStderr = ''
    let pendingStdout = ''
    let opened = false
    const writeSafeLines = (text: string, destination: 'stderr' | 'stdout') => {
      const pending = `${destination === 'stderr' ? pendingStderr : pendingStdout}${text}`
      const newline = pending.lastIndexOf('\n')
      if (newline === -1) {
        if (destination === 'stderr') {
          pendingStderr = pending
        } else {
          pendingStdout = pending
        }
        return
      }
      const complete = redactNpmAuthOutput(pending.slice(0, newline + 1))
      if (destination === 'stderr') {
        pendingStderr = pending.slice(newline + 1)
        writeScriptStderr(Buffer.from(complete))
      } else {
        pendingStdout = pending.slice(newline + 1)
        const output = Buffer.from(complete)
        if (config.output) {
          config.output(output)
        } else {
          writeScriptStdout(output)
        }
      }
    }
    const flushSafeOutput = () => {
      if (pendingStdout) {
        const output = Buffer.from(redactNpmAuthOutput(pendingStdout))
        if (config.output) {
          config.output(output)
        } else {
          writeScriptStdout(output)
        }
        pendingStdout = ''
      }
      if (pendingStderr) {
        writeScriptStderr(Buffer.from(redactNpmAuthOutput(pendingStderr)))
        pendingStderr = ''
      }
    }
    const watch = (chunk: Buffer) => {
      writeSafeLines(chunk.toString('utf8'), 'stdout')
      if (opened) {
        return
      }
      buffer += chunk.toString('utf8')
      const url = extractNpmAuthUrl(buffer)
      if (url) {
        opened = true
        // Batch drivers (owner-sweep, trust-sweep) set NPM_WEB_AUTH_NO_OPEN
        // after their first call: inside npm's challenge-cooldown window the
        // write completes with no click, so a browser tab per call is pure
        // window spam — a 35-package sweep once opened 35 of them.
        if (!getEnvValue('NPM_WEB_AUTH_NO_OPEN')) {
          const browserWork = openNpmAuthBrowser({
            ...(config.argv[0] === 'login'
              ? { allowUnauthenticated: true }
              : {}),
            ...(config.browserId ? { browserId: config.browserId } : {}),
            ...(config.onBrowserTaskStarted
              ? { onBrowserTaskStarted: config.onBrowserTaskStarted }
              : {}),
            url,
            flow,
            taskName: config.publishContext?.taskName ?? 'npm-cli-grant',
            logger,
            formatError: error => redactNpmAuthOutput(errorMessage(error)),
          })
          flow.browserWork = browserWork
          void browserWork.then(() => {
            flow.browserWorkFinished = true
          })
        }
      }
    }
    child.process.stdout?.on('data', watch)
    child.process.stderr?.on('data', (chunk: Buffer) =>
      writeSafeLines(chunk.toString('utf8'), 'stderr'),
    )
    function finish(code: number): void {
      if (flow.finished) {
        return
      }
      flushSafeOutput()
      void finishNpmAuthBrowser(flow, code).finally(() => resolve(code))
    }
    child.process.on('error', () => finish(1))
    child.process.on('exit', code => finish(code ?? 1))
    void child.catch(() => undefined)
  })
}

/**
 * Run an npm auth operation, choosing the passthrough or PTY path. Pure w.r.t.
 * its `config` argument so a test can drive it with an injected platform / TTY
 * state / env. Resolves with the exit code to propagate.
 */
export async function runNpmWebAuth(config: RunConfig): Promise<number> {
  const plan = resolveAuthTool(config.argv, { pnpmAvailable: pnpmOnPath() })
  const cwd = resolveOpCwd(plan.args[0], config.cwd)
  if (plan.args[0] === 'login') {
    const identity = await resolveNpmLoginRequestIdentity({
      tool: plan.tool,
      args: plan.args,
      browserId: config.browserId,
      reauthenticate: config.reauthenticate ?? false,
      env: config.env,
      cwd,
    })
    return await withPendingNpmLoginExitCode(identity, async () => {
      const browserConfig = resolveNpmAuthBrowserConfig(
        config,
        identity.browserId,
      )
      const exitCode = await runNpmWebAuthWithPlan(browserConfig, plan)
      if (exitCode === 0) {
        await persistNpmLoginToken(plan.tool)
      }
      return exitCode
    })
  }
  return await runNpmWebAuthWithPlan(config, plan)
}

export function resolveNpmAuthBrowserConfig(
  config: RunConfig,
  resolvedBrowserId: string | undefined,
): RunConfig {
  const browserId = config.browserId ?? resolvedBrowserId
  if (browserId === config.browserId) {
    return config
  }
  return { ...config, browserId }
}

async function runNpmWebAuthWithPlan(
  config: RunConfig,
  plan: AuthToolPlan,
): Promise<number> {
  if (
    !config.reauthenticate &&
    plan.args.length === 1 &&
    plan.args[0] === 'login'
  ) {
    const identity = matchingNpmIdentity(config.env)
    if (identity !== undefined) {
      logger.log(`npm and pnpm are already authenticated as ${identity}.`)
      return 0
    }
  }
  const args = [...plan.args]
  const cwd = resolveOpCwd(args[0], config.cwd)
  const browserLifecycle = createStateMachine<'idle' | 'started' | 'finished'>(
    'idle',
    {
      idle: ['started'],
      started: ['finished'],
      finished: [],
    },
  )
  let browserObservedAccount: string | undefined
  const cfg = {
    __proto__: null,
    ...config,
    cwd,
    onBrowserTaskStarted: () => {
      browserLifecycle.transition('started')
      config.onBrowserTaskStarted?.()
    },
    onBrowserTaskFinished: (account: string | undefined) => {
      browserLifecycle.transition('finished')
      browserObservedAccount = account
      config.onBrowserTaskFinished?.(account)
    },
  } as RunConfig
  let code: number
  if (isPassthrough({ args })) {
    code = await runInherit(plan.tool, args, cfg.env, cfg.cwd)
  } else if (isPnpmWebLogin(plan)) {
    // No `script` wrapper. stdin 'ignore' is what keeps pnpm headless; stdout
    // stays piped so the URL watcher still opens the tab for the operator.
    code = await runUnderPty({ command: plan.tool, args }, cfg, 'ignore')
  } else {
    const pty = buildPtyInvocation(cfg.platform, args, plan.tool)
    code = pty
      ? await runUnderPty(pty, cfg)
      : await runUnderPty({ command: plan.tool, args }, cfg)
  }
  // SPLIT-TOKEN GUARD. A pnpm-routed login keeps its token in pnpm's own
  // config while bare npm keeps reading ~/.npmrc — a "successful" login can
  // leave every npm op (whoami, trust, publish) 401ing minutes later, which
  // burned three trust-sweep rounds on 2026-07-31. One `login` must mean
  // BOTH tools hold a live token. The tokens are interchangeable bearer
  // tokens, so the fix is a BRIDGE, not a second login: copy pnpm's token
  // into the user npmrc and re-probe. npm's own web login stays the last
  // resort — its /login/cli handshake was observed rejecting fresh sessions
  // outright ("Invalid or Expired Token" seconds after mint, 2026-07-31)
  // while pnpm's flow completed fine in the same browser.
  // The guard fires when bare npm is DEAD, and equally when the two tools
  // answer whoami as DIFFERENT accounts — an account SWITCH leaves the old
  // npm token alive, so a liveness-only probe waves through a login that
  // changed nothing (observed 2026-08-07: pnpm flipped to the bot account
  // while bare npm kept the prior user for three login rounds).
  const bridgedCode = await bridgePnpmLoginIdentity(code, plan, cfg)
  if (bridgedCode !== undefined) {
    if (bridgedCode.remember) {
      await rememberNpmLoginBrowser({
        config: cfg,
        browserTaskStarted: browserLifecycle.current() !== 'idle',
        browserTaskFinished: browserLifecycle.current() === 'finished',
        browserObservedAccount,
        account: whoamiOf('npm', cfg.env),
      })
    }
    return bridgedCode.code
  }
  const verifiedCode = verifyNpmLoginIdentity(code, plan, cfg.env)
  await rememberVerifiedNpmLoginBrowser({
    verifiedCode,
    plan,
    config: cfg,
    browserTaskStarted: browserLifecycle.current() !== 'idle',
    browserTaskFinished: browserLifecycle.current() === 'finished',
    browserObservedAccount,
  })
  return verifiedCode
}

async function bridgePnpmLoginIdentity(
  code: number,
  plan: AuthToolPlan,
  config: RunConfig,
): Promise<{ code: number; remember: boolean } | undefined> {
  if (
    code !== 0 ||
    plan.tool !== 'pnpm' ||
    plan.args[0] !== 'login' ||
    whoamiOf('npm', config.env) === whoamiOf('pnpm', config.env)
  ) {
    return undefined
  }
  if (
    bridgePnpmTokenToNpm(config.env) &&
    whoamiOf('npm', config.env) === whoamiOf('pnpm', config.env)
  ) {
    logger.log(
      "bridged pnpm's registry token into the user npmrc — bare npm now answers as the same account without a second login.",
    )
    return { code: 0, remember: true }
  }
  logger.log(
    "pnpm login is live, but bare npm still 401s (split tokens) and the token bridge did not take — running npm's own web login.",
  )
  return {
    code: await runNpmWebAuthWithPlan(
      { ...config, argv: ['login', '--npm'] },
      { tool: 'npm', args: ['login'] },
    ),
    remember: false,
  }
}

async function rememberNpmLoginBrowser(config: {
  config: RunConfig
  account: string | undefined
  browserObservedAccount: string | undefined
  browserTaskFinished: boolean
  browserTaskStarted: boolean
}): Promise<void> {
  await saveExplicitNpmBrowserSelection({
    browserId: config.config.browserId,
    account: config.account,
    verified: true,
    browserTaskStarted: config.browserTaskStarted,
    browserTaskFinished: config.browserTaskFinished,
    browserAccount: config.browserObservedAccount,
  })
}

async function rememberVerifiedNpmLoginBrowser(config: {
  verifiedCode: number
  plan: AuthToolPlan
  config: RunConfig
  browserTaskStarted: boolean
  browserTaskFinished: boolean
  browserObservedAccount: string | undefined
}): Promise<void> {
  if (
    config.verifiedCode !== 0 ||
    config.plan.args[0] !== 'login' ||
    !config.browserTaskStarted ||
    !config.browserTaskFinished
  ) {
    return
  }
  await rememberNpmLoginBrowser({
    config: config.config,
    account:
      whoamiOf('npm', config.config.env) ?? whoamiOf('pnpm', config.config.env),
    browserObservedAccount: config.browserObservedAccount,
    browserTaskFinished: config.browserTaskFinished,
    browserTaskStarted: config.browserTaskStarted,
  })
}

function verifyNpmLoginIdentity(
  code: number,
  plan: AuthToolPlan,
  env: NodeJS.ProcessEnv,
): number {
  if (plan.args[0] !== 'login') {
    return code
  }
  if (code !== 0) {
    reportLoginFailure(env)
    return code
  }
  const identity = whoamiOf(plan.tool, env)
  if (identity !== undefined) {
    return 0
  }
  reportLoginFailure(env)
  return 1
}

/**
 * Say what a failed login left behind, instead of returning a bare exit code.
 *
 * A login that never completes writes nothing, so the operator learns about it
 * later as a 401 from an unrelated command. Reading both tools here turns that
 * into one message at the moment it happened.
 */
function reportLoginFailure(env: NodeJS.ProcessEnv): void {
  const npmUser = whoamiOf('npm', env)
  const pnpmUser = whoamiOf('pnpm', env)
  const live = pnpmUser ?? npmUser
  // stderr, so this lands in the same stream as the tool's own failure
  // output rather than in a stdout block the operator reads separately.
  logger.error('The login did not complete, so no token was written.')
  logger.group()
  logger.error(
    'Where: the user npmrc — pnpm reads and writes registry auth there.',
  )
  logger.error(
    live
      ? `Saw: a credential answering as ${live}; wanted the approval to finish and replace it.`
      : 'Saw: no live credential for any package manager; wanted the browser approval to mint one.',
  )
  logger.warn(
    'Fix: run `pnpm run npm:auth login` and complete only the displayed Chrome AI Navigator challenge.',
  )
  logger.groupEnd()
}

export function syncNpmAuthCredentials(env: NodeJS.ProcessEnv): number {
  const pnpmUser = whoamiOf('pnpm', env)
  if (!pnpmUser) {
    logger.error(
      'Credential sync failed: pnpm has no authenticated account. Run `pnpm run npm:auth login`.',
    )
    return 1
  }
  if (
    whoamiOf('npm', env) === pnpmUser ||
    (bridgePnpmTokenToNpm(env) && whoamiOf('npm', env) === pnpmUser)
  ) {
    logger.log(`npm and pnpm are authenticated as ${pnpmUser}.`)
    return 0
  }
  logger.error(
    'Credential sync failed: npm does not match the authenticated pnpm account. Run `pnpm run npm:auth login`.',
  )
  return 1
}

// Copy pnpm's registry bearer token into npm's user config. The token value
// flows process-to-process as an argument and is never logged. Sync by
// design: one cheap hop on the login path.
function bridgePnpmTokenToNpm(env: NodeJS.ProcessEnv | undefined): boolean {
  try {
    // One-shot sync config read on the login path.
    // oxlint-disable-next-line vowen/prefer-async-spawn -- one-shot sync
    const read = spawnSync(
      'pnpm',
      ['config', 'get', '//registry.npmjs.org/:_authToken'],
      { cwd: npmScratchCwd(), env, timeout: 30_000 },
    )
    const token = readPnpmRegistryToken() ?? String(read.stdout ?? '').trim()
    if (!token || token === 'undefined') {
      return false
    }
    // One-shot sync config write on the login path.
    // oxlint-disable-next-line vowen/prefer-async-spawn -- one-shot sync
    const write = spawnSync(
      'npm',
      [
        'config',
        'set',
        `//registry.npmjs.org/:_authToken=${token}`,
        '--location=user',
      ],
      { cwd: npmScratchCwd(), env, stdio: 'ignore', timeout: 30_000 },
    )
    return write.status === 0
  } catch {
    return false
  }
}

// The account a tool answers `whoami` as, or undefined when it cannot —
// the post-login identity probe for the split-token guard. Comparing
// IDENTITIES (not liveness) is what catches an account switch where the
// old npm token is still alive. Sync by design: one cheap gate on the
// login path.
function whoamiOf(
  tool: 'npm' | 'pnpm',
  env: NodeJS.ProcessEnv | undefined,
): string | undefined {
  try {
    // One-shot sync identity probe on the login path.
    // oxlint-disable-next-line vowen/prefer-async-spawn -- one-shot sync
    const result = spawnSync(tool, ['whoami'], {
      cwd: npmScratchCwd(),
      env,
      stdio: 'pipe',
      stdioString: true,
      timeout: 30_000,
    })
    if (result.status !== 0) {
      return undefined
    }
    const name = String(result.stdout ?? '')
      .trim()
      .split(/\r?\n/)
      .at(-1)
      ?.trim()
    return name || undefined
  } catch {
    return undefined
  }
}

function matchingNpmIdentity(
  env: NodeJS.ProcessEnv | undefined,
): string | undefined {
  const npmIdentity = whoamiOf('npm', env)
  if (npmIdentity === undefined) {
    return undefined
  }
  return whoamiOf('pnpm', env) === npmIdentity ? npmIdentity : undefined
}

// True when pnpm resolves on PATH — the impure availability probe behind
// resolveAuthTool's pure planning. A miss quietly keeps the npm path.
function pnpmOnPath(): boolean {
  try {
    // One-shot sync availability probe before the exec path is chosen.
    // oxlint-disable-next-line vowen/prefer-async-spawn -- one-shot sync
    const result = spawnSync('pnpm', ['--version'], {
      shell: isWin32(),
      stdio: 'ignore',
    })
    return result.status === 0
  } catch {
    return false
  }
}

// ── Unified auth resolver ────────────────────────────────────────────────
// The ONE `npm:auth` entry. Fallback order, first live credential wins:
//   1. The ambient npm/pnpm config (CI injects these; a prior login counts).
//   2. The Vowen credential in the OS keychain.
//   3. 1Password, when VOWEN_NPM_1PASSWORD_REF names a credential.
//   4. The AI-driven browser sign-in (Chrome AI Navigator).
//   5. The PTY web-auth wrapper for non-interactive shells.
// A minted or recovered token lands BACK in the keychain slot, so the next
// run resolves without a browser round trip. The token value never prints.

async function npmAuthStatus(): Promise<number> {
  const resolved = await resolveNpmAuth(
    process.env,
    whoamiOf,
    npmWhoamiWithToken,
  )
  if (resolved.keychainReadError) {
    logger.warn(
      `npm keychain lookup failed with native exit status ${resolved.keychainReadError.status ?? 'unknown'}; continuing with alternate authentication.`,
    )
  }
  if (resolved.account) {
    logger.log(
      `npm is authenticated as ${resolved.account} (${resolved.source}).`,
    )
    return 0
  }
  logger.log('npm is not authenticated. Run `pnpm run npm:auth login`.')
  return 1
}

export interface EnsureNpmAuthOptions {
  readonly browserId?: string | undefined
}

export async function ensureNpmAuth(
  options: EnsureNpmAuthOptions = {},
): Promise<number> {
  const { browserId } = options
  const plan = resolveAuthTool(['login'], { pnpmAvailable: pnpmOnPath() })
  const config: RunConfig = {
    ...(browserId ? { browserId } : {}),
    reauthenticate: true,
    argv: ['login'],
    platform: process.platform,
    env: process.env,
  }
  const identity = await resolveNpmLoginRequestIdentity({
    intent: 'ensure',
    tool: plan.tool,
    args: plan.args,
    browserId,
    reauthenticate: true,
    env: config.env,
    cwd: resolveOpCwd('login', config.cwd),
  })
  const resolvedConfig = resolveNpmAuthBrowserConfig(config, identity.browserId)
  return await withPendingNpmLoginExitCode(identity, async () => {
    return await ensureNpmAuthWithPlan(
      resolvedConfig.browserId,
      resolvedConfig,
      plan,
    )
  })
}

async function ensureNpmAuthWithPlan(
  browserId: string | undefined,
  config: RunConfig,
  plan: AuthToolPlan,
): Promise<number> {
  const reaped = await reapAbandonedAuthFlows()
  if (reaped.reaped > 0) {
    logger.warn(
      `npm:auth: reaped ${reaped.reaped} abandoned auth flow process(es).`,
    )
  }
  const resolved = await resolveNpmAuth(
    process.env,
    whoamiOf,
    npmWhoamiWithToken,
  )
  if (resolved.keychainReadError) {
    logger.warn(
      `npm keychain lookup failed with native exit status ${resolved.keychainReadError.status ?? 'unknown'}; continuing with browser authentication.`,
    )
  }
  if (resolved.account) {
    if (browserId) {
      await verifyExplicitNpmBrowserSelection(browserId, resolved.account)
    }
    logger.log(
      `npm is authenticated as ${resolved.account} (${resolved.source}).`,
    )
    if (resolved.token) {
      // Recovered credentials land back in the keychain slot and the two
      // package-manager configs, so this browser-free path persists.
      installNpmToken(resolved.token, process.env)
      if (resolved.source !== 'keychain') {
        await storeKeychainNpmToken(resolved.token)
      }
    }
    return 0
  }
  logger.log('No live npm credential found; trying CLI web auth…')
  const cliCode = await runNpmWebAuthWithPlan(config, plan)
  if (cliCode === 0) {
    await persistNpmLoginToken(plan.tool)
    return 0
  }
  logger.log('npm CLI web auth did not complete.')
  return cliCode
}

async function main(): Promise<number> {
  const { browserId, argv } = parseNpmAuthArgs(getScriptArgs())
  const sub = argv[0]
  if (sub === 'status') {
    return npmAuthStatus()
  }
  if (argv.length === 0) {
    logger.log(npmAuthUsage())
    return 2
  }
  if (sub === 'login') {
    return await ensureNpmAuth(browserId ? { browserId } : {})
  }
  if (sub === 'stage' && (argv[1] === 'approve' || argv[1] === 'reject')) {
    throw new Error(
      'Stage writes require the release policy. Use npm:approve, or npm:release-record --abandon before rejecting stages.',
    )
  }
  return runNpmWebAuth({
    ...(browserId ? { browserId } : {}),
    argv,
    platform: process.platform,
    env: process.env,
  })
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'the ONE npm auth entry: resolves a credential from config, keychain, or 1Password before falling back to the browser and PTY flows',
  help: npmAuthUsage(),
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}

export { main, SCRIPT_META }
