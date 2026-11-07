// jactionlint is installed from a locked uv project. external-tools.json owns
// the version; uv.lock pins the wheel bytes and the Python runtime closure.

import { isWin32 } from '@fleet/lib-stable/constants/platform'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import { ensureDlxDirSync } from '@fleet/lib-stable/dlx/dir'
import { errorMessage } from '@fleet/lib-stable/errors/message'
import { getFleetDlxDir as getKeelDlxDir } from '@fleet/lib-stable/paths/socket'
import { whichSync } from '@fleet/lib-stable/exe/path/which'
import { spawn } from '@fleet/lib-stable/process/spawn/child'

import { getScriptLogger } from '../../../../../scripts/vowen/process/script-output.mts'
import { JACTIONLINT } from './tool-config.mts'
import { checkPinnedUvVersion } from './uv.mts'

const logger = getScriptLogger()
const __dirname = path.dirname(fileURLToPath(import.meta.url))

export function jactionlintProjectDir(): string {
  return path.join(__dirname, '..', 'jactionlint')
}

export function jactionlintEnvironmentDir(): string {
  return path.join(getKeelDlxDir(), 'jactionlint', JACTIONLINT.version ?? '')
}

export function managedJactionlintBinary(): string {
  const scriptsDir = path.join(
    jactionlintEnvironmentDir(),
    isWin32() ? 'Scripts' : 'bin',
  )
  return path.join(scriptsDir, isWin32() ? 'jactionlint.exe' : 'jactionlint')
}

export function projectPinMatchesManifest(
  projectToml: string,
  version: string,
): boolean {
  const pin = /\bjactionlint==([^\s",\]]+)/u.exec(projectToml)
  return pin?.[1] === version
}

export async function installedJactionlintMatchesPin(
  binaryPath: string,
  expectedVersion: string,
): Promise<boolean> {
  try {
    const python = path.join(
      path.dirname(binaryPath),
      isWin32() ? 'python.exe' : 'python',
    )
    const check = [
      'import importlib.metadata, sys',
      'sys.exit(0 if importlib.metadata.version("jactionlint") == sys.argv[1] else 1)',
    ].join('; ')
    const result = await spawn(python, ['-c', check, expectedVersion], {
      stdio: 'pipe',
    })
    return result.code === 0
  } catch {
    return false
  }
}

export async function runSetupJactionlint(): Promise<boolean> {
  const version = JACTIONLINT.version
  if (!version) {
    logger.error('jactionlint is missing its external-tools.json version pin.')
    return false
  }

  const projectDir = jactionlintProjectDir()
  const pyprojectPath = path.join(projectDir, 'pyproject.toml')
  const lockPath = path.join(projectDir, 'uv.lock')
  if (!existsSync(pyprojectPath) || !existsSync(lockPath)) {
    logger.error(`jactionlint locked project is incomplete: ${projectDir}`)
    return false
  }
  if (
    !projectPinMatchesManifest(readFileSync(pyprojectPath, 'utf8'), version)
  ) {
    logger.error(
      `jactionlint project pin does not match external-tools.json (${version}).`,
    )
    return false
  }

  const uvBin =
    process.env['KEEL_TOOL_UV_BIN'] ?? whichSync('uv', { nothrow: true })
  if (!uvBin || typeof uvBin !== 'string') {
    logger.error('Pinned uv is not on PATH. Run the standard repository setup.')
    return false
  }
  if (!(await checkPinnedUvVersion(uvBin))) {
    logger.error('uv does not match the keel pin. Refresh the setup tools.')
    return false
  }

  ensureDlxDirSync()
  const environmentDir = jactionlintEnvironmentDir()
  const dlxDir = getKeelDlxDir()
  try {
    const result = await spawn(
      uvBin,
      [
        'sync',
        '--locked',
        '--no-dev',
        '--no-install-project',
        '--project',
        projectDir,
      ],
      {
        env: {
          __proto__: null,
          ...process.env,
          UV_CACHE_DIR: path.join(dlxDir, '_uv-cache'),
          UV_PROJECT_ENVIRONMENT: environmentDir,
          UV_PYTHON_INSTALL_DIR: path.join(dlxDir, '_uv-python'),
        } as unknown as Record<string, string>,
        stdio: 'pipe',
      },
    )
    const stdout = String(result.stdout).trim()
    if (stdout) {
      logger.log(stdout)
    }
  } catch (e) {
    logger.error(`uv sync --locked failed: ${errorMessage(e)}`)
    return false
  }

  const binaryPath = managedJactionlintBinary()
  if (!existsSync(binaryPath)) {
    logger.error(`jactionlint was not installed at ${binaryPath}`)
    return false
  }
  if (!(await installedJactionlintMatchesPin(binaryPath, version))) {
    logger.error(`Installed jactionlint does not match version ${version}.`)
    return false
  }
  logger.log(`jactionlint ${version} ready: ${binaryPath}`)
  return true
}
