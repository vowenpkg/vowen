#!/usr/bin/env node
import { getScriptArgs, scriptStdio } from '../../../process/script-output.mts'
import { spawn } from '../../../process/child-process.mts'
import { getScriptLogger } from '../../../process/script-output.mts'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'

import {
  managedModelValues,
  tiersFor,
} from '../../../../../packages/ai/catalog/hooks/vowen/model-fallback/index.mts'
import { REPO_ROOT } from '../../../paths.mts'
import {
  sharedClaudeSettingsJsonPath,
  sharedClaudeSettingsLocalJsonPath,
  sharedOpencodeConfigJsonPath,
} from '../../../paths/util.mts'
import { resolveManagedAiClient } from '../../../setup/ai-clients/tools.mts'
import { isMainModule } from '../../../process/is-main-module.mts'
import { runMain } from '../../../process/main/run.mts'
import { probeHealth, spawnProxyDetached } from '../probe.mts'
import { reviveViaService } from '../service/index.mts'
import { probeOpenCodeMajorVersion } from '../opencode/version.mts'
import { openCodeLaunch, prepareOpenCodeV1LaunchCatalog } from './opencode.mts'
import { codexLaunch } from './codex.mts'
import {
  cleanClaudeRouting,
  ownedOpenCodeProviders,
  parseLaunchJson,
  readLaunchSettings,
  repairLaunchSettings,
  settingsObject,
  writeLaunchSettings,
} from './settings.mts'
import type { BalancerSettings } from './settings.mts'
import type { RoutingRolloutMode } from '../routing/types.mts'
import type { ScriptMeta } from '../../../process/main/run.mts'

const logger = getScriptLogger()

export const BALANCER_LAUNCH_MODE = 'AI_BALANCER_LAUNCH_MODE'
export const JEV_ROUTING_ENV = 'AI_BALANCER_JEV_ROUTING'
export type BalancerLaunchMode = 'direct' | 'balanced'
export type BalancerClient = 'claude' | 'codex' | 'opencode'

export interface BalancerLaunchContext {
  repoRoot: string
  home: string
  env: NodeJS.ProcessEnv
}

export function launchSettingsFiles(
  context: BalancerLaunchContext,
): Array<{ path: string; kind: 'claude' | 'opencode' }> {
  const claudeHome =
    context.env['CLAUDE_CONFIG_DIR'] || path.join(context.home, '.claude')
  const configHome =
    context.env['XDG_CONFIG_HOME'] || path.join(context.home, '.config')
  const files: Array<{ path: string; kind: 'claude' | 'opencode' }> = [
    { path: path.join(claudeHome, 'settings.json'), kind: 'claude' },
    {
      path: sharedClaudeSettingsJsonPath(context.repoRoot),
      kind: 'claude',
    },
    {
      path: sharedClaudeSettingsLocalJsonPath(context.repoRoot),
      kind: 'claude',
    },
    {
      path: path.join(configHome, 'opencode', 'opencode.json'),
      kind: 'opencode',
    },
    { path: path.join(context.repoRoot, 'opencode.json'), kind: 'opencode' },
    {
      path: path.join(configHome, 'opencode', 'opencode.jsonc'),
      kind: 'opencode',
    },
    { path: path.join(context.repoRoot, 'opencode.jsonc'), kind: 'opencode' },
    {
      path: sharedOpencodeConfigJsonPath(context.repoRoot),
      kind: 'opencode',
    },
    {
      path: path.join(context.repoRoot, '.opencode', 'opencode.jsonc'),
      kind: 'opencode',
    },
  ]
  if (context.env['OPENCODE_CONFIG']) {
    files.push({
      path: path.resolve(context.repoRoot, context.env['OPENCODE_CONFIG']),
      kind: 'opencode',
    })
  }
  if (context.env['OPENCODE_CONFIG_DIR']) {
    for (const name of ['opencode.json', 'opencode.jsonc']) {
      files.push({
        path: path.join(context.env['OPENCODE_CONFIG_DIR'], name),
        kind: 'opencode',
      })
    }
  }
  return files.filter(
    (file, index) =>
      files.findIndex(other => other.path === file.path) === index,
  )
}

export function selectedLaunchMode(
  context: BalancerLaunchContext,
): BalancerLaunchMode {
  let enabled: unknown = context.env['AI_BALANCER_ENABLED']
  const files = launchSettingsFiles(context).filter(
    entry => entry.kind === 'claude',
  )
  for (let index = 0, { length } = files; index < length; index += 1) {
    const file = files[index]!
    const value = settingsObject(readLaunchSettings(file.path)['env'])[
      'AI_BALANCER_ENABLED'
    ]
    if (value !== undefined) {
      enabled = value
    }
  }
  return enabled === '1' || enabled === 'true' ? 'balanced' : 'direct'
}

export function setLaunchMode(
  context: BalancerLaunchContext,
  mode: BalancerLaunchMode,
): void {
  repairLaunchSettings(
    launchSettingsFiles(context),
    managedModelValues(tiersFor()),
  )
  const file = sharedClaudeSettingsLocalJsonPath(context.repoRoot)
  const settings = readLaunchSettings(file)
  settings['env'] = {
    ...settingsObject(settings['env']),
    AI_BALANCER_ENABLED: mode === 'balanced' ? '1' : '0',
  }
  writeLaunchSettings(file, settings)
}

export function selectedJevRoutingMode(
  context: BalancerLaunchContext,
): RoutingRolloutMode {
  let value: unknown = context.env[JEV_ROUTING_ENV]
  const files = launchSettingsFiles(context).filter(
    entry => entry.kind === 'claude',
  )
  for (let index = 0, { length } = files; index < length; index += 1) {
    const file = files[index]!
    const stored = settingsObject(readLaunchSettings(file.path)['env'])[
      JEV_ROUTING_ENV
    ]
    if (stored !== undefined) {
      value = stored
    }
  }
  return value === 'on' || value === 'shadow' ? value : 'off'
}

export function setJevRoutingMode(
  context: BalancerLaunchContext,
  mode: RoutingRolloutMode,
): void {
  const file = sharedClaudeSettingsLocalJsonPath(context.repoRoot)
  const settings = readLaunchSettings(file)
  settings['env'] = {
    ...settingsObject(settings['env']),
    [JEV_ROUTING_ENV]: mode,
  }
  writeLaunchSettings(file, settings)
}

export { openCodeLaunchOverlay } from './opencode.mts'

function launchOpenCodeMajor(major: 1 | 2 | undefined): 1 | 2 {
  return major ?? 1
}

export function buildBalancerLaunch(
  context: BalancerLaunchContext,
  client: BalancerClient,
  mode: BalancerLaunchMode,
  args: readonly string[],
  options?:
    | { apiKey?: string | undefined; openCodeMajor?: 1 | 2 | undefined }
    | undefined,
): { command: string; args: string[]; env: NodeJS.ProcessEnv } {
  const { apiKey = 'ai-balancer', openCodeMajor } = {
    __proto__: null,
    ...options,
  } as NonNullable<typeof options>
  const cleaned = cleanClaudeRouting(
    { env: context.env },
    { managedModels: managedModelValues(tiersFor()) },
  )
  const env: NodeJS.ProcessEnv = {
    ...settingsObject(cleaned['env']),
  } as NodeJS.ProcessEnv
  env[BALANCER_LAUNCH_MODE] = mode
  env['AI_BALANCER_ENABLED'] = mode === 'balanced' ? '1' : '0'
  if (context.env['ANTHROPIC_API_KEY'] === 'ai-balancer') {
    delete env['ANTHROPIC_API_KEY']
  }
  if (client === 'codex') {
    return codexLaunch(env, mode, args)
  }
  if (client !== 'claude') {
    const settings = [
      ...launchSettingsFiles(context)
        .filter(file => file.kind === 'opencode')
        .map(file => readLaunchSettings(file.path, { comments: true })),
      parseLaunchJson(env['OPENCODE_CONFIG_CONTENT'] || '{}', {
        comments: true,
      }),
    ]
    return openCodeLaunch(env, launchOpenCodeMajor(openCodeMajor), mode, args, {
      apiKey,
      removedProviders: ownedOpenCodeProviders(settings),
      settings,
    })
  }

  const reserved = [
    '--settings',
    '--setting-sources',
    '--dangerously-skip-permissions',
    '--allow-dangerously-skip-permissions',
  ]
  if (
    args.some(arg =>
      reserved.some(flag => arg === flag || arg.startsWith(`${flag}=`)),
    )
  ) {
    throw new Error(
      'Claude route or permission overrides conflict with this launcher. Remove the override and retry.',
    )
  }
  const overlay: BalancerSettings = {
    env: {
      AI_BALANCER_ENABLED: env['AI_BALANCER_ENABLED'],
      [BALANCER_LAUNCH_MODE]: mode,
    },
  }
  if (mode === 'balanced') {
    env['ANTHROPIC_BASE_URL'] = 'http://localhost:7778'
    env['ANTHROPIC_API_KEY'] = 'ai-balancer'
    env['ANTHROPIC_AUTH_TOKEN'] = ''
    env['CLAUDE_CODE_OAUTH_TOKEN'] = ''
    overlay['env'] = {
      ...settingsObject(overlay['env']),
      ANTHROPIC_BASE_URL: env['ANTHROPIC_BASE_URL'],
      ANTHROPIC_API_KEY: 'ai-balancer',
      ANTHROPIC_AUTH_TOKEN: '',
      CLAUDE_CODE_OAUTH_TOKEN: '',
    }
  }
  if (args.includes('-p') || args.includes('--print')) {
    for (const flag of [
      '--tools',
      '--allowedTools',
      '--disallowedTools',
      '--permission-mode',
    ]) {
      if (!args.includes(flag)) {
        throw new Error(
          `Headless Claude requires ${flag}. Supply an explicit tool and permission policy.`,
        )
      }
    }
    const permission = args[args.indexOf('--permission-mode') + 1]
    if (!['dontAsk', 'plan', 'acceptEdits'].includes(permission ?? '')) {
      throw new Error(
        'Headless Claude requires dontAsk, plan, or acceptEdits permission mode.',
      )
    }
  }
  return {
    command: 'claude',
    args: [...args, '--settings', JSON.stringify(overlay)],
    env,
  }
}

export async function ensureLaunchProxy(): Promise<void> {
  if (await probeHealth()) {
    return
  }
  if (!reviveViaService()) {
    spawnProxyDetached()
  }
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await delay(250)
    if (await probeHealth()) {
      return
    }
  }
  throw new Error(
    'AI balancer did not start on localhost:7778. Run pnpm run ai-balancer:service install, then retry.',
  )
}

export async function runBalancerClient(
  context: BalancerLaunchContext,
  client: BalancerClient,
  mode: BalancerLaunchMode,
  args: readonly string[],
  dependencies: {
    ensureProxy?: (() => Promise<void>) | undefined
    apiKey?: (() => Promise<string | undefined>) | undefined
    command?: string | undefined
    openCodeMajor?: 1 | 2 | undefined
  } = {},
): Promise<number> {
  const apiKey = mode === 'balanced' ? await dependencies.apiKey?.() : undefined
  const command =
    dependencies.command ?? resolveManagedAiClient(client) ?? client
  const openCodeMajor =
    client === 'opencode'
      ? (dependencies.openCodeMajor ??
        (await probeOpenCodeMajorVersion(command, context.env, {
          cwd: context.repoRoot,
        })))
      : undefined
  const launch = buildBalancerLaunch(context, client, mode, args, {
    apiKey,
    openCodeMajor,
  })
  const disposeCatalog =
    client === 'opencode' && openCodeMajor === 1
      ? await prepareOpenCodeV1LaunchCatalog(launch.env, context)
      : undefined
  try {
    repairLaunchSettings(
      launchSettingsFiles(context),
      managedModelValues(tiersFor()),
    )
    if (mode === 'balanced') {
      await (dependencies.ensureProxy ?? ensureLaunchProxy)()
    }
    const running = spawn(command, launch.args, {
      cwd: context.repoRoot,
      env: {
        ...Object.fromEntries(
          Object.keys(process.env).map(key => [key, undefined]),
        ),
        ...launch.env,
      },
      stdio: scriptStdio('inherit'),
      throws: false,
    })
    const forward = (signal: NodeJS.Signals) => {
      running.process.kill(signal)
    }
    const interrupt = () => forward('SIGINT')
    const terminate = () => forward('SIGTERM')
    const cleanup = () => {
      process.off('SIGINT', interrupt)
      process.off('SIGTERM', terminate)
    }
    process.on('SIGINT', interrupt)
    process.on('SIGTERM', terminate)
    try {
      const { code, signal } = await running
      return code ?? (signal === 'SIGINT' ? 130 : 143)
    } finally {
      cleanup()
    }
  } finally {
    await disposeCatalog?.()
  }
}

async function runRoutingControl(
  action: string,
  client: string | undefined,
  rest: readonly string[],
  context: BalancerLaunchContext,
): Promise<number | undefined> {
  if (action === 'routing') {
    if (client === 'status') {
      logger.write(`Jev routing mode: ${selectedJevRoutingMode(context)}\n`)
      return 0
    }
    if (client !== 'off' && client !== 'on' && client !== 'shadow') {
      throw new Error(
        'Unknown routing mode. Use ai-balancer routing on, off, shadow, or status.',
      )
    }
    setJevRoutingMode(context, client)
    logger.write(`Jev routing ${client}; advice never launches a harness.\n`)
    return 0
  }
  if (action !== 'models' && action !== 'route') {
    return undefined
  }
  const { runRoutingCommand } = await import('../routing/cli.mts')
  const args = client === undefined ? rest : [client, ...rest]
  const result = await runRoutingCommand(action, args, {
    repoRoot: context.repoRoot,
    mode: selectedJevRoutingMode(context),
  })
  logger.write(`${JSON.stringify(result, undefined, 2)}\n`)
  return 0
}

function runLaunchControl(
  action: string,
  context: BalancerLaunchContext,
): number | undefined {
  if (action === 'off' || action === 'on') {
    setLaunchMode(context, action === 'on' ? 'balanced' : 'direct')
    logger.write(
      `AI balancer ${action}; applies to the next launch in this repository.\n`,
    )
    return 0
  }
  if (action === 'status') {
    logger.write(`AI balancer mode: ${selectedLaunchMode(context)}\n`)
    return 0
  }
  return undefined
}

export async function main(): Promise<number> {
  const context = { repoRoot: REPO_ROOT, home: os.homedir(), env: process.env }
  const [action = 'status', client, ...rest] = getScriptArgs()
  const controlExit = runLaunchControl(action, context)
  if (controlExit !== undefined) {
    return controlExit
  }
  const routingExit = await runRoutingControl(action, client, rest, context)
  if (routingExit !== undefined) {
    return routingExit
  }
  if (
    action !== 'run' ||
    (client !== 'claude' && client !== 'codex' && client !== 'opencode')
  ) {
    throw new Error(
      'Unknown ai-balancer command. Use on, off, status, routing <on|off|shadow|status>, models, route <file>, or run <claude|codex|opencode> [client arguments].',
    )
  }
  if (rest[0] === '--balanced' || rest[0] === '--direct') {
    throw new Error(
      'Per-launch routing is unsupported. Use ai-balancer on or off before launching the client.',
    )
  }
  return runBalancerClient(context, client, selectedLaunchMode(context), rest)
}

const SCRIPT_META: ScriptMeta = {
  describe: 'selects direct or balanced routing before launching an AI harness',
  help: 'Usage: pnpm run ai-balancer <on|off|status>\n       pnpm run ai-balancer routing <on|off|shadow|status>\n       pnpm run ai-balancer models\n       pnpm run ai-balancer route <task-descriptor-file>\n       pnpm run ai-balancer run <claude|codex|opencode> [client arguments]\nRouting advice never launches a harness. Existing settings retain unrelated configuration. Headless Claude calls require explicit tool and permission flags.',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
