/**
 * @file Per-repo planning, file mutation, `pnpm install`, and verification
 *   execution for `scripts/update/dep/bump.mts`.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import {
  collectPatchedPackages,
  findBlockingLocalPatch,
} from '../../vowen/pin-policy.mts'
import { resolveWorkspacePackageJsonPaths } from '../../vowen/workspace-packages.mts'
import {
  findAheadRepoWorkspacePin,
  updateRepoWorkspaceYaml,
} from './bump-helpers.mts'
import type { ResolvedDepRelease } from './bump-helpers.mts'
import { updatePackageJsonPins } from './bump-package-json.mts'
import { selectVerifyCommand } from './bump-verify.mts'

export interface RepoBumpPlan {
  readonly repo: string
  readonly dir: string
  readonly touchedFiles: readonly string[]
  readonly applied: boolean
  readonly installRan: boolean
  readonly verifyRan: boolean
  readonly verifyCommand?: string | undefined
  readonly skippedReason?: 'ahead' | 'patched' | undefined
  readonly skippedDetail?: string | undefined
  readonly error?: string | undefined
}

export type CommandRunner = (
  bin: string,
  args: readonly string[],
  cwd: string,
) => { readonly status: number; readonly output: string }

function readJsonSafe(filePath: string): Record<string, unknown> | undefined {
  if (!existsSync(filePath)) {
    return undefined
  }
  try {
    const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}

function runInstallAndVerify(options: {
  readonly repoName: string
  readonly repoDir: string
  readonly touchedFiles: readonly string[]
  readonly skipInstall: boolean
  readonly skipVerify: boolean
  readonly runCommand: CommandRunner
}): RepoBumpPlan {
  const { repoName, repoDir, touchedFiles, runCommand } = options
  const makePlan = (
    installRan: boolean,
    verifyRan: boolean,
    extra?: { verifyCommand?: string; error?: string },
  ): RepoBumpPlan => ({
    repo: repoName,
    dir: repoDir,
    touchedFiles,
    applied: true,
    installRan,
    verifyRan,
    ...(extra?.verifyCommand ? { verifyCommand: extra.verifyCommand } : {}),
    ...(extra?.error ? { error: extra.error } : {}),
  })
  let installRan = false
  if (!options.skipInstall) {
    installRan = true
    const installRes = runCommand('pnpm', ['install'], repoDir)
    if (installRes.status !== 0) {
      return makePlan(installRan, false, {
        error: `pnpm install failed in ${repoName}: ${installRes.output.slice(0, 400)}`,
      })
    }
  }
  let verifyRan = false
  let verifyCommand: string | undefined
  if (!options.skipVerify) {
    const cmd = selectVerifyCommand(repoDir)
    if (cmd) {
      verifyRan = true
      verifyCommand = `${cmd[0]} ${cmd[1].join(' ')}`
      const verifyRes = runCommand(cmd[0], cmd[1], repoDir)
      if (verifyRes.status !== 0) {
        return makePlan(installRan, verifyRan, {
          verifyCommand,
          error: `${verifyCommand} failed in ${repoName}: ${verifyRes.output.slice(0, 400)}`,
        })
      }
    }
  }
  return makePlan(installRan, verifyRan, { verifyCommand })
}

function collectPackageJsonUpdates(options: {
  readonly repoDir: string
  readonly pkgRelPaths: readonly string[]
  readonly release: ResolvedDepRelease
  readonly allowDowngrade: boolean
}): {
  readonly pendingWrites: Array<{ abs: string; content: string }>
  readonly touchedFiles: string[]
  readonly anyDirectPin: boolean
  readonly skippedAheadDetail?: string | undefined
} {
  const pendingWrites: Array<{ abs: string; content: string }> = []
  const touchedFiles: string[] = []
  let anyDirectPin = false
  let skippedAheadDetail: string | undefined
  for (const rel of options.pkgRelPaths) {
    const abs = path.join(options.repoDir, rel)
    const pkgRes = updatePackageJsonPins(
      readFileSync(abs, 'utf8'),
      options.release.pkg,
      options.release.version,
      { allowDowngrade: options.allowDowngrade },
    )
    if (pkgRes.hasDirectPin) {
      anyDirectPin = true
    }
    if (pkgRes.skippedAhead && !skippedAheadDetail) {
      skippedAheadDetail = rel
    }
    if (pkgRes.changed) {
      pendingWrites.push({ abs, content: pkgRes.updated })
      touchedFiles.push(rel)
    }
  }
  return { pendingWrites, touchedFiles, anyDirectPin, skippedAheadDetail }
}

function makeUnappliedPlan(
  repoName: string,
  repoDir: string,
  touchedFiles: readonly string[],
  skip?: { readonly reason: 'ahead' | 'patched'; readonly detail: string },
): RepoBumpPlan {
  return {
    repo: repoName,
    dir: repoDir,
    touchedFiles,
    applied: false,
    installRan: false,
    verifyRan: false,
    ...(skip ? { skippedReason: skip.reason, skippedDetail: skip.detail } : {}),
  }
}

function findPatchedSkip(
  rawWs: string | undefined,
  rootPkgPath: string,
  release: ResolvedDepRelease,
  allowPatched: boolean,
): { readonly reason: 'patched'; readonly detail: string } | undefined {
  if (allowPatched) {
    return undefined
  }
  const patchedPackages = collectPatchedPackages(
    rawWs,
    readJsonSafe(rootPkgPath),
  )
  const blockingPatch = findBlockingLocalPatch(
    patchedPackages,
    release.pkg,
    release.version,
  )
  return blockingPatch
    ? { reason: 'patched', detail: blockingPatch }
    : undefined
}

export function planAndApplyRepoUpdates(options: {
  readonly repoName: string
  readonly repoDir: string
  readonly release: ResolvedDepRelease
  readonly apply: boolean
  readonly skipInstall: boolean
  readonly skipVerify: boolean
  readonly allowDowngrade: boolean
  readonly allowPatched: boolean
  readonly runCommand: CommandRunner
}): RepoBumpPlan {
  const { repoName, repoDir, release, apply, allowDowngrade, allowPatched } =
    options
  const wsPath = path.join(repoDir, 'pnpm-workspace.yaml')
  const rawWs = existsSync(wsPath) ? readFileSync(wsPath, 'utf8') : undefined
  const rootPkgPath = path.join(repoDir, 'package.json')

  const patchedSkip = findPatchedSkip(rawWs, rootPkgPath, release, allowPatched)
  if (patchedSkip) {
    return makeUnappliedPlan(repoName, repoDir, [], patchedSkip)
  }

  const pkgRelPaths = [
    ...(existsSync(rootPkgPath) ? ['package.json'] : []),
    ...(rawWs !== undefined
      ? resolveWorkspacePackageJsonPaths(repoDir, rawWs)
      : []),
  ]
  const pkgUpdates = collectPackageJsonUpdates({
    repoDir,
    pkgRelPaths,
    release,
    allowDowngrade,
  })
  const touchedFiles = [...pkgUpdates.touchedFiles]
  let skippedAheadDetail = pkgUpdates.skippedAheadDetail

  let nextWsText: string | undefined
  if (rawWs !== undefined) {
    if (!allowDowngrade && !skippedAheadDetail) {
      skippedAheadDetail = findAheadRepoWorkspacePin(
        rawWs,
        release.pkg,
        release.version,
      )
    }
    const updatedWs = updateRepoWorkspaceYaml(rawWs, release, {
      forceSoakBlock:
        pkgUpdates.pendingWrites.length > 0 || pkgUpdates.anyDirectPin,
      allowDowngrade,
      hasAheadPin: Boolean(pkgUpdates.skippedAheadDetail),
    })
    if (updatedWs !== rawWs) {
      nextWsText = updatedWs
      touchedFiles.push('pnpm-workspace.yaml')
    }
  }

  if (touchedFiles.length === 0) {
    return makeUnappliedPlan(
      repoName,
      repoDir,
      touchedFiles,
      skippedAheadDetail
        ? { reason: 'ahead', detail: skippedAheadDetail }
        : undefined,
    )
  }
  if (!apply) {
    return makeUnappliedPlan(repoName, repoDir, touchedFiles)
  }

  for (const write of pkgUpdates.pendingWrites) {
    writeFileSync(write.abs, write.content, 'utf8')
  }
  if (nextWsText !== undefined) {
    writeFileSync(wsPath, nextWsText, 'utf8')
  }

  return runInstallAndVerify({
    repoName,
    repoDir,
    touchedFiles,
    skipInstall: options.skipInstall,
    skipVerify: options.skipVerify,
    runCommand: options.runCommand,
  })
}
