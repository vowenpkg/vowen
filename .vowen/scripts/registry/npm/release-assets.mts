import crypto from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { resolveReleaseSubject } from '../../release/subject.mts'
import { writeThroughMirrorLock } from '../../fs/mirror-lock.mts'
import { logger, rootPath, runCapture } from '../shared.mts'
import { withPrunedPackManifest } from './pack-manifest.mts'
import { readManifest } from './workspace.mts'
import { checkPackageBinEol } from './pack-bin-attributes.mts'

export async function packNpmReleaseAssets(pkg: {
  name: string
  version: string
}): Promise<string[]> {
  const subject = resolveReleaseSubject(rootPath)
  const manifest = readManifest(subject.manifestPath)
  if (!manifest) {
    logger.warn('Release assets skipped: package.json is unreadable.')
    return []
  }
  const problems = await checkPackageBinEol(subject.dir, manifest)
  if (problems.length > 0) {
    const shown = problems.map(value => JSON.stringify(value)).join(', ')
    logger.warn(
      `Release assets skipped: package bin entries must resolve to ` +
        `eol=lf in .gitattributes (${shown}).`,
    )
    return []
  }
  // Prune repo-only lifecycle scripts for this pack too — the release-asset
  // tarball must stay installable, same as the registry-bound packs.
  const packed = await withPrunedPackManifest(subject.dir, () =>
    runCapture('pnpm', ['pack'], rootPath),
  )
  const tarballName = `${pkg.name.replace(/^@/, '').replace('/', '-')}-${pkg.version}.tgz`
  // pnpm pack writes into the publish subject's directory when
  // publishConfig.directory redirects the publish; for a plain repo packDir
  // IS the root.
  const tarballPath = path.join(subject.packDir, tarballName)
  if (packed.code !== 0 || !existsSync(tarballPath)) {
    logger.warn(`pnpm pack failed (${packed.code}); releasing without assets.`)
    return []
  }
  const bytes = readFileSync(tarballPath)
  const sha1 = crypto.createHash('sha1').update(bytes).digest('hex')
  const sha512 = crypto.createHash('sha512').update(bytes).digest('base64')
  const checksumsPath = path.join(rootPath, 'checksums.txt')
  writeThroughMirrorLock(
    checksumsPath,
    `sha1: ${sha1}  ${tarballName}\nsha512-base64: ${sha512}  ${tarballName}\n`,
  )
  logger.log(`Tarball sha1 ${sha1} (compare with the npm staged shasum).`)
  return [tarballPath, checksumsPath]
}
