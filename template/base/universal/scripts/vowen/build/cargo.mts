import { readFileSync } from 'node:fs'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import {
  getCurrentPlatform,
  installTool,
  pickPlatformEntry,
} from '../external-tools/manager.mts'
import {
  isGhAssetOrigin,
  parseToolsConfig,
} from '../lib/external-tools-schema.mts'
import { resolveSetupToolsManifest } from '../external-tools/_shared.mts'
import { getScriptLogger } from '../process/script-output.mts'
import { resolveCargoBlazeInvocation } from './blaze.mts'

export interface CargoBuildInvocation {
  bin: string
  args: string[]
  engine: 'mbx' | 'cargo' | 'blaze'
  env: NodeJS.ProcessEnv
}

export interface CargoBuildConfig {
  repoRoot: string
  env: NodeJS.ProcessEnv
  mode?: 'dev' | 'prod' | undefined
}

function wrapperUsesSccache(env: NodeJS.ProcessEnv): boolean {
  return [
    env['RUSTC_WRAPPER'],
    env['CARGO_BUILD_RUSTC_WRAPPER'],
    env['RUSTC_WORKSPACE_WRAPPER'],
  ].some(value => {
    if (!value) {
      return false
    }
    const normalized = normalizePath(value).replace(/\/+$/u, '')
    const basename = normalized.split('/').at(-1)?.toLowerCase()
    return basename === 'sccache' || basename === 'sccache.exe'
  })
}

function cargoEnvironment(
  env: NodeJS.ProcessEnv,
  engine: 'mbx' | 'cargo',
): NodeJS.ProcessEnv {
  const result = { ...env }
  if (engine === 'mbx') {
    result['MBX_INCREMENTAL'] = '1'
    result['MBX_EAGER_INCREMENTAL'] = '0'
    result['MBX_LEARNED_INCREMENTAL'] = '0'
  }
  if (wrapperUsesSccache(env)) {
    result['SCCACHE_IDLE_TIMEOUT'] ??= '0'
  }
  return result
}

function cargoFallback(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
): CargoBuildInvocation {
  return {
    __proto__: null,
    bin: 'cargo',
    args: [...args],
    engine: 'cargo',
    env: cargoEnvironment(env, 'cargo'),
  } as CargoBuildInvocation
}

export async function resolveCargoBuildInvocation(
  args: readonly string[],
  config: CargoBuildConfig,
): Promise<CargoBuildInvocation> {
  const configPath = resolveSetupToolsManifest(config.repoRoot)
  const raw: unknown = JSON.parse(readFileSync(configPath, 'utf8'))
  const toolsConfig = parseToolsConfig(raw)
  const tool = toolsConfig.tools['mbx']
  if (!tool || !isGhAssetOrigin(tool) || !tool.version) {
    throw new Error(
      'MBX pin is invalid. Where: scripts/vowen/setup/external-tools.json. Saw no versioned GitHub asset for mbx; wanted one pinned installer entry. Fix: repair the canonical MBX tool entry before building.',
    )
  }

  const platform = getCurrentPlatform()
  if (!pickPlatformEntry(tool.platforms, platform)) {
    getScriptLogger().warn(
      `MBX has no asset for ${platform}; using Cargo fallback.`,
    )
    return cargoFallback(args, config.env)
  }
  const installed = await installTool('mbx', tool)
  if (!installed.success || !installed.binPath) {
    throw new Error(
      `MBX installation failed. Where: ${platform}. Saw ${installed.error ?? 'no executable path'}; wanted the pinned MBX executable. Fix: repair the MBX tool installation before building.`,
    )
  }
  const blaze = await resolveCargoBlazeInvocation(
    args,
    { ...config, mode: config.mode ?? 'dev' },
    installed.binPath,
  )
  if (blaze) {
    return {
      __proto__: null,
      ...blaze,
      env: cargoEnvironment(blaze.env, 'mbx'),
    } as CargoBuildInvocation
  }
  return {
    __proto__: null,
    bin: installed.binPath,
    args: [...args],
    engine: 'mbx',
    env: cargoEnvironment(config.env, 'mbx'),
  } as CargoBuildInvocation
}
