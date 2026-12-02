import { copyFileSync, mkdtempSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { safeDeleteSync } from '../../fs/safe.mts'

import type { ReleaseSubject } from '../../release/subject.mts'
import type { WorkspacePackage } from './workspace.mts'
import { ensureTag } from '../../release/pipeline/reconcile/run.mts'
import { rootPath } from '../shared.mts'
import { verifyPackedPayload } from './pack-preflight.mts'
import { defaultPackTarball } from './default-pack-tarball.mts'
import { gateWorkspaceForPublish } from './staged-workspace.mts'
import { resolveNpmWorkspaceLayout } from './workspace.mts'
import {
  assertNpmReleaseNotAbandoned,
  reserveNpmReleaseIdentity,
} from '../../release/record/npm.mts'

export interface ReservedNpmRelease {
  tarballs: ReadonlyMap<string, string>
  cleanup(): void
}

interface NpmReservationOptions {
  assertRecord?: typeof assertNpmReleaseNotAbandoned | undefined
  ensureRecord?: typeof reserveNpmReleaseIdentity | undefined
  ensureReleaseTag?: typeof ensureTag | undefined
  packTarball?: typeof defaultPackTarball | undefined
  resolveLayout?: typeof resolveNpmWorkspaceLayout | undefined
  verifyPayload?: typeof verifyPackedPayload | undefined
}

async function packReservedNpmAssets(config: {
  directory: string
  packages: ReadonlyArray<WorkspacePackage | ReleaseSubject>
  pack: typeof defaultPackTarball
  verify: typeof verifyPackedPayload
  version: string
}): Promise<{ tarballs: Map<string, string> }> {
  const { directory, packages, pack, verify, version } = {
    __proto__: null,
    ...config,
  } as typeof config
  const tarballs = new Map<string, string>()
  for (const pkg of packages) {
    const packed = await pack(pkg.name, version)
    if (!packed) {
      throw new Error(
        `Release pack failed for ${pkg.name}@${version}; no tarball was produced. Fix the pack command and start a new release.`,
      )
    }
    const tarball = path.join(directory, path.basename(packed))
    if ([...tarballs.values()].includes(tarball)) {
      throw new Error(
        `Release asset collision for ${pkg.name}@${version}: ${path.basename(packed)} already names another package. Use distinct package names before starting a new release.`,
      )
    }
    copyFileSync(packed, tarball)
    const manifest = JSON.parse(readFileSync(pkg.manifestPath, 'utf8'))
    if (
      !(await verify({
        dir: pkg.dir,
        manifest,
        name: pkg.name,
        version,
        tarball,
      }))
    ) {
      throw new Error(
        `Release payload validation failed for ${pkg.name}@${version}; inspect the pack diagnostics and start a new release.`,
      )
    }
    tarballs.set(pkg.name, tarball)
  }
  return { tarballs }
}

export async function reserveNpmRelease(
  commit: string,
  options?: NpmReservationOptions | undefined,
): Promise<ReservedNpmRelease> {
  const cfg = { __proto__: null, ...options } as NpmReservationOptions
  const layout = (cfg.resolveLayout ?? resolveNpmWorkspaceLayout)(rootPath)
  const pack = cfg.packTarball ?? defaultPackTarball
  const verify = cfg.verifyPayload ?? verifyPackedPayload
  const packages =
    layout.kind === 'multi'
      ? gateWorkspaceForPublish(layout)
      : [layout.subject!]
  if (!packages?.length) {
    throw new Error(
      'Release workspace validation failed before packing; inspect the workspace diagnostics and start a new release.',
    )
  }
  const version = layout.versionSource.version
  for (const pkg of packages) {
    await (cfg.assertRecord ?? assertNpmReleaseNotAbandoned)({
      registry: 'npm',
      name: pkg.name,
      version,
      sourceSha: commit,
    })
    await (cfg.ensureRecord ?? reserveNpmReleaseIdentity)({
      registry: 'npm',
      name: pkg.name,
      version,
      sourceSha: commit,
    })
  }
  const directory = mkdtempSync(path.join(os.tmpdir(), 'npm-release-'))
  function cleanup(): void {
    safeDeleteSync(directory)
  }
  try {
    const ensureReleaseTag = cfg.ensureReleaseTag ?? ensureTag
    const tagged = await ensureReleaseTag(layout.versionSource, {
      commit,
    })
    if (!tagged) {
      throw new Error(
        `Release tag failed for ${version}; the signed version remains consumed. Inspect the tag diagnostics before starting another release.`,
      )
    }
    const { tarballs } = await packReservedNpmAssets({
      directory,
      packages,
      pack,
      verify,
      version,
    })
    return { tarballs, cleanup }
  } catch (error) {
    cleanup()
    throw error
  }
}
