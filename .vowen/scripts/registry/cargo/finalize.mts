import { existsSync } from 'node:fs'

import { fetchPublishedCrateChecksum } from './registry.mts'
import { cratePath, crateSha256, readCargoPackage } from './shared.mts'
import { finalizePublishedCrateRelease } from './crate.mts'

export async function runFinalize(config: {
  packageName?: string | undefined
}): Promise<void> {
  const pkg = await readCargoPackage(config.packageName)
  const archivePath = cratePath(pkg.name, pkg.version)
  if (!existsSync(archivePath)) {
    throw new Error(
      `Cargo finalization archive is missing. Where: ${archivePath}. Saw no retained upload artifact; wanted the exact .crate from the publish run. Fix: restore the archive from that run and retry --finalize.`,
    )
  }
  const archiveSha256 = crateSha256(archivePath)
  const publishedSha256 = await fetchPublishedCrateChecksum(
    pkg.name,
    pkg.version,
  )
  if (!publishedSha256 || publishedSha256 !== archiveSha256) {
    throw new Error(
      `Cargo finalization archive does not match crates.io. Where: ${pkg.name}@${pkg.version}. Saw ${publishedSha256 ?? 'no published checksum'}; wanted ${archiveSha256}. Fix: restore the exact uploaded archive and retry --finalize.`,
    )
  }
  const released = await finalizePublishedCrateRelease({
    archivePath,
    name: pkg.name,
    sha256: archiveSha256,
    version: pkg.version,
  })
  if (!released) {
    process.exitCode = 1
  }
}
