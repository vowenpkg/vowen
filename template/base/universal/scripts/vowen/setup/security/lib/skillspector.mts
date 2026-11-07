// SkillSpector installer — installed from a LOCKED uv project, no pipx.
// Upstream NVIDIA/skillspector has no PyPI release / no GH releases / no
// tags, so a git SHA IS the pin — but a bare `pipx install git+…@sha`
// re-resolves the whole dependency closure freshly on every machine. Instead
// we ship a uv project (`skillspector/pyproject.toml` + `skillspector/uv.lock`)
// that manifests every transitive version; `uv sync --locked` installs that
// exact closure into the project's own `.venv` and FAILS if the lock drifts
// from the manifest. The keel uv pin + the lock's `exclude-newer`
// make the install reproducible across machines and across time. The
// three-way pin (lock ⇔ pyproject rev ⇔ external-tools.json version) is
// enforced by skillspector-pin-is-consistent.mts.
//
// Requirements:
//   - uv on PATH, the bootstrap installs it. If absent, point at the bootstrap.
//   - Python 3.12+ upstream requirement — uv provisions one if missing.
//
// Lives in its own file because installers.mts is at the 500-line soft cap.

import { isWin32 } from '@fleet/lib-stable/constants/platform'
import { existsSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import { whichSync } from '@fleet/lib-stable/exe/path/which'
import { ensureDlxDirSync } from '@fleet/lib-stable/dlx/dir'
import { errorMessage } from '@fleet/lib-stable/errors/message'
import { getScriptLogger } from '../../../../../scripts/vowen/process/script-output.mts'
import { getFleetDlxDir as getKeelDlxDir } from '@fleet/lib-stable/paths/socket'
import { spawn } from '@fleet/lib-stable/process/spawn/child'

import { SKILLSPECTOR } from './tool-config.mts'
import { checkPinnedUvVersion } from './uv.mts'

const logger = getScriptLogger()
const __dirname = path.dirname(fileURLToPath(import.meta.url))

export function managedSkillSpectorProjectDir(): string {
  return path.join(__dirname, '..', 'skillspector')
}

export function managedSkillSpectorBinary(): string {
  const projectDir = managedSkillSpectorProjectDir()
  const scriptsDir = path.join(
    projectDir,
    '.venv',
    isWin32() ? 'Scripts' : 'bin',
  )
  return path.join(scriptsDir, isWin32() ? 'skillspector.exe' : 'skillspector')
}

// Verify the installed distribution's VCS metadata against the pinned commit.
export async function runCheckSkillSpectorVersion(
  binPath: string,
): Promise<boolean> {
  const expectedCommit = SKILLSPECTOR.version
  if (!expectedCommit || !/^[0-9a-f]{40}$/u.test(expectedCommit)) {
    return false
  }
  try {
    const python = path.join(
      path.dirname(binPath),
      isWin32() ? 'python.exe' : 'python',
    )
    const verification = [
      'import importlib.metadata, json, sys',
      'd = importlib.metadata.distribution("skillspector")',
      'u = json.loads(d.read_text("direct_url.json") or "{}")',
      'v = u.get("vcs_info", {})',
      'sys.exit(0 if u.get("url", "").rstrip("/").removesuffix(".git").lower() == "https://github.com/nvidia/skillspector" and v.get("commit_id") == sys.argv[1] and d.version else 1)',
    ].join('; ')
    const result = await spawn(python, ['-c', verification, expectedCommit], {
      stdio: 'pipe',
    })
    return result.code === 0
  } catch {
    return false
  }
}

export async function runSetupSkillSpector(): Promise<boolean> {
  logger.log('=== SkillSpector ===')

  // Pinned SHA — see SKILLSPECTOR.version in external-tools.json. Surfaced in
  // logs + asserted against the lock by skillspector-pin-is-consistent.mts.
  const sha = SKILLSPECTOR.version
  if (!sha) {
    logger.error(
      'skillspector entry in external-tools.json is missing `version`',
    )
    return false
  }

  // The locked uv project sits beside this lib dir's parent, the hook root,
  // next to external-tools.json: security/skillspector/.
  const projectDir = managedSkillSpectorProjectDir()
  const pyproject = path.join(projectDir, 'pyproject.toml')
  const uvLock = path.join(projectDir, 'uv.lock')
  if (!existsSync(pyproject) || !existsSync(uvLock)) {
    logger.error(
      'SkillSpector uv project is missing its pyproject.toml/uv.lock',
    )
    logger.error(`  where: ${projectDir}`)
    logger.error(
      '  fix:   restore the project files (run `uv lock` to rebuild)',
    )
    return false
  }

  // Resolve uv (the bootstrap installs it to PATH). No auto-bootstrap here —
  // uv provisioning is the from-scratch setup's job, not a security-tool step.
  const uvBin = whichSync('uv', { nothrow: true })
  if (!uvBin || typeof uvBin !== 'string') {
    logger.error('uv not on PATH. Run the from-scratch bootstrap first:')
    logger.error('  pnpm run setup    # installs uv (+ node, pnpm, sfw, …)')
    return false
  }
  if (!(await checkPinnedUvVersion(uvBin))) {
    logger.error(
      'uv on PATH does not match the keel pin. Run `node scripts/vowen/setup/tools.mjs`, then retry.',
    )
    return false
  }

  // The entry point lands in the project's venv. POSIX: .venv/bin/skillspector;
  // Windows: .venv/Scripts/skillspector.exe.
  const venvDir = path.join(projectDir, '.venv')
  const venvBin = managedSkillSpectorBinary()

  // `uv sync --locked` installs the lock's exact closure into the project venv
  // and hard-fails on lock drift — the verification-grade, reproducible path.
  //
  // The env is PINNED: UV_CACHE_DIR keeps the wheel
  // cache `~/.vowen/_dlx` contained instead of seeding the developer's real
  // `~/.cache/uv` (this closure is ~179 MB), UV_PROJECT_ENVIRONMENT names
  // the venv explicitly so an operator's inherited UV_PROJECT_ENVIRONMENT
  // cannot redirect the install somewhere the entry-point check below would
  // then fail to find, and UV_PYTHON_INSTALL_DIR keeps the managed CPython
  // uv downloads when the required version is absent (~65 MB) out of the
  // operator's `~/.local/share/uv`.
  ensureDlxDirSync()
  const cacheDir = path.join(getKeelDlxDir(), '_uv-cache')
  const pythonInstallDir = path.join(getKeelDlxDir(), '_uv-python')
  logger.log(`Syncing locked uv project (skillspector@${sha})`)
  try {
    const result = await spawn(
      uvBin,
      ['sync', '--locked', '--project', projectDir],
      {
        env: {
          __proto__: null,
          ...process.env,
          UV_CACHE_DIR: cacheDir,
          UV_PROJECT_ENVIRONMENT: venvDir,
          UV_PYTHON_INSTALL_DIR: pythonInstallDir,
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

  if (!existsSync(venvBin)) {
    logger.error(
      'uv sync succeeded but the skillspector entry point is absent.',
    )
    logger.error(`  expected: ${venvBin}`)
    return false
  }
  if (!(await runCheckSkillSpectorVersion(venvBin))) {
    logger.error(`Installed but --version check failed: ${venvBin}`)
    return false
  }
  logger.log(`Installed at: ${venvBin}`)
  return true
}
