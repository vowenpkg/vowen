import { spawn } from '../../process/child-process.mts'
import { REPO_ROOT } from '../../paths.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import { getScriptArgs, scriptStdio } from '../../process/script-output.mts'
import { withFilteredTlsChildEnv } from '../../process/tls-child-env.mts'
import { resolveCargoBuildInvocation } from '../cargo.mts'

interface CargoBuildConfig {
  mode: 'dev' | 'prod'
  args: string[]
}

function cargoBuildArgs(args: readonly string[]): string[] {
  const toolchainOffset = args[0]?.startsWith('+') ? 1 : 0
  if (args[toolchainOffset] === 'build') {
    return [...args]
  }
  return [
    ...args.slice(0, toolchainOffset),
    'build',
    ...args.slice(toolchainOffset),
  ]
}

function cargoProfile(args: readonly string[]): string | undefined {
  const profiles: string[] = []
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!
    if (arg === '--profile') {
      const profile = args[index + 1]
      if (!profile || profile.startsWith('-')) {
        throw new Error(
          'Cargo profile is missing. Where: --profile. Saw no profile name; wanted one Cargo profile. Fix: pass --profile <name>.',
        )
      }
      profiles.push(profile)
      index += 1
    } else if (arg.startsWith('--profile=')) {
      const profile = arg.slice('--profile='.length)
      if (!profile) {
        throw new Error(
          'Cargo profile is missing. Where: --profile. Saw no profile name; wanted one Cargo profile. Fix: pass --profile <name>.',
        )
      }
      profiles.push(profile)
    }
  }
  if (profiles.length > 1) {
    throw new Error(
      'Cargo profiles are ambiguous. Where: build arguments. Saw multiple --profile values; wanted one. Fix: pass a single Cargo profile.',
    )
  }
  return profiles[0]
}

function validateCargoBuildMode(
  args: readonly string[],
  config: { dev: boolean; prod: boolean; profile: string | undefined },
): boolean {
  const { dev, prod, profile } = config
  const release = args.includes('--release') || args.includes('-r')
  if (release && profile && profile !== 'release') {
    throw new Error(
      `Conflicting Cargo profile. Where: build arguments. Saw a release flag with --profile ${profile}; wanted one profile. Fix: remove one selection.`,
    )
  }
  if (dev && (release || profile === 'release')) {
    throw new Error(
      'Conflicting Cargo build modes. Where: build arguments. Saw --dev with a release selection; wanted one build mode. Fix: remove --dev or the release selection.',
    )
  }
  if (prod && profile && profile !== 'release') {
    throw new Error(
      `Conflicting production profile. Where: build arguments. Saw --profile ${profile}; wanted release. Fix: remove --prod or select --profile release.`,
    )
  }
  return prod || (!dev && (release || profile === 'release'))
}

function parseCargoBuildOptions(argv: readonly string[]): CargoBuildConfig {
  const dev = argv.includes('--dev')
  const prod = argv.includes('--prod')
  if (dev && prod) {
    throw new Error(
      'Conflicting Cargo build modes. Where: build arguments. Saw --dev and --prod; wanted one build mode. Fix: select either development or production.',
    )
  }
  const args = argv.filter(
    arg => arg !== '--dev' && arg !== '--json' && arg !== '--prod',
  )
  const profile = cargoProfile(args)
  const release = args.includes('--release') || args.includes('-r')
  const effectiveProduction = validateCargoBuildMode(args, {
    dev,
    prod,
    profile,
  })
  const toolchainOffset = args[0]?.startsWith('+') ? 1 : 0
  if (args.length === toolchainOffset) {
    args.push('--workspace', '--locked')
  }
  if (effectiveProduction && !release && profile !== 'release') {
    args.push('--release')
  }
  return {
    mode: effectiveProduction ? 'prod' : 'dev',
    args: cargoBuildArgs(args),
  }
}

export async function buildCargo(): Promise<{
  data: { engine: 'mbx' | 'cargo' | 'blaze'; mode: 'dev' | 'prod' }
  exitCode: number
}> {
  const options = parseCargoBuildOptions(getScriptArgs())
  return withFilteredTlsChildEnv(
    async env => {
      const invocation = await resolveCargoBuildInvocation(options.args, {
        repoRoot: REPO_ROOT,
        env,
        mode: options.mode,
      })
      const result = await spawn(invocation.bin, invocation.args, {
        cwd: REPO_ROOT,
        env: invocation.env,
        stdio: scriptStdio('inherit'),
        throws: false,
      })
      return {
        __proto__: null,
        data: { engine: invocation.engine, mode: options.mode },
        exitCode: result.code ?? 1,
      }
    },
    { cargo: true },
  )
}

const SCRIPT_META: ScriptMeta = {
  describe: 'builds the Cargo workspace through the pinned MBX cache front-end',
  heavyJob: 'build',
  help: 'Usage: pnpm run build:cargo [--dev|--prod] [CARGO_BUILD_ARGS...] [--json]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(buildCargo, SCRIPT_META)
}
