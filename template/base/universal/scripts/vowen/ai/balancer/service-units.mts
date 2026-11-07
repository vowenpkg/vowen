/*
 * @file Service-unit renderers for the AI balancer supervisor, one per host
 *   init system. Pure functions, no filesystem and no spawn, so every platform
 *   is testable from any platform — the alternative is three renderers of which
 *   CI can only ever exercise one.
 *   Each unit must express the same three guarantees, because the reason the
 *   supervisor exists is identical everywhere: the balancer serves the harness,
 *   so a harness-side watchdog cannot restart it.
 *
 *   1. Restart on ANY exit, not just a failing one. A proxy that exits 0 stopped
 *      serving, and the harness cannot tell that from a crash.
 *   2. Start at login, before any agent session opens.
 *   3. Capture stdout and stderr, so a death is diagnosable rather than silent the
 *      way the detached spawn's was.
 */

import path from 'node:path'

/**
 * Service identity, shared by all three hosts so logs, labels, and unit
 * filenames stay greppable across machines.
 */
export const SERVICE_LABEL = 'dev.vowen.ai-balancer'

/**
 * Systemd and Task Scheduler reject a dotted name in the places launchd wants
 * one, so the same service carries a hyphenated alias off-macOS.
 */
export const SERVICE_NAME = 'socket-ai-balancer'

/**
 * Seconds between respawns.
 *
 * Launchd's own floor is 10s; matching it on every host keeps the respawn
 * budget identical. A proxy that cannot bind its port fails fast and forever,
 * and without a throttle that becomes a spin.
 */
export const RESTART_THROTTLE_SECONDS = 10

export interface ServiceUnitConfig {
  readonly restartOnFailure?: boolean | undefined
  readonly logDir: string
  readonly nodePath: string
  readonly port: number
  readonly script: string
  readonly workingDirectory: string
  /**
   * Non-secret configuration to place in the unit's own environment.
   *
   * Deliberately narrow. See `assertNoSecretEnv`.
   */
  readonly env?: Readonly<Record<string, string>> | undefined
  /**
   * The operator's login shell. Defaults to `/bin/sh` when absent or relative.
   */
  readonly shell?: string | undefined
  /**
   * The arguments after the script path. Defaults to the proxy's
   * `['--port', <port>]`; the watchdog passes its own, so one shell-command
   * builder serves both units.
   */
  readonly args?: readonly string[] | undefined
  /**
   * The launchd Label. Defaults to `SERVICE_LABEL`; the watchdog overrides it
   * so the two units never collide.
   */
  readonly label?: string | undefined
  /**
   * The Task Scheduler task name and the launchd/systemd unit identity.
   * Defaults to `SERVICE_NAME`.
   */
  readonly name?: string | undefined
  /**
   * The systemd unit Description. Defaults to the proxy's; cosmetic, but the
   * watchdog reads clearly in `systemctl status`.
   */
  readonly description?: string | undefined
}

function normalizeConfig(config: ServiceUnitConfig): ServiceUnitConfig {
  return { __proto__: null, ...config } as unknown as ServiceUnitConfig
}

/**
 * Environment names that may never be written into a service unit.
 *
 * A unit file is plain text on disk that survives reboots and lands in
 * backups. The keel's rule is that a credential lives in an env var or the OS
 * keychain and never in a file, so baking one here to "fix" a missing key would
 * trade an outage for a durable secret leak.
 *
 * This costs nothing, because the balancer does not want secrets in its
 * environment: the working proxy's env carries no provider key at all, and
 * provider credentials resolve from the keychain per request.
 */
const SECRET_NAME_PATTERN = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CRED/i

/**
 * Refuse to render a unit carrying anything credential-shaped.
 *
 * Throws rather than filtering: silently dropping a variable the caller asked
 * for would produce a service that starts and then misbehaves for a reason
 * nothing reports.
 */
export function assertNoSecretEnv(
  env: Readonly<Record<string, string>> | undefined,
): void {
  if (!env) {
    return
  }
  const names = Object.keys(env)
  for (let i = 0, { length } = names; i < length; i += 1) {
    const name = names[i]!
    if (SECRET_NAME_PATTERN.test(name)) {
      throw new Error(
        `Refusing to write ${name} into a service unit. What: a credential-shaped variable. Where: the AI balancer unit. Saw: ${name}; wanted: non-secret configuration only. Fix: leave it in the keychain or the login environment, which the unit already inherits.`,
      )
    }
  }
}

/**
 * Quote a value for a POSIX shell single-quoted context.
 */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/**
 * The command the unit runs, as a login-shell invocation.
 *
 * WHY A LOGIN SHELL. Measured, and it caused a live outage: the hook spawned
 * the proxy with `{...process.env}`, inheriting PATH, HOME, fnm/pnpm resolution
 * and the user's security session. A bare launchd job gets almost none of that,
 * so the proxy came up, answered /health, and could not do its job. `-lc` reads
 * the same profile the terminal-spawned proxy had, which restores parity
 * WITHOUT copying any of it into the unit.
 *
 * `exec` so the shell replaces itself: the supervisor must watch the proxy, not
 * a shell that happens to have spawned it, or a crash looks like a clean exit.
 */
export function loginShellCommand(config: ServiceUnitConfig): string {
  const { args, nodePath, port, script } = normalizeConfig(config)
  const tail = (args ?? ['--port', String(port)])
    .map(arg => shellQuote(arg))
    .join(' ')
  return `exec ${shellQuote(nodePath)} ${shellQuote(script)} ${tail}`
}

/**
 * The operator's own login shell, so the unit sources the profile the
 * hook-spawned proxy had. `/bin/sh` reads `/etc/profile` and `~/.profile`,
 * which is NOT where a zsh or fish user's environment lives.
 */
export function loginShell(shell: string | undefined): string {
  return shell?.startsWith('/') ? shell : '/bin/sh'
}

export function outLogPath(logDir: string): string {
  return path.join(logDir, 'proxy.out.log')
}

export function errLogPath(logDir: string): string {
  return path.join(logDir, 'proxy.err.log')
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * MacOS launchd job.
 *
 * `ProcessType: Interactive` because launchd CPU-throttles `Background` jobs,
 * and this one sits in the latency path of every model call.
 */
export function renderLaunchdPlist(config: ServiceUnitConfig): string {
  const { env, logDir, shell, workingDirectory } = normalizeConfig(config)
  assertNoSecretEnv(env)
  const args = [loginShell(shell), '-lc', loginShellCommand(config)]
  const argXml = args
    .map(value => `        <string>${xmlEscape(value)}</string>`)
    .join('\n')
  const envEntries = Object.entries(env ?? {})
  const envXml = envEntries.length
    ? `    <key>EnvironmentVariables</key>
    <dict>
${envEntries
  .map(
    ([name, value]) =>
      `        <key>${xmlEscape(name)}</key>\n        <string>${xmlEscape(value)}</string>`,
  )
  .join('\n')}
    </dict>
`
    : ''
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>${config.label ?? SERVICE_LABEL}</string>
    <key>ProgramArguments</key>
    <array>
${argXml}
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    ${config.restartOnFailure ? '<dict><key>SuccessfulExit</key><false/></dict>' : '<true/>'}
    <key>ThrottleInterval</key>
    <integer>${RESTART_THROTTLE_SECONDS}</integer>
${envXml}    <key>WorkingDirectory</key>
    <string>${xmlEscape(workingDirectory)}</string>
    <key>StandardOutPath</key>
    <string>${xmlEscape(outLogPath(logDir))}</string>
    <key>StandardErrorPath</key>
    <string>${xmlEscape(errLogPath(logDir))}</string>
    <key>ProcessType</key>
    <string>Interactive</string>
</dict>
</plist>
`
}

/**
 * Linux systemd user unit.
 *
 * `Restart=always` is the `KeepAlive` equivalent: `on-failure` would leave a
 * clean exit unsupervised, which is the case the harness cannot distinguish.
 * `WantedBy=default.target` is the user-session analogue of RunAtLoad.
 */
export function renderSystemdUnit(config: ServiceUnitConfig): string {
  const { env, logDir, shell, workingDirectory } = normalizeConfig(config)
  assertNoSecretEnv(env)
  const envLines = Object.entries(env ?? {})
    .map(([name, value]) => `Environment=${name}=${value}\n`)
    .join('')
  return `[Unit]
Description=${config.description ?? 'Keel AI balancer proxy'}
Documentation=https://github.com/example-org/wheelhouse
After=network-online.target

[Service]
Type=simple
ExecStart=${loginShell(shell)} -lc ${shellQuote(loginShellCommand(config))}
WorkingDirectory=${workingDirectory}
${envLines}Restart=${config.restartOnFailure ? 'on-failure' : 'always'}
RestartSec=${RESTART_THROTTLE_SECONDS}
StandardOutput=append:${outLogPath(logDir)}
StandardError=append:${errLogPath(logDir)}

[Install]
WantedBy=default.target
`
}

/**
 * Windows Task Scheduler definition.
 *
 * A real Windows Service needs administrator rights; a logon-triggered task is
 * the user-level equivalent and needs none. `RestartOnFailure` covers a crash,
 * and the repeating trigger covers a clean exit — Task Scheduler has no single
 * "restart whatever the exit code" switch the way launchd and systemd do, so
 * the guarantee is assembled from both halves.
 *
 * The command routes through `cmd /c` because Task Scheduler cannot redirect a
 * process's stdout, and a supervisor without logs was the gap this replaces.
 */
export function renderScheduledTaskXml(config: ServiceUnitConfig): string {
  const { args, env, logDir, nodePath, port, script, workingDirectory } =
    normalizeConfig(config)
  assertNoSecretEnv(env)
  // Windows has no login-shell equivalent to source, so non-secret config is
  // set inline. `cmd /c` still owns the redirect, because Task Scheduler
  // cannot capture a process's streams on its own.
  const envPrefix = Object.entries(env ?? {})
    .map(([name, value]) => `set "${name}=${value}" && `)
    .join('')
  const tail = (args ?? ['--port', String(port)]).join(' ')
  const command =
    `${envPrefix}"${nodePath}" "${script}" ${tail}` +
    ` >> "${outLogPath(logDir)}" 2>> "${errLogPath(logDir)}"`
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <URI>\\${config.name ?? SERVICE_NAME}</URI>
    <Description>${xmlEscape(config.description ?? 'Keel AI balancer proxy')}</Description>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
    </LogonTrigger>
  </Triggers>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <RestartOnFailure>
      <Interval>PT${RESTART_THROTTLE_SECONDS}S</Interval>
      <Count>999</Count>
    </RestartOnFailure>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>cmd.exe</Command>
      <Arguments>/c ${xmlEscape(command)}</Arguments>
      <WorkingDirectory>${xmlEscape(workingDirectory)}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
`
}

export type ServicePlatform = 'darwin' | 'linux' | 'win32'

/**
 * Whether this host has a supervisor implementation.
 */
export function isSupportedPlatform(
  platform: string,
): platform is ServicePlatform {
  return platform === 'darwin' || platform === 'linux' || platform === 'win32'
}

/**
 * The unit text for `platform`, so a caller never re-derives the mapping.
 */
export function renderServiceUnit(
  platform: ServicePlatform,
  config: ServiceUnitConfig,
): string {
  if (platform === 'darwin') {
    return renderLaunchdPlist(config)
  }
  if (platform === 'linux') {
    return renderSystemdUnit(config)
  }
  return renderScheduledTaskXml(config)
}

/**
 * The watchdog unit's identity, distinct from the proxy's so the two never
 * collide in launchd, systemd, or Task Scheduler.
 */
export const WATCHDOG_LABEL = 'dev.vowen.ai-balancer-watchdog'

export const WATCHDOG_NAME = 'socket-ai-balancer-watchdog'

export const WATCHDOG_DESCRIPTION = 'Keel AI balancer watchdog'

/**
 * The unit text for the watchdog on `platform`.
 *
 * The watchdog is supervised the same way the proxy is - restart on any exit,
 * start at login, capture logs - so it reuses the proxy renderers verbatim,
 * overriding only its identity and the command it runs. It takes no `--port`:
 * it does not bind a socket, it probes the one the proxy holds.
 * `watchdogScript` is the absolute path to `watchdog.mts`.
 */
export function renderWatchdogUnit(
  platform: ServicePlatform,
  config: ServiceUnitConfig,
  watchdogScript: string,
): string {
  return renderServiceUnit(platform, {
    ...config,
    args: [],
    description: WATCHDOG_DESCRIPTION,
    label: WATCHDOG_LABEL,
    name: WATCHDOG_NAME,
    script: watchdogScript,
  })
}
