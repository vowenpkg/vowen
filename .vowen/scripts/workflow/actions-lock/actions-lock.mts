import crypto from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { parseArgs } from 'node:util'

import { errorMessage } from '../../errors/message.mts'
import { getEnvValue } from '../../env/rewire.mts'
import { spawn } from '../../process/child-process.mts'

import { integrityValue } from '../../external-tools/integrity.mts'
import { isGhAssetOrigin } from '../../lib/external-tools-schema.mts'
import { REPO_ROOT, TOOL_CACHE_DIR } from '../../paths.mts'
import { getScriptArgs, getScriptLogger } from '../../process/script-output.mts'
import { getOriginRemoteUrl } from '../../fs/path-to-repo.mts'
import { runInstallGitHubReleaseTool } from '../../setup/security/lib/github-release.mts'
import { resolvePlatformEntry } from '../../setup/security/lib/installers.mts'
import { config as externalToolConfig } from '../../setup/security/lib/tool-config.mts'
import { normalizePath } from '../../paths/normalize.mts'

const logger = getScriptLogger()
const TOOL = externalToolConfig.tools['gh-actions-lock']!
const TOOL_VERSION = isGhAssetOrigin(TOOL) ? (TOOL.version ?? '') : ''
const EXECUTABLE_NAME = `socket-gh-actions-lock-${TOOL_VERSION}`

export type ActionsLockMode = 'doctor' | 'generate' | 'install'

export interface ActionsLockCommand {
  readonly json: boolean
  readonly mode: ActionsLockMode
  readonly workflowPaths: readonly string[]
}

export interface ActionsLockCommandResult {
  readonly code: number | null
  readonly stderr?: string | undefined
  readonly stdout?: string | undefined
}

export interface ActionsLockDependencies {
  readonly execute: (
    binaryPath: string,
    args: readonly string[],
    options?:
      | { capture?: boolean | undefined; cwd?: string | undefined }
      | undefined,
  ) => Promise<ActionsLockCommandResult>
  readonly install: () => Promise<string>
  readonly resolveBinary: () => string
}

export function actionsLockInstallDir(
  toolCacheDir: string,
  version: string,
): string {
  return path.join(toolCacheDir, 'gh-actions-lock', version)
}

export function actionsLockBinaryPath(
  installDir: string,
  platform: NodeJS.Platform,
): string {
  return path.join(
    installDir,
    platform === 'win32' ? `${EXECUTABLE_NAME}.exe` : EXECUTABLE_NAME,
  )
}

export function buildActionsLockArgs(
  mode: 'generate',
  workflowPaths: readonly string[],
  options?: { readonly json?: boolean | undefined } | undefined,
): string[] {
  const opts = { __proto__: null, ...options }
  validateWorkflowPaths(workflowPaths)
  const operands = workflowPaths.length > 0 ? ['--', ...workflowPaths] : []
  switch (mode) {
    case 'generate':
      return [
        '--no-narrow',
        '--no-interactive',
        ...(opts.json ? ['--json'] : []),
        ...operands,
      ]
  }
}

export function validateWorkflowPaths(workflowPaths: readonly string[]): void {
  for (const workflowPath of workflowPaths) {
    if (
      !/^\.github\/workflows\/[^/\\\u0000-\u001f\u007f]+\.ya?ml$/u.test(
        normalizePath(workflowPath),
      )
    ) {
      throw new Error(
        `Invalid workflow path. Where: ${workflowPath}. Saw a path outside .github/workflows or an unsafe operand; wanted a workflow .yml or .yaml file. Fix: pass a repository workflow path.`,
      )
    }
  }
}

export function validateActionsLockEnvironment(config: {
  readonly ghHost: string | undefined
  readonly originUrl: string | undefined
  readonly workflowsDir: string | undefined
}): void {
  if (config.workflowsDir) {
    throw new Error(
      'Workflow directory override is not supported. Where: GH_ACTIONS_LOCK_WORKFLOWS_DIR. Saw a nonempty override; wanted the repository workflows directory. Fix: unset GH_ACTIONS_LOCK_WORKFLOWS_DIR.',
    )
  }
  if (config.ghHost && config.ghHost !== 'github.com') {
    throw new Error(
      'GitHub host override is not supported. Where: GH_HOST. Saw a non-github.com host; wanted github.com. Fix: unset GH_HOST or set it to github.com.',
    )
  }
  const origin = config.originUrl?.trim() ?? ''
  // Accept HTTPS, SSH URL, and scp-style Git remotes whose host is github.com.
  if (
    !/^(?:https?:\/\/github\.com\/|(?:[^@/:]+@)?github\.com:|ssh:\/\/[^@/]+@github\.com\/)/iu.test(
      origin,
    )
  ) {
    throw new Error(
      'Repository origin host is not supported. Where: git remote origin. Saw an absent or non-github.com origin; wanted github.com. Fix: set origin to a github.com repository.',
    )
  }
}

export function parseActionsLockOptions(
  mode: ActionsLockMode,
  args: readonly string[],
  options?: { readonly json?: boolean | undefined } | undefined,
): ActionsLockCommand {
  const opts = { __proto__: null, ...options }
  const { positionals, values } = parseArgs({
    args: [...args],
    options: { json: { type: 'boolean' } },
    allowPositionals: true,
    strict: true,
  })
  if ((mode === 'doctor' || mode === 'install') && positionals.length > 0) {
    throw new Error(
      `Mode does not accept workflow paths. Where: workflow:actions:lock:${mode}. Saw ${positionals.length} path(s); wanted none. Fix: remove the workflow paths.`,
    )
  }
  return {
    json: values.json === true || opts.json === true,
    mode,
    workflowPaths: positionals,
  }
}

export function parseActionsLockCliArguments(argv: readonly string[]): {
  readonly args: string[]
  readonly json: boolean
} {
  return {
    args: getScriptArgs({ argv }),
    json: argv.includes('--json'),
  }
}

export function verifyActionsLockBinary(
  binaryPath: string,
  expectedIntegrity: string,
): boolean {
  if (!existsSync(binaryPath)) {
    return false
  }
  const match = /^sha512-([A-Za-z0-9+/]+={0,2})$/u.exec(expectedIntegrity)
  if (!match) {
    return false
  }
  const expected = match[1]
  const actual = crypto
    .createHash('sha512')
    .update(readFileSync(binaryPath))
    .digest('base64')
  return actual === expected
}

export async function installActionsLockBinary(): Promise<string> {
  if (!isGhAssetOrigin(TOOL)) {
    throw new Error(
      'Tool pin is not a GitHub release asset. Where: workflow:actions:lock:install. Saw an unsupported origin; wanted gh-asset. Fix: repair gh-actions-lock in setup/security/external-tools.json.',
    )
  }
  const installDir = actionsLockInstallDir(TOOL_CACHE_DIR, TOOL_VERSION)
  const binaryPath = actionsLockBinaryPath(installDir, process.platform)
  const installed = await runInstallGitHubReleaseTool({
    name: 'gh-actions-lock',
    displayName: 'gh-actions-lock',
    tool: TOOL,
    binaryNameInArchive: 'gh-actions-lock',
    finalBinaryName: EXECUTABLE_NAME,
    installDir,
  })
  const { entry } = resolvePlatformEntry(TOOL.platforms)
  const expectedIntegrity = integrityValue(entry?.integrity)
  if (
    !installed ||
    !expectedIntegrity ||
    !verifyActionsLockBinary(binaryPath, expectedIntegrity)
  ) {
    throw new Error(
      `Pinned tool install failed integrity verification. Where: workflow:actions:lock:install (${binaryPath}). Saw an absent or mismatched binary; wanted ${TOOL_VERSION} with the registered SRI. Fix: remove this managed cache file, then re-run workflow:actions:lock:install after checking the official release asset pin.`,
    )
  }
  return binaryPath
}

export function resolveActionsLockBinary(): string {
  if (!isGhAssetOrigin(TOOL)) {
    throw new Error(
      'Tool pin is not a GitHub release asset. Where: workflow:actions:lock. Saw an unsupported origin; wanted gh-asset. Fix: repair gh-actions-lock in setup/security/external-tools.json.',
    )
  }
  const installDir = actionsLockInstallDir(TOOL_CACHE_DIR, TOOL_VERSION)
  const binaryPath = actionsLockBinaryPath(installDir, process.platform)
  const { entry, platformKey } = resolvePlatformEntry(TOOL.platforms)
  const expectedIntegrity = integrityValue(entry?.integrity)
  if (!entry || !expectedIntegrity) {
    throw new Error(
      `Pinned tool has no asset for ${platformKey}. Where: workflow:actions:lock. Saw an unsupported host platform; wanted a registered binary. Fix: add this platform to setup/security/external-tools.json.`,
    )
  }
  if (!verifyActionsLockBinary(binaryPath, expectedIntegrity)) {
    throw new Error(
      `Pinned tool is missing or failed integrity verification. Where: ${binaryPath}. Saw no verified local binary; wanted ${TOOL_VERSION}. Fix: run pnpm run workflow:actions:lock:install after the pin is reviewed.`,
    )
  }
  return binaryPath
}

async function executeActionsLock(
  binaryPath: string,
  args: readonly string[],
  options?:
    | {
        readonly capture?: boolean | undefined
        readonly cwd?: string | undefined
      }
    | undefined,
): Promise<ActionsLockCommandResult> {
  const commandConfig = {
    __proto__: null,
    capture: false,
    ...options,
  }
  const result = await spawn(binaryPath, [...args], {
    cwd: commandConfig.cwd ?? REPO_ROOT,
    shell: false,
    stdio: commandConfig.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    stdioString: commandConfig.capture,
  })
  return {
    code: result.code,
    stderr: result.stderr?.toString(),
    stdout: result.stdout?.toString(),
  }
}

export async function runActionsLock(config: {
  readonly dependencies?: ActionsLockDependencies | undefined
  readonly options: ActionsLockCommand
  readonly repositoryRoot?: string | undefined
}): Promise<{ data: unknown | undefined; exitCode: number }> {
  const options = config.options
  const repositoryRoot = config.repositoryRoot ?? REPO_ROOT
  const dependencies = config.dependencies ?? {
    execute: executeActionsLock,
    install: installActionsLockBinary,
    resolveBinary: resolveActionsLockBinary,
  }
  validateWorkflowPaths(options.workflowPaths)
  validateActionsLockEnvironment({
    ghHost: getEnvValue('GH_HOST'),
    originUrl: getOriginRemoteUrl(repositoryRoot),
    workflowsDir: getEnvValue('GH_ACTIONS_LOCK_WORKFLOWS_DIR'),
  })
  if (options.mode === 'install') {
    const binaryPath = await dependencies.install()
    return {
      data: { binaryPath, installed: true, version: TOOL_VERSION },
      exitCode: 0,
    }
  }

  const binaryPath = dependencies.resolveBinary()
  if (options.mode === 'doctor') {
    const result = await dependencies.execute(binaryPath, ['--version'], {
      capture: true,
      cwd: repositoryRoot,
    })
    if (result.code !== 0) {
      return { data: undefined, exitCode: result.code ?? 2 }
    }
    return {
      data: {
        binaryPath,
        version: result.stdout?.trim() || TOOL_VERSION,
      },
      exitCode: 0,
    }
  }

  const args = buildActionsLockArgs(options.mode, options.workflowPaths, {
    json: options.json,
  })
  const result = await dependencies.execute(binaryPath, args, {
    cwd: repositoryRoot,
  })
  return { data: undefined, exitCode: result.code ?? 2 }
}

export async function generateActionsLockForRepository(
  repositoryRoot: string,
  workflowPaths: readonly string[],
): Promise<{ data: unknown | undefined; exitCode: number }> {
  await installActionsLockBinary()
  return runActionsLock({
    repositoryRoot,
    options: { json: true, mode: 'generate', workflowPaths },
  })
}

function printResult(config: {
  readonly options: ActionsLockCommand
  readonly result: {
    readonly data: unknown | undefined
    readonly exitCode: number
  }
}): void {
  const { options, result } = config
  if (options.mode !== 'doctor' && options.mode !== 'install') {
    return
  }
  const data = result.data ?? { ok: result.exitCode === 0 }
  if (options.json) {
    process.stdout.write(`${JSON.stringify(data)}\n`)
    return
  }
  if (options.mode === 'install') {
    logger.success(`Installed verified gh-actions-lock ${TOOL_VERSION}.`)
  } else {
    const doctor = data as { binaryPath: string; version: string }
    logger.success(`Verified ${doctor.version} at ${doctor.binaryPath}.`)
  }
}

export async function runActionsLockCommand(
  mode: ActionsLockMode,
  args: readonly string[] = process.argv.slice(2),
): Promise<{ data: unknown | undefined; exitCode: number }> {
  const argv = args
  const { args: commandArgs, json } = parseActionsLockCliArguments(argv)
  try {
    const parsedOptions = parseActionsLockOptions(mode, commandArgs, { json })
    const result = await runActionsLock({ options: parsedOptions })
    printResult({ options: parsedOptions, result })
    return result
  } catch (error) {
    if (json) {
      process.stdout.write(
        `${JSON.stringify({ error: errorMessage(error), exitCode: 2 })}\n`,
      )
      return { data: undefined, exitCode: 2 }
    }
    throw error
  }
}
