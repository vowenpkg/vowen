#!/usr/bin/env node
/**
 * @file Refresh GHCR digests for tags in
 *   `.vowen/scripts/setup/security/snapshots.json` with `--dry-run`,
 *   `--check`, and `--json` support.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import {
  REPO_ROOT,
  isMainModule,
  runMain,
} from '../../packages/check/codify/runtime.mts'
import type { ScriptMeta } from '../../packages/check/codify/runtime.mts'

export const DEFAULT_SNAPSHOTS_PATH =
  '.vowen/scripts/setup/security/snapshots.json'

export const scriptMeta: ScriptMeta = {
  describe:
    'Fetch latest GHCR digests for tags in .vowen/scripts/setup/security/snapshots.json',
  help: 'Usage: node scripts/setup/refresh-security-snapshots.mts [--dry-run] [--check] [--json]',
  json: 'native',
  intents: ['refresh security snapshots', 'update ghcr digests'],
  replaces: ['oras manifest fetch'],
}

export interface SnapshotPlatformEntry {
  archive?: string
  sha256?: string
  digest?: string
}

export interface SnapshotToolEntry {
  baseVersion?: string
  commit?: string
  tag?: string
  digest?: string
  platforms?: Record<string, SnapshotPlatformEntry>
  [key: string]: unknown
}

export interface SnapshotsFile {
  repository: string
  tools: Record<string, SnapshotToolEntry>
}

export function fetchGhcrDigestViaOras(
  repository: string,
  tag: string,
): { digest: string | null; error?: string } {
  const ref = `ghcr.io/${repository}:${tag}`
  const res = spawnSync(
    'oras',
    ['manifest', 'fetch', '--descriptor', ref],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  )
  if (res.error) {
    return { digest: null, error: res.error.message }
  }
  if (res.status === 0 && res.stdout) {
    try {
      const parsed = JSON.parse(res.stdout) as { digest?: string }
      if (typeof parsed.digest === 'string' && parsed.digest.startsWith('sha256:')) {
        return { digest: parsed.digest }
      }
      return { digest: null, error: 'oras returned no sha256 digest' }
    } catch (err) {
      return {
        digest: null,
        error: err instanceof Error ? err.message : 'invalid JSON from oras',
      }
    }
  }
  return {
    digest: null,
    error: res.stderr?.trim() || `oras exited with status ${res.status}`,
  }
}

export function fetchGhcrDigestViaGh(
  repository: string,
  tag: string,
): { digest: string | null; error?: string } {
  const [org, ...rest] = repository.split('/')
  if (!org || rest.length === 0) {
    return { digest: null, error: `Invalid GHCR repository: ${repository}` }
  }
  const pkg = encodeURIComponent(rest.join('/'))
  const endpoint = `/orgs/${org}/packages/container/${pkg}/versions`
  const res = spawnSync(
    'gh',
    ['api', endpoint, '--paginate'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  )
  if (res.error) {
    return { digest: null, error: res.error.message }
  }
  if (res.status !== 0 || !res.stdout) {
    return {
      digest: null,
      error: res.stderr?.trim() || `gh api exited with status ${res.status}`,
    }
  }
  try {
    const versions = JSON.parse(res.stdout) as Array<{
      name?: string
      metadata?: { container?: { tags?: string[] } }
    }>
    if (!Array.isArray(versions)) {
      return { digest: null, error: 'gh api returned non-array response' }
    }
    const match = versions.find((v) =>
      v.metadata?.container?.tags?.includes(tag),
    )
    if (match?.name && match.name.startsWith('sha256:')) {
      return { digest: match.name }
    }
    return { digest: null, error: `tag ${tag} not found in GHCR versions` }
  } catch (err) {
    return {
      digest: null,
      error: err instanceof Error ? err.message : 'invalid JSON from gh api',
    }
  }
}

export function fetchGhcrDigest(
  repository: string,
  tag: string,
): { digest: string | null; error?: string } {
  const orasRes = fetchGhcrDigestViaOras(repository, tag)
  if (orasRes.digest) {
    return orasRes
  }
  const ghRes = fetchGhcrDigestViaGh(repository, tag)
  if (ghRes.digest) {
    return ghRes
  }
  return {
    digest: null,
    error: [orasRes.error, ghRes.error].filter(Boolean).join('; ') || 'lookup failed',
  }
}

export function main(argv = process.argv.slice(2)): number {
  const dryRun = argv.includes('--dry-run')
  const checkMode = argv.includes('--check')
  const json = argv.includes('--json')
  const snapshotsPath = path.resolve(REPO_ROOT, DEFAULT_SNAPSHOTS_PATH)

  if (!existsSync(snapshotsPath)) {
    const msg = `Snapshots file not found: ${DEFAULT_SNAPSHOTS_PATH}`
    if (json) {
      console.log(JSON.stringify({ ok: false, error: msg }))
    } else {
      console.error(msg)
    }
    return 1
  }

  const raw = readFileSync(snapshotsPath, 'utf8')
  const data = JSON.parse(raw) as SnapshotsFile
  const updates: Array<{
    tool: string
    platform?: string
    tag: string
    digest: string
  }> = []
  const failures: Array<{
    tool: string
    platform?: string
    tag: string
    error: string
  }> = []

  if (!dryRun) {
    for (const [tool, entry] of Object.entries(data.tools ?? {})) {
      if (entry.platforms && Object.keys(entry.platforms).length > 0) {
        for (const [platform, platEntry] of Object.entries(entry.platforms)) {
          const tag =
            entry.tag ??
            (entry.baseVersion
              ? `${tool}-${entry.baseVersion}-${platform}`
              : `${tool}-${platform}`)
          const { digest, error } = fetchGhcrDigest(data.repository, tag)
          if (!digest) {
            failures.push({
              tool,
              platform,
              tag,
              error: error ?? 'lookup failed',
            })
            continue
          }
          const normalized = digest.startsWith('sha256:')
            ? digest.slice('sha256:'.length)
            : digest
          const current =
            platEntry.sha256 !== undefined ? platEntry.sha256 : platEntry.digest
          const matches =
            current === digest || current === normalized
          if (!matches) {
            updates.push({ tool, platform, tag, digest })
            if (!checkMode) {
              if (platEntry.sha256 !== undefined) {
                platEntry.sha256 = normalized
              } else {
                platEntry.digest = digest
              }
            }
          }
        }
      } else {
        const tag =
          entry.tag ??
          (entry.baseVersion ? `${tool}-${entry.baseVersion}` : undefined)
        if (!tag) {
          continue
        }
        const { digest, error } = fetchGhcrDigest(data.repository, tag)
        if (!digest) {
          failures.push({ tool, tag, error: error ?? 'lookup failed' })
          continue
        }
        if (digest !== entry.digest) {
          updates.push({ tool, tag, digest })
          if (!checkMode) {
            entry.digest = digest
          }
        }
      }
    }
  }

  if (checkMode) {
    const ok = updates.length === 0 && failures.length === 0
    if (json) {
      console.log(
        JSON.stringify({
          ok,
          check: true,
          staleCount: updates.length,
          failureCount: failures.length,
          updates,
          failures,
        }),
      )
    } else if (ok) {
      console.log('Security snapshots are current.')
    } else {
      if (updates.length > 0) {
        console.error(
          `Security snapshots have ${updates.length} stale digest(s).`,
        )
      }
      if (failures.length > 0) {
        console.error(
          `Security snapshots failed ${failures.length} GHCR lookup(s).`,
        )
      }
    }
    return ok ? 0 : 1
  }

  if (!dryRun && updates.length > 0) {
    writeFileSync(snapshotsPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  }

  const ok = dryRun || failures.length === 0
  if (json) {
    console.log(
      JSON.stringify({
        ok,
        dryRun,
        repository: data.repository,
        updatedCount: updates.length,
        failureCount: failures.length,
        updates,
        failures,
      }),
    )
  } else if (dryRun) {
    console.log(
      `DRY RUN: would check GHCR digests for ${Object.keys(data.tools ?? {}).length} tool(s) in ${data.repository}.`,
    )
  } else if (!ok) {
    console.error(
      `Failed ${failures.length} GHCR digest lookup(s); refreshed ${updates.length} digest(s).`,
    )
  } else {
    console.log(`Refreshed ${updates.length} security snapshot digest(s).`)
  }
  return ok ? 0 : 1
}

if (isMainModule(import.meta.url)) {
  runMain(main, scriptMeta)
}
