import { isDeepStrictEqual } from 'node:util'
import { parseDocument } from 'yaml'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { verifyNpmScanSourceBinding } from '../../registry/npm/remote-scan-receipt.mts'
import type { AttestedGitSource } from '../../registry/npm/provenance.mts'
import { isReservationSha, reservationRecord } from './attestation.mts'

export interface ReservationEvidence {
  attestedCommit: string
  releaseCommit: string
  assetSha512: string
  invocation: string
  tag: string
}

export type ReservationResult =
  | { kind: 'verified'; evidence: ReservationEvidence }
  | { kind: 'rejected'; detail: string }

export interface ReservationRequest {
  name: string
  version: string
  source: AttestedGitSource
  tag: { tag: string; commit: string }
}

export type ReservationVerifier = (
  request: ReservationRequest,
) => Promise<ReservationResult>

export interface ReservationTreeEntry {
  mode: string
  path: string
  sha: string
  type: string
}

export function rejectReservationEvidence(saw: string): never {
  throw new Error(
    'Reservation provenance is unverified. Where: immutable release evidence. Saw ' +
      saw +
      '; wanted complete source and artifact equivalence. Fix: inspect the release evidence and restore unavailable reads.',
  )
}

export function readReservationManifest(text: string): Record<string, unknown> {
  const document = parseDocument(text, { schema: 'json', uniqueKeys: true })
  if (document.errors.length > 0) {
    rejectReservationEvidence('invalid or duplicate manifest keys')
  }
  const value: unknown = JSON.parse(text)
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    rejectReservationEvidence('a non-object manifest')
  }
  return value as Record<string, unknown>
}

export function verifyReservationManifests(
  parentText: string,
  childText: string,
  name: string,
  version: string,
): void {
  const parent = readReservationManifest(parentText)
  const child = readReservationManifest(childText)
  if (
    parent['name'] !== name ||
    child['name'] !== name ||
    typeof parent['version'] !== 'string' ||
    parent['version'] === version ||
    child['version'] !== version ||
    parent['private'] === true ||
    reservationRecord(parent['publishConfig'])['directory'] !== undefined
  ) {
    rejectReservationEvidence('unmatched root package identity or version')
  }
  delete parent['version']
  delete child['version']
  if (!isDeepStrictEqual(parent, child)) {
    rejectReservationEvidence('manifest changes beyond the version')
  }
}

export function verifyReservationCommit(
  value: unknown,
  parent: string,
  child: string,
): string {
  const commit = reservationRecord(value)
  const parents = commit['parents']
  const treeSha = reservationRecord(
    reservationRecord(commit['commit'])['tree'],
  )['sha']
  if (
    !isReservationSha(parent) ||
    !isReservationSha(child) ||
    parent === child ||
    !Array.isArray(parents) ||
    parents.length !== 1 ||
    reservationRecord(parents[0])['sha'] !== parent ||
    !isReservationSha(treeSha)
  ) {
    rejectReservationEvidence('a release without an exact attested parent')
  }
  verifyNpmScanSourceBinding(value, { head_sha: parent }, { sourceSha: child })
  return treeSha
}

export function readReservationTree(
  value: unknown,
  expectedSha: string,
): Map<string, ReservationTreeEntry> {
  const root = reservationRecord(value)
  const entries = root['tree']
  if (
    root['sha'] !== expectedSha ||
    root['truncated'] !== false ||
    !Array.isArray(entries)
  ) {
    rejectReservationEvidence('an incomplete root tree')
  }
  const tree = new Map<string, ReservationTreeEntry>()
  for (const entryValue of entries) {
    const entry = reservationRecord(entryValue)
    const entryPath = entry['path']
    const mode = entry['mode']
    const type = entry['type']
    const sha = entry['sha']
    if (
      typeof entryPath !== 'string' ||
      entryPath.length === 0 ||
      normalizePath(entryPath) !== entryPath ||
      normalizePath(entryPath).includes('/') ||
      entryPath === '.' ||
      entryPath === '..' ||
      tree.has(entryPath) ||
      typeof mode !== 'string' ||
      typeof type !== 'string' ||
      !isReservationSha(sha)
    ) {
      rejectReservationEvidence('an ambiguous root tree entry')
    }
    tree.set(entryPath, { mode, path: entryPath, sha, type })
  }
  return tree
}

export function verifyReservationTrees(
  parent: ReadonlyMap<string, ReservationTreeEntry>,
  child: ReadonlyMap<string, ReservationTreeEntry>,
): void {
  if (parent.size !== child.size) {
    rejectReservationEvidence('added or removed root paths')
  }
  for (const [entryPath, before] of parent) {
    const after = child.get(entryPath)
    if (!after || after.mode !== before.mode || after.type !== before.type) {
      rejectReservationEvidence('a removed path or changed file type or mode')
    }
    if (entryPath === 'CHANGELOG.md' || entryPath === 'package.json') {
      if (before.mode !== '100644' || before.type !== 'blob') {
        rejectReservationEvidence('nonregular reservation metadata')
      }
    } else if (after.sha !== before.sha) {
      rejectReservationEvidence('source changes beyond reservation metadata')
    }
  }
  if (!parent.has('package.json') || !parent.has('CHANGELOG.md')) {
    rejectReservationEvidence('missing reservation metadata')
  }
}

export function formatReservationEvidence(
  evidence: ReservationEvidence,
  historicalTags: ReadonlyArray<{ tag: string; commit: string }> = [],
): string {
  return (
    'verified reservation source equivalence; tag ' +
    evidence.tag +
    ' -> ' +
    evidence.releaseCommit +
    '; npm attested source ' +
    evidence.attestedCommit +
    (historicalTags.length
      ? '; other tags: ' +
        historicalTags
          .map(entry => entry.tag + ' -> ' + entry.commit)
          .join(', ')
      : '')
  )
}
