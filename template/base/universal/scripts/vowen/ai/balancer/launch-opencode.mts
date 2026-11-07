import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { isErrnoException } from '@fleet/lib-stable/errors/predicates'
import { strictDelete } from '../../fs/strict.mts'
import { readOpenCodeV1Catalog } from './opencode/catalog/v1.mts'
import {
  filterOpenCodeV1Models,
  filterOpenCodeV2Models,
} from './opencode/models.mts'
import {
  cleanOpenCodeRouting,
  parseLaunchJson,
  settingsObject,
} from './launch-settings.mts'
import {
  LAUNCH_CONTEXT_TOKENS,
  LAUNCH_MODEL,
  LAUNCH_OUTPUT_TOKENS,
} from './launch-model.mts'
import type { BalancerSettings } from './launch-settings.mts'

export function assertOpenCodeRouteSettings(
  settings: readonly BalancerSettings[],
): void {
  for (const config of settings) {
    const enabled = config['enabled_providers']
    const disabled = config['disabled_providers']
    const policies = settingsObject(config['experimental'])['policies']
    const matchingPolicy = Array.isArray(policies)
      ? policies.findLast(value => {
          const policy = settingsObject(value)
          const resource = policy['resource']
          if (
            policy['action'] !== 'provider.use' ||
            typeof resource !== 'string'
          ) {
            return false
          }
          const pattern = resource
            .replace(/[.+^${}()|[\]\\]/gu, '\\$&')
            .replaceAll('*', '.*')
            .replaceAll('?', '.')
          return new RegExp(`^${pattern}$`, 'u').test('socket-balancer')
        })
      : undefined
    if (
      (Array.isArray(enabled) && !enabled.includes('socket-balancer')) ||
      (Array.isArray(disabled) && disabled.includes('socket-balancer')) ||
      settingsObject(matchingPolicy)['effect'] === 'deny'
    ) {
      throw new Error(
        'OpenCode provider restrictions may exclude socket-balancer. Review enabled_providers, disabled_providers, and experimental.policies before a balanced launch.',
      )
    }
  }
}

export function openCodeLaunchOverlay(
  content: string | undefined,
  mode: 'balanced' | 'direct',
  apiKey: string,
  options: {
    removedProviders?: ReadonlySet<string> | undefined
    major?: 1 | 2 | undefined
    settings?: readonly BalancerSettings[] | undefined
  } = {},
): string {
  const { major = 2 } = {
    __proto__: null,
    ...options,
  } as typeof options
  const config = cleanOpenCodeRouting(
    parseLaunchJson(content || '{}', { comments: true }),
    options,
  )
  if (major === 1) {
    filterOpenCodeV1Models(config, options.settings ?? [], {
      removedProviders: options.removedProviders,
    })
  }
  if (major === 2) {
    filterOpenCodeV2Models(config, options.settings ?? [], {
      removedProviders: options.removedProviders,
    })
  }
  if (mode === 'balanced') {
    const key = major === 2 ? 'providers' : 'provider'
    config[key] = {
      ...settingsObject(config[key]),
      'socket-balancer': {
        name: 'AI balancer',
        ...(major === 2
          ? {
              canonical: 'anthropic',
              package: '@opencode/ai/providers/anthropic',
              settings: { baseURL: 'http://localhost:7778/v1', apiKey },
            }
          : {
              npm: '@ai-sdk/anthropic',
              options: { baseURL: 'http://localhost:7778/v1', apiKey },
            }),
        models: {
          [LAUNCH_MODEL]: {
            name: 'Sonnet via AI balancer',
            // Advertise a conservative gateway budget; provider context limits differ.
            limit: {
              context: LAUNCH_CONTEXT_TOKENS,
              output: LAUNCH_OUTPUT_TOKENS,
            },
            ...(major === 1
              ? { modalities: { input: ['text', 'image'], output: ['text'] } }
              : {}),
          },
        },
      },
    }
    config['model'] = `socket-balancer/${LAUNCH_MODEL}`
  }
  return JSON.stringify(config)
}

export function openCodeLaunch(
  env: NodeJS.ProcessEnv,
  major: 1 | 2,
  mode: 'balanced' | 'direct',
  args: readonly string[],
  config: {
    apiKey: string
    removedProviders: ReadonlySet<string>
    settings?: readonly BalancerSettings[] | undefined
  },
): { command: string; args: string[]; env: NodeJS.ProcessEnv } {
  if (
    args.includes('attach') ||
    args.some(arg =>
      ['--attach', '--config', '--server', '--standalone'].some(
        flag => arg === flag || arg.startsWith(`${flag}=`),
      ),
    )
  ) {
    throw new Error(
      'A server or config override conflicts with the launch route. Set normal OpenCode settings before launching.',
    )
  }
  if (
    mode === 'balanced' &&
    args.some(
      arg =>
        arg === '--model' || arg.startsWith('--model=') || arg.startsWith('-m'),
    )
  ) {
    throw new Error(
      'OpenCode model overrides can select a different provider. Remove --model or -m before a balanced launch.',
    )
  }
  if (mode === 'balanced') {
    assertOpenCodeRouteSettings(config.settings ?? [])
  }
  env['OPENCODE_CONFIG_CONTENT'] = openCodeLaunchOverlay(
    env['OPENCODE_CONFIG_CONTENT'],
    mode,
    config.apiKey,
    {
      removedProviders: config.removedProviders,
      major,
      settings: config.settings,
    },
  )
  return {
    command: 'opencode',
    args: major === 2 ? ['--standalone', ...args] : [...args],
    env,
  }
}

export async function prepareOpenCodeV1LaunchCatalog(
  env: NodeJS.ProcessEnv,
  context: { home: string; repoRoot: string },
): Promise<() => Promise<void>> {
  if (
    env['OPENCODE_MODELS_URL'] &&
    env['OPENCODE_MODELS_URL'] !== 'https://models.opencode.ai' &&
    !env['OPENCODE_MODELS_PATH']
  ) {
    throw new Error(
      'OpenCode custom catalog needs an explicit path. Where: OPENCODE_MODELS_URL. Saw: custom URL without OPENCODE_MODELS_PATH; wanted: its local catalog file. Fix: set OPENCODE_MODELS_PATH to that catalog, then retry.',
    )
  }
  const source = env['OPENCODE_MODELS_PATH']
    ? path.resolve(context.repoRoot, env['OPENCODE_MODELS_PATH'])
    : path.resolve(
        context.repoRoot,
        env['XDG_CACHE_HOME'] || path.join(context.home, '.cache'),
        'opencode',
        'models.json',
      )
  let content: string
  try {
    content = await readOpenCodeV1Catalog(source)
  } catch (error) {
    if (isErrnoException(error) && error.code === 'ENOENT') {
      throw new Error(
        `OpenCode model metadata is missing. Where: ${source}. Saw: no catalog; wanted: a readable catalog. Fix: run opencode models to prepare metadata, then retry.`,
        { cause: error },
      )
    }
    throw error
  }
  const root = os.tmpdir()
  const scratch = await fs.mkdtemp(path.join(root, 'keel-opencode-models-'))
  const cleanup = () => strictDelete(scratch, { base: root })
  try {
    await fs.chmod(scratch, 0o700)
    const target = path.join(scratch, 'models.json')
    await fs.writeFile(target, content, { flag: 'wx', mode: 0o600 })
    env['OPENCODE_MODELS_PATH'] = target
    env['OPENCODE_DISABLE_MODELS_FETCH'] = '1'
    return cleanup
  } catch (error) {
    await cleanup()
    throw error
  }
}
