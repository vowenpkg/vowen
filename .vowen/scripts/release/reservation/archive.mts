import { mkdtempSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { strictDeleteSync } from '../../fs/strict.mts'
import { normalizePath } from '../../paths/normalize.mts'

import {
  inspectPackedTarball,
  readPackEntryBytes,
} from '../../pack/inspect.mts'
import type { PackInspection } from '../../pack/inspect.mts'
import { classifyPackStructure } from '../../pack/structure.mts'
import {
  readReservationManifest,
  rejectReservationEvidence,
} from './provenance.mts'
import type { ReservationRequest } from './provenance.mts'

export const RESERVATION_ASSET_MAX_BYTES = 32 * 1024 * 1024
export const RESERVATION_METADATA_MAX_BYTES = 1024 * 1024

function verifyReservationArchivePaths(inspection: PackInspection): void {
  if (classifyPackStructure(inspection.listing).length > 0) {
    rejectReservationEvidence('an invalid package archive')
  }
  const paths = new Map<string, string>()
  for (const entry of inspection.listing) {
    const entryPath = normalizePath(entry.rawPath)
    const canonical = entry.mode.startsWith('d')
      ? entryPath.replace(/\/$/u, '')
      : entryPath
    if (
      entryPath !== entry.rawPath ||
      !entryPath.startsWith('package/') ||
      /[\u0000-\u001f\u007f]/u.test(entryPath) ||
      paths.has(canonical)
    ) {
      rejectReservationEvidence('an unsafe or conflicting archive path')
    }
    paths.set(canonical, entry.mode)
  }
  verifyReservationArchiveParents(paths)
  for (const entryPath of ['package/package.json', 'package/CHANGELOG.md']) {
    if (!paths.get(entryPath)?.startsWith('-')) {
      rejectReservationEvidence('missing regular archive metadata')
    }
  }
}

function verifyReservationArchiveParents(
  paths: ReadonlyMap<string, string>,
): void {
  for (const entryPath of paths.keys()) {
    let parent = path.posix.dirname(entryPath)
    while (parent !== '.' && parent !== 'package') {
      if (paths.has(parent) && !paths.get(parent)!.startsWith('d')) {
        rejectReservationEvidence('an archive file used as a directory')
      }
      parent = path.posix.dirname(parent)
    }
  }
}

export function inspectReservationArchive(
  bytes: Uint8Array,
  request: ReservationRequest,
  changelog: Buffer,
): void {
  if (bytes.length > RESERVATION_ASSET_MAX_BYTES) {
    rejectReservationEvidence('an oversized package archive')
  }
  const directory = mkdtempSync(
    path.join(os.tmpdir(), 'reservation-provenance-'),
  )
  try {
    const tarball = path.join(directory, 'release.tgz')
    writeFileSync(tarball, bytes)
    const inspection = inspectPackedTarball(tarball)
    if (!inspection) {
      rejectReservationEvidence('an invalid package archive')
    }
    verifyReservationArchivePaths(inspection)
    const manifestBytes = readPackEntryBytes(tarball, 'package/package.json', {
      maxBytes: RESERVATION_METADATA_MAX_BYTES,
    })
    const packedChangelog = readPackEntryBytes(
      tarball,
      'package/CHANGELOG.md',
      { maxBytes: RESERVATION_METADATA_MAX_BYTES },
    )
    if (!manifestBytes || !packedChangelog?.equals(changelog)) {
      rejectReservationEvidence('unmatched packed reservation metadata')
    }
    const manifest = readReservationManifest(
      new TextDecoder('utf-8', { fatal: true }).decode(manifestBytes),
    )
    if (
      manifest['name'] !== request.name ||
      manifest['version'] !== request.version
    ) {
      rejectReservationEvidence('unmatched packed package identity or version')
    }
  } finally {
    strictDeleteSync(directory, { base: os.tmpdir() })
  }
}
