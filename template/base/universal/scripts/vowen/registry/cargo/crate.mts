/**
 * @file Cargo package and publication helpers. crates.io has no staging API;
 *   publish through Trusted Publishing and verify the uploaded archive.
 */

import crypto from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { withPinnedReadme } from '../pin-readme.mts'
import { releaseBehindLiveGate } from '../release.mts'
import { logger, rootPath, runCapture, runInherit } from '../shared.mts'
import { writeThroughMirrorLock } from '../../fs/mirror-lock.mts'
import { fetchPublishedCrateChecksum, isAlreadyPublished } from './registry.mts'
import { ensureTeamOwner } from './trusted-token.mts'
import { cratePath, crateSha256, readCargoPackage } from './shared.mts'
import { safeProcessEnv } from '@fleet/lib-stable/env/rewire'

/**
 * Run `cargo package` (with `--locked` unless `locked` is false) and return the
 * packaged `.crate` path if it now exists, else undefined, pack failed.
 */
export async function packCrate(
  name: string,
  version: string,
  config: { locked: boolean; allowDirty?: boolean | undefined },
): Promise<string | undefined> {
  const { allowDirty, locked } = { __proto__: null, ...config } as {
    allowDirty?: boolean | undefined
    locked: boolean
  }
  const args = ['package', '--package', name]
  if (locked) {
    args.push('--locked')
  }
  // Only when a README pin, or another controlled staging step, has dirtied the
  // tree — cargo otherwise refuses to package a VCS-dirty repo.
  if (allowDirty) {
    args.push('--allow-dirty')
  }
  const { code } = await runCapture('cargo', args, rootPath, {
    env: { ...safeProcessEnv(), MBX_REMOTE_URL: '' },
  })
  const file = cratePath(name, version)
  return code === 0 && existsSync(file) ? file : undefined
}

/**
 * Pack the `.crate` and write a sibling `checksums.txt` (sha1 + sha512 of the
 * `.crate`, mirroring the npm release-asset format), returning both paths for
 * ensureTagAndRelease to attach to the GitHub release. A failed pack stops the
 * release because the immutable marker must carry the verified crate bytes.
 */
export async function packCrateAssets(
  name: string,
  version: string,
  options?: { allowDirty?: boolean | undefined } | undefined,
): Promise<string[]> {
  const { allowDirty } = { __proto__: null, ...options } as {
    allowDirty?: boolean | undefined
  }
  const crate = await packCrate(name, version, { allowDirty, locked: true })
  if (!crate) {
    throw new Error(
      `Cargo release assets are unavailable. Where: ${name}@${version}. Saw cargo package fail; wanted the verified .crate and checksum assets. Fix: repair cargo package and retry before creating the release.`,
    )
  }
  return await writeCrateReleaseAssets(crate)
}

export async function writeCrateReleaseAssets(
  crate: string,
): Promise<string[]> {
  const bytes = readFileSync(crate)
  const sha1 = crypto.createHash('sha1').update(bytes).digest('hex')
  const sha512 = crypto.createHash('sha512').update(bytes).digest('base64')
  const crateName = path.basename(crate)
  const checksumsPath = path.join(path.dirname(crate), 'checksums.txt')
  writeThroughMirrorLock(
    checksumsPath,
    `sha1: ${sha1}  ${crateName}\nsha512-base64: ${sha512}  ${crateName}\n`,
  )
  logger.log(
    `Crate sha1 ${sha1} (compare with the crates.io published digest).`,
  )
  return [crate, checksumsPath]
}

export async function finalizePublishedCrateRelease(config: {
  archivePath: string
  name: string
  version: string
  sha256: string
}): Promise<boolean> {
  const ownerIssue = await ensureTeamOwner(config.name)
  if (ownerIssue) {
    throw new Error(
      `Cargo release ownership is incomplete. Where: ${config.name}@${config.version}. Saw ${ownerIssue}; wanted the keel team owner before creating the GitHub release. Fix: resolve crate ownership, then resume finalization.`,
    )
  }
  return await releaseBehindLiveGate({
    isLive: async () => {
      const publishedSha = await fetchPublishedCrateChecksum(
        config.name,
        config.version,
      )
      if (!publishedSha) {
        return false
      }
      if (publishedSha !== config.sha256) {
        throw new Error(
          `Crates.io archive checksum for ${config.name}@${config.version} differs from the verified archive.`,
        )
      }
      return true
    },
    packAssets: () => writeCrateReleaseAssets(config.archivePath),
    pkg: { name: config.name, version: config.version },
    registry: 'crates.io',
  })
}

/**
 * Publish the current crate source in one `cargo publish --locked` call.
 * Refuses an already-published version. The release tag already exists before
 * this starts; after a successful upload, exact archive verification gates the
 * GitHub release with the `.crate` and checksums as assets.
 */
export async function runDirect(config: {
  deferFinalization?: boolean | undefined
  dryRun: boolean
  packageName?: string | undefined
}): Promise<void> {
  const cfg = { __proto__: null, ...config } as {
    deferFinalization?: boolean | undefined
    dryRun: boolean
    packageName?: string | undefined
  }
  const pkg = await readCargoPackage(cfg.packageName)
  logger.log(
    `Direct-publishing ${pkg.name}@${pkg.version}` +
      `${cfg.dryRun ? ' [dry-run]' : ''}`,
  )

  const alreadyPublished = await isAlreadyPublished(pkg.name, pkg.version)

  // README asset paths pinned to the release tag for the published `.crate` +
  // the GitHub release asset, restored after packaging.
  await withPinnedReadme(
    {
      expectedCommitSha: await currentHeadSha(),
      repository: pkg.repository,
      rootPath,
      version: pkg.version,
    },
    async pinned => {
      const crate = await packCrate(pkg.name, pkg.version, {
        allowDirty: pinned,
        locked: true,
      })
      if (!crate) {
        logger.fail(
          `Could not package ${pkg.name}@${pkg.version} before the direct publish.`,
        )
        process.exitCode = 1
        return
      }
      const localSha = crateSha256(crate)
      if (alreadyPublished) {
        const publishedSha = await fetchPublishedCrateChecksum(
          pkg.name,
          pkg.version,
        )
        if (publishedSha !== localSha) {
          logger.fail(
            `Published archive verification failed for ${pkg.name}@${pkg.version}. Saw ${publishedSha ?? 'no checksum'}; wanted ${localSha}.`,
          )
          process.exitCode = 1
          return
        }
        logger.success(
          `Verified the exact published archive for ${pkg.name}@${pkg.version}; resuming release finalization.`,
        )
        if (cfg.dryRun || cfg.deferFinalization) {
          return
        }
        const released = await finalizePublishedCrateRelease({
          archivePath: crate,
          name: pkg.name,
          sha256: localSha,
          version: pkg.version,
        })
        if (!released) {
          process.exitCode = 1
        }
        return
      }
      const args = ['publish', '--package', pkg.name, '--locked']
      if (pinned) {
        args.push('--allow-dirty')
      }
      if (cfg.dryRun) {
        args.push('--dry-run')
      }
      const code = await runInherit('cargo', args, rootPath, {
        MBX_REMOTE_URL: '',
      })
      if (code !== 0) {
        const publishedSha = await fetchPublishedCrateChecksum(
          pkg.name,
          pkg.version,
        )
        if (publishedSha !== localSha) {
          logger.fail(
            `cargo publish exited ${code}; crates.io does not confirm the exact archive.`,
          )
          process.exitCode = code
          return
        }
        logger.warn(
          `cargo publish exited ${code}, but crates.io confirms the exact archive; resuming release finalization.`,
        )
      }
      if (cfg.dryRun) {
        logger.success(
          `Dry-run complete for ${pkg.name}@${pkg.version}. Re-run without ` +
            '--dry-run to publish (PERMANENT).',
        )
        return
      }
      logger.success(
        `Published ${pkg.name}@${pkg.version} to crates.io directly.`,
      )
      if (cfg.deferFinalization) {
        return
      }
      // The tag + immutable release are the LAST markers: cut them only once
      // the version is actually resolvable in the crates.io index.
      const released = await finalizePublishedCrateRelease({
        archivePath: crate,
        name: pkg.name,
        sha256: localSha,
        version: pkg.version,
      })
      if (!released) {
        process.exitCode = 1
      }
    },
  )
}

export async function currentHeadSha(): Promise<string> {
  const result = await runCapture('git', ['rev-parse', 'HEAD'], rootPath)
  const sha = result.stdout.trim()
  if (result.code !== 0 || !/^[a-f\d]{40}$/iu.test(sha)) {
    throw new Error(
      `Could not identify the Cargo release commit. Saw ${sha || 'no SHA'}; wanted the full HEAD commit. Fix: restore the release checkout and retry.`,
    )
  }
  return sha.toLowerCase()
}
