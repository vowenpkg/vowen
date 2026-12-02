/**
 * @file Pack preflight — the tarball-level hollow gate every `npm publish`
 *   stands behind. Packs the publish subject with `pnpm pack` and requires
 *   every declared payload file, positive `files` glob, and package identity
 *   present INSIDE the packed tarball before any
 *   stage/publish command runs. The disk-level hollow gate
 *   (findHollowPackages) covers platform packages' working trees only; this
 *   gate reads the packed bytes themselves, for every package, so a manifest
 *   that declares payload its build never produced can never stage or
 *   publish a hollow tarball. Callers invoke it INSIDE the same README-pin +
 *   manifest-prune brackets as the real publish, so the inspected bytes
 *   match the upload.
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import { safeDelete } from '../../fs/safe.mts'
import { normalizePath } from '../../paths/normalize.mts'

import { logger, runCapture } from '../shared.mts'
import { resolvePnpmCommand } from '../../process/pnpm-command.mts'
import {
  requiredPayloadFiles,
  requiredPayloadPatterns,
} from './workspace-plan.mts'
import { tarExecutable } from '../../archives/tar-executable.mts'
import { checkPackageBinEol } from './pack-bin-attributes.mts'

import type { WorkspaceManifestShape } from './workspace.mts'

export interface PackPreflightConfig {
  /**
   * The directory `pnpm pack` runs in — the publish subject's own directory
   * pnpm packs the cwd package and writes the tarball there.
   */
  dir: string
  manifest: WorkspaceManifestShape
  name: string
  version: string
  tarball?: string | undefined
}

/**
 * Pack the package at `config.dir` and require every declared payload file
 * (requiredPayloadFiles over `config.manifest`) inside the tarball. A `files`
 * entry naming a directory is satisfied by any contained file path (npm
 * tarballs carry file entries only, every one rooted at `package/`). The
 * preflight tarball exists only to be inspected and is deleted after the check.
 * A supplied release tarball stays in place for upload. Returns true when
 * every required entry is present; fails LOUD
 * (What / Where / Saw-vs-wanted / Fix) and returns false otherwise, so the
 * caller can refuse to run the publish command.
 */
export async function verifyPackedPayload(
  config: PackPreflightConfig,
): Promise<boolean> {
  const cfg = { __proto__: null, ...config } as PackPreflightConfig
  const { dir, manifest, name, version } = cfg
  const problems = await checkPackageBinEol(dir, manifest)
  if (problems.length > 0) {
    const shown = problems.map(value => JSON.stringify(value)).join(', ')
    logger.fail(
      `Pack preflight FAILED for ${name}@${version}.\n` +
        `  Where: Git eol attributes for package bin entries in ${dir}\n` +
        `  Saw vs wanted: ${shown} must resolve to eol=lf.\n` +
        `  Fix: add or correct the matching .gitattributes rule; pnpm checks ` +
        `CLI shebangs while packing Windows checkouts.`,
    )
    return false
  }
  const required = requiredPayloadFiles(manifest)
  const patterns = requiredPayloadPatterns(manifest)
  const tarballName = `${name.replace(/^@/, '').replace('/', '-')}-${version}.tgz`
  const tarballPath = cfg.tarball ?? path.join(dir, tarballName)
  // Ignoring scripts keeps the preflight pack byte-identical to the guarded
  // publish commands (which all pass --ignore-scripts): a prepack/postpack
  // lifecycle script must neither shape THIS tarball differently nor mutate
  // the tree the real pack reads afterwards. `pnpm pack` rejects the bare
  // --ignore-scripts flag; the --config form is its accepted spelling.
  const packCommand = resolvePnpmCommand([
    'pack',
    '--config.ignore-scripts=true',
  ])
  const packed = cfg.tarball
    ? { code: 0 }
    : await runCapture(packCommand.command, packCommand.args, dir)
  try {
    const tarballExists = existsSync(tarballPath)
    if (packed.code !== 0 || !tarballExists) {
      logger.fail(
        `Pack preflight FAILED for ${name}@${version}.\n` +
          `  Where: pnpm pack in ${dir}\n` +
          `  Saw vs wanted: exit ${packed.code}, tarball ` +
          `${tarballExists ? 'present' : 'absent'}; wanted exit 0 + ` +
          `${tarballName} to inspect before any upload.\n` +
          `  Fix: make \`pnpm pack\` succeed in that directory, then re-run.`,
      )
      return false
    }
    const listing = await runCapture(
      tarExecutable(),
      ['-tzf', tarballPath],
      dir,
    )
    if (listing.code !== 0) {
      logger.fail(
        `Pack preflight FAILED for ${name}@${version}.\n` +
          `  Where: listing ${tarballPath} (tar -tzf exited ${listing.code})\n` +
          `  Saw vs wanted: an unreadable tarball; wanted its entry list to ` +
          `check the declared payload.\n` +
          `  Fix: make \`pnpm pack\` produce a readable tarball, then re-run.`,
      )
      return false
    }
    // npm roots every tarball entry at `package/`. Normalize separators (a
    // Windows tar can list `\`-joined paths) before any '/'-sensitive match.
    const entries = listing.stdout
      .split(/\r?\n/)
      .map(line => normalizePath(line.trim()))
      .filter(entry => entry.length > 0)
    const packedManifest = await runCapture(
      tarExecutable(),
      ['-xOzf', tarballPath, 'package/package.json'],
      dir,
    )
    let packedIdentity: {
      name?: unknown | undefined
      version?: unknown | undefined
    } = {}
    try {
      packedIdentity = JSON.parse(
        packedManifest.stdout,
      ) as typeof packedIdentity
    } catch {
      // A missing or unreadable manifest fails the identity check below.
    }
    if (
      packedManifest.code !== 0 ||
      packedIdentity.name !== name ||
      packedIdentity.version !== version
    ) {
      logger.fail(
        `Pack preflight FAILED for ${name}@${version}.\n` +
          `  Where: ${tarballPath}\n` +
          `  Saw vs wanted: packed identity ${String(packedIdentity.name)}@${String(packedIdentity.version)}; wanted ${name}@${version}.\n` +
          `  Fix: pack the intended package and release version before upload.`,
      )
      return false
    }
    const missing = missingPackedPayload(entries, required, patterns)
    if (missing.length > 0) {
      logger.fail(
        `Pack preflight FAILED for ${name}@${version}: the packed tarball is hollow.\n` +
          `  Where: ${tarballPath}\n` +
          `  Saw vs wanted: missing ${missing.join(', ')}.\n` +
          `  Fix: run the build so the declared payload exists, then re-run. ` +
          `Nothing was uploaded.`,
      )
      return false
    }
    logger.log(
      `Pack preflight passed for ${name}@${version}: ${required.length} ` +
        `declared payload entr${required.length === 1 ? 'y' : 'ies'} present ` +
        `in ${tarballName}.`,
    )
    return true
  } finally {
    if (!cfg.tarball) {
      await safeDelete(tarballPath)
    }
  }
}

function missingPackedPayload(
  entries: readonly string[],
  required: readonly string[],
  patterns: readonly string[],
): string[] {
  const payloadEntries = entries
    .filter(entry => entry.startsWith('package/'))
    .map(entry => entry.slice('package/'.length))
  const missing = required.filter(rel => {
    const wanted = `package/${normalizePath(rel).replace(/^\/+/, '')}`
    return !entries.some(
      entry => entry === wanted || entry.startsWith(`${wanted}/`),
    )
  })
  for (let i = 0, { length } = patterns; i < length; i += 1) {
    const pattern = patterns[i]!
    const glob = normalizePath(pattern).replace(/^\/+/, '')
    if (!payloadEntries.some(entry => path.posix.matchesGlob(entry, glob))) {
      missing.push(pattern)
    }
  }
  return missing
}
