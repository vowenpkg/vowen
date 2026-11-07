import { readFileSync } from 'node:fs'
import { isObject } from '@fleet/lib-stable/objects/predicates'
import { spawn } from '@fleet/lib-stable/process/spawn/child'
import { resolveSetupToolsManifest } from '../external-tools/_shared.mts'
import { writeThroughMirrorLock } from '../fs/mirror-lock.mts'
import {
  isGhAssetOrigin,
  parseToolsConfig,
} from '../lib/external-tools-schema.mts'
import {
  REPO_ROOT,
  resolvePackageJsonPath,
  resolvePnpmLockPath,
} from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { getScriptArgs } from '../process/script-output.mts'
import { withSfwChildEnv } from '../process/sfw-ca-env.mts'
import { installPnpm } from '../setup/lib/install-pnpm.mjs'
import { main as syncPackageManagerPins } from '../sync-package-manager-pins.mts'
import { parseArgs } from '../util/parse-args.mts'
import { inspectPnpmLock } from './pnpm/lock.mts'
import type { PnpmManagerLock } from './pnpm/lock.mts'
import type { ScriptMeta } from '../process/main/run.mts'

export function pnpmCommandEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const childEnv: NodeJS.ProcessEnv = {
    ...env,
    COREPACK_ROOT: undefined,
    npm_config_manage_package_manager_versions: 'false',
    NPM_CONFIG_MANAGE_PACKAGE_MANAGER_VERSIONS: 'false',
    pnpm_config_manage_package_manager_versions: 'false',
    PNPM_CONFIG_MANAGE_PACKAGE_MANAGER_VERSIONS: 'false',
    PNPM_CONFIG_PROGRESS: 'false',
  }
  return childEnv
}

export function isPnpmManagerReconciled(config: {
  before: PnpmManagerLock | undefined
  after: PnpmManagerLock | undefined
  version: string
  manifestSpecifier?: string | undefined
}): boolean {
  const { before, after, version, manifestSpecifier } = config
  const expectedSpecifier =
    before?.specifier === before?.version
      ? version
      : (manifestSpecifier ?? before?.specifier)
  return (
    after?.version === version &&
    (!before || after.specifier === expectedSpecifier)
  )
}

function readPnpmManifestSpecifier(manifest: string): string | undefined {
  const value: unknown = JSON.parse(manifest)
  if (!isObject(value) || !isObject(value['devEngines'])) {
    return undefined
  }
  const packageManagers = value['devEngines']['packageManager']
  const selections = Array.isArray(packageManagers)
    ? packageManagers
    : [packageManagers]
  for (const selection of selections) {
    if (
      isObject(selection) &&
      selection['name'] === 'pnpm' &&
      typeof selection['version'] === 'string' &&
      selection['version'].trim()
    ) {
      return selection['version']
    }
  }
  return undefined
}

export async function reconcilePnpm(
  options: {
    repoRoot?: string | undefined
    offline?: boolean | undefined
    validateFrozen?: boolean | undefined
  } = {},
): Promise<{ binPath: string; changed: boolean; version: string }> {
  const repoRoot = options.repoRoot ?? REPO_ROOT
  const toolsPath = resolveSetupToolsManifest(repoRoot)
  const tool = parseToolsConfig(JSON.parse(readFileSync(toolsPath, 'utf8')))
    .tools['pnpm']
  if (
    !tool ||
    !isGhAssetOrigin(tool) ||
    !tool.version ||
    !/^\d+\.\d+\.\d+$/.test(tool.version)
  ) {
    throw new Error(
      `Invalid pnpm tool pin at ${toolsPath}; expected a verified exact native release. Repair the external-tools pin.`,
    )
  }
  const version = tool.version
  const lockPath = resolvePnpmLockPath(repoRoot)
  const manifestPath = resolvePackageJsonPath(repoRoot)
  const manifest = readFileSync(manifestPath, 'utf8')
  const originalLock = readFileSync(lockPath, 'utf8')
  const before = inspectPnpmLock(originalLock)
  const binPath = installPnpm(undefined, { tool, offline: options.offline })
  return withSfwChildEnv(async env => {
    const childEnv = pnpmCommandEnv(env)
    async function invoke(args: string[]): Promise<string> {
      const result = await spawn(
        binPath,
        ['--config.pm-on-fail=warn', ...args],
        {
          cwd: repoRoot,
          env: childEnv,
          stdio: 'pipe',
          stdioString: true,
        },
      )
      return String(result.stdout ?? '').trim()
    }
    if ((await invoke(['--version'])) !== version) {
      throw new Error(
        `Wrong pnpm executable at ${binPath}; expected ${version}. Reinstall the verified tool pin.`,
      )
    }
    const changed = before.manager?.version !== version
    try {
      if (changed) {
        await invoke([
          'self-update',
          version,
          ...(options.offline ? ['--offline'] : []),
        ])
      }
      const updatedLock = readFileSync(lockPath, 'utf8')
      const after = inspectPnpmLock(updatedLock)
      if (
        !isPnpmManagerReconciled({
          before: before.manager,
          after: after.manager,
          version,
          manifestSpecifier: readPnpmManifestSpecifier(manifest),
        }) ||
        JSON.stringify(after.application) !==
          JSON.stringify(before.application) ||
        readFileSync(manifestPath, 'utf8') !== manifest
      ) {
        throw new Error(
          `Unsafe pnpm reconciliation at ${lockPath}; expected ${version} with unchanged manifest and application documents. Inspect the pinned pnpm release.`,
        )
      }
      if (options.validateFrozen) {
        await invoke([
          'install',
          '--lockfile-only',
          ...(options.offline ? ['--offline'] : []),
          '--frozen-lockfile',
          '--ignore-scripts',
        ])
      }
      if (
        readFileSync(manifestPath, 'utf8') !== manifest ||
        readFileSync(lockPath, 'utf8') !== updatedLock
      ) {
        throw new Error(
          `Frozen pnpm validation changed project files at ${repoRoot}; expected an idempotent install. Inspect the pinned pnpm release.`,
        )
      }
      const activePath = installPnpm(undefined, {
        tool,
        offline: true,
        activate: true,
      })
      return { __proto__: null, binPath: activePath, changed, version }
    } catch (error) {
      writeThroughMirrorLock(manifestPath, manifest)
      writeThroughMirrorLock(lockPath, originalLock)
      throw error
    }
  })
}

export async function main(argv: string[]): Promise<{
  exitCode: number
  data: { binPath: string; changed: boolean; version: string }
}> {
  const { values } = parseArgs({
    args: argv,
    allowPositionals: false,
    strict: true,
    options: { offline: { type: 'boolean' } },
  })
  if (syncPackageManagerPins(['--quiet']) !== 0) {
    throw new Error(
      'Package-manager pin sync failed; repair package.json before updating pnpm.',
    )
  }
  return {
    exitCode: 0,
    data: await reconcilePnpm({
      offline: values['offline'] === true,
      validateFrozen: true,
    }),
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'reconciles the pnpm manager lock to the verified tool pin without changing application dependencies',
  help: 'Usage: pnpm run update:pnpm [--offline]\n\n  --offline  require the verified binary and manager packages already cached',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(getScriptArgs()), SCRIPT_META)
}
