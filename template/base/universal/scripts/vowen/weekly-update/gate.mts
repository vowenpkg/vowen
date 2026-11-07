import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { isWin32 } from '@fleet/lib-stable/constants/platform'
import { spawn } from '@fleet/lib-stable/process/spawn/child'

import { scan } from '../check/soak-excludes-have-dates.mts'
import { scriptStdio } from '../process/script-output.mts'
import {
  lockstepManifestCandidates,
  PNPM_WORKSPACE_YAML,
  REPO_ROOT,
} from '../paths.mts'
import {
  runCheck as vendorActionsCheck,
  vendoringEnrolled,
} from '../vendor-actions.mts'
import { staleWeeklyUpdatePr } from './stale-pr.mts'

export async function runWeeklyUpdateGateCommand(
  cmd: string,
  args: readonly string[],
): Promise<boolean> {
  try {
    await spawn(cmd, [...args], {
      cwd: REPO_ROOT,
      stdio: scriptStdio('inherit'),
    })
    return true
  } catch {
    return false
  }
}

export async function captureWeeklyUpdateGateCommand(
  cmd: string,
  args: readonly string[],
): Promise<{ ok: boolean; out: string }> {
  try {
    const result = await spawn(cmd, [...args], {
      cwd: REPO_ROOT,
      shell: isWin32(),
      stdioString: true,
    })
    return { ok: true, out: String(result.stdout ?? '') }
  } catch (error) {
    const failure = error as { stdout?: unknown | undefined }
    return { ok: false, out: String(failure.stdout ?? '') }
  }
}

export async function hasActionableUpdates(): Promise<boolean> {
  const outdated = await captureWeeklyUpdateGateCommand('pnpm', ['outdated'])
  if (outdated.out && !/No outdated/iu.test(outdated.out)) {
    return true
  }
  const hasLockstep = lockstepManifestCandidates(REPO_ROOT).some(candidate =>
    existsSync(candidate),
  )
  if (hasLockstep) {
    try {
      await spawn('pnpm', ['run', 'lockstep', '--json'], {
        cwd: REPO_ROOT,
        shell: isWin32(),
      })
    } catch (error) {
      if ((error as { code?: unknown | undefined }).code === 2) {
        return true
      }
    }
  }
  if (
    !hasLockstep &&
    existsSync(path.join(REPO_ROOT, '.gitmodules')) &&
    (await anySubmoduleBehind())
  ) {
    return true
  }
  if (vendoringEnrolled()) {
    try {
      if (vendorActionsCheck() !== 0) {
        return true
      }
    } catch {
      // A GitHub or network failure is not a drift signal.
    }
  }
  if (existsSync(PNPM_WORKSPACE_YAML)) {
    const todayISO = new Date().toISOString().slice(0, 10)
    const cleared = scan(readFileSync(PNPM_WORKSPACE_YAML, 'utf8'), todayISO)
    if (
      cleared.some(
        finding =>
          finding.kind === 'stale' &&
          finding.block === 'minimumReleaseAgeExclude',
      )
    ) {
      return true
    }
  }
  return staleWeeklyUpdatePr()
}

export async function anySubmoduleBehind(): Promise<boolean> {
  const config = await captureWeeklyUpdateGateCommand('git', [
    'config',
    '--file',
    '.gitmodules',
    '--get-regexp',
    'path',
  ])
  if (!config.ok) {
    return false
  }
  const paths = config.out
    .split(/\r?\n/u)
    .map(line => line.trim().split(/\s+/u)[1])
    .filter((submodule): submodule is string => Boolean(submodule))
  for (let i = 0, { length } = paths; i < length; i += 1) {
    const submodulePath = paths[i]!
    const submodule = path.join(REPO_ROOT, submodulePath)
    if (!existsSync(submodule)) {
      continue
    }
    await runWeeklyUpdateGateCommand('git', [
      '-C',
      submodule,
      'fetch',
      'origin',
      '--tags',
      '--quiet',
    ])
    const behind = await captureWeeklyUpdateGateCommand('git', [
      '-C',
      submodule,
      'rev-list',
      '--count',
      'HEAD..origin/HEAD',
    ])
    if (behind.ok && Number(behind.out.trim()) > 0) {
      return true
    }
  }
  return false
}
