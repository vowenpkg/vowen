import { fetchOpenCodeCandidate } from './opencode/metadata.mts'
import { GITHUB_RELEASES_TIMEOUT_MS } from './github.mts'
import { isObject } from '@fleet/lib-stable/objects/predicates'
import { mkdtempSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { safeDeleteSync } from '@fleet/lib-stable/fs/safe'
import { fetchGitHub } from '@fleet/lib-stable/github/request'
// oxlint-disable-next-line keel/prefer-async-spawn -- bounded metadata audit
import { spawnSync } from '@fleet/lib-stable/process/spawn/child'
import { nativeClientCandidate } from './native-client.mts'
import type { NativeCandidate, NativeClientTool } from './native-client.mts'

const SIGNING_FINGERPRINT = '31DDDE24DDFAB679F42D7BD2BAA929FF1A7ECACE'

export function verifyClaudeNativeManifest(version: string): unknown {
  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error('Invalid Claude release version')
  }
  const directory = mkdtempSync(
    path.join(os.tmpdir(), 'claude-native-manifest-'),
  )
  try {
    for (const [name, source] of [
      [
        'manifest.json',
        `https://downloads.claude.ai/claude-code-releases/${version}/manifest.json`,
      ],
      [
        'manifest.json.sig',
        `https://downloads.claude.ai/claude-code-releases/${version}/manifest.json.sig`,
      ],
      ['release.asc', 'https://downloads.claude.ai/keys/claude-code.asc'],
    ]) {
      const result = spawnSync(
        'curl',
        [
          '--fail',
          '--silent',
          '--show-error',
          '--proto',
          '=https',
          '--max-time',
          '30',
          source!,
          '-o',
          path.join(directory, name!),
        ],
        { stdio: 'pipe', timeout: 35_000 },
      )
      if (result.status !== 0) {
        throw new Error('Claude signed metadata download failed')
      }
    }
    const imported = spawnSync(
      'gpg',
      [
        '--homedir',
        directory,
        '--batch',
        '--import',
        path.join(directory, 'release.asc'),
      ],
      { stdio: 'pipe', timeout: 10_000 },
    )
    if (imported.status !== 0) {
      throw new Error('Claude release signing key import failed; install gpg')
    }
    const verified = spawnSync(
      'gpg',
      [
        '--homedir',
        directory,
        '--batch',
        '--no-auto-key-retrieve',
        '--status-fd',
        '1',
        '--verify',
        path.join(directory, 'manifest.json.sig'),
        path.join(directory, 'manifest.json'),
      ],
      { stdio: 'pipe', timeout: 10_000 },
    )
    if (
      verified.status !== 0 ||
      !verified.stdout.includes(`[GNUPG:] VALIDSIG ${SIGNING_FINGERPRINT} `)
    ) {
      throw new Error(
        'Claude manifest signature does not match the pinned publisher key',
      )
    }
    const manifest: unknown = JSON.parse(
      readFileSync(path.join(directory, 'manifest.json'), 'utf8'),
    )
    if (!isObject(manifest) || manifest['version'] !== version) {
      throw new Error('Claude manifest version mismatch')
    }
    return manifest
  } finally {
    safeDeleteSync(directory)
  }
}

export async function fetchNativeClientCandidate(
  repository: NativeClientTool['repository'],
  cutoff: number,
): Promise<NativeCandidate | undefined> {
  if (repository === 'opencode') {
    return fetchOpenCodeCandidate()
  }
  const releases = await fetchGitHub<unknown>(
    'https://api.github.com/repos/anthropics/claude-code/releases?per_page=100',
    {
      headers: { 'User-Agent': 'keel-update-external-tools' },
      timeout: GITHUB_RELEASES_TIMEOUT_MS,
    },
  )
  if (!Array.isArray(releases)) {
    throw new Error('Claude release metadata unavailable')
  }
  const release = releases.find(
    (item: unknown) =>
      isObject(item) &&
      typeof item['tag_name'] === 'string' &&
      typeof item['published_at'] === 'string' &&
      item['draft'] === false &&
      item['prerelease'] === false &&
      /^v\d+\.\d+\.\d+$/.test(item['tag_name']) &&
      Date.parse(item['published_at']) <= cutoff,
  )
  if (!isObject(release) || typeof release['tag_name'] !== 'string') {
    return undefined
  }
  return nativeClientCandidate(
    repository,
    verifyClaudeNativeManifest(release['tag_name'].slice(1)),
  )
}
