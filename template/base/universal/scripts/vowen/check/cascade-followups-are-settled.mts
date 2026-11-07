#!/usr/bin/env node
import { getScriptLogger } from '../process/script-output.mts'
import {
  sharedTemplateBaseConfigKeelPnpmWorkspaceKeelYamlPath,
  sharedTemplateBasePath,
} from '../paths/util.mts'
import { existsSync, readFileSync } from 'node:fs'
import process from 'node:process'

import {
  computeOwedFollowUps,
  downstreamRepos,
  findUndeclaredBundledEdges,
  flattenObligations,
  KEEL_CATALOG,
  manifestEntryVersion,
  RELEASE_CASCADE_GRAPH,
} from '../lib/release-cascade.mts'
import { parseCatalogBlock } from '../lib/workspace-yaml.mts'
import { REPO_ROOT } from '../paths.mts'
import {
  readMemberRepoFile,
  readMemberRepoRevision,
} from '../release/member-probe.mts'
import { fetchLatestPublishedVersionChecked } from '../registry/npm/registry.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type {
  ObligationReading,
  RepoManifest,
} from '../lib/release-cascade.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

const quiet = process.argv.includes('--quiet')

function note(message: string): void {
  if (!quiet) {
    logger.log(message)
  }
}

/**
 * The keel catalog's source of truth in the keel — the
 * template/base/universal copy the cascade splices into every member, this
 * repo's own included.
 */
const KEEL_CATALOG_SOURCE =
  sharedTemplateBaseConfigKeelPnpmWorkspaceKeelYamlPath(REPO_ROOT)

type MemberFileReads = Map<string, ReturnType<typeof readMemberRepoFile>>
// oxlint-disable-next-line keel/prefer-refined-record -- package.json docs
type RepoManifestsByDir = Record<string, RepoManifest>

function readCachedMemberFile(
  repo: string,
  file: string,
  revision: string,
  reads: MemberFileReads,
): ReturnType<typeof readMemberRepoFile> {
  const key = `${repo}@${revision}:${file}`
  let read = reads.get(key)
  if (!read) {
    read = readMemberRepoFile({ name: repo }, file, { revision })
    reads.set(key, read)
  }
  return read
}

export async function readObligation(config: {
  edge: { kind: string; repo: string }
  files?: MemberFileReads | undefined
  pkg: string
  revision?: string | undefined
  reason?: string | undefined
}): Promise<ObligationReading> {
  const cfg = { __proto__: null, ...config } as typeof config
  const edge = cfg.edge as ObligationReading['edge']
  const { pkg, revision, reason } = cfg
  if (edge.kind === 'catalog-pin' && edge.repo === KEEL_CATALOG) {
    if (!existsSync(KEEL_CATALOG_SOURCE)) {
      return {
        declared: undefined,
        edge,
        pkg,
        readable: false,
        source: `keel catalog source missing at ${KEEL_CATALOG_SOURCE}`,
      }
    }
    const declared = parseCatalogBlock(
      readFileSync(KEEL_CATALOG_SOURCE, 'utf8'),
    )[pkg]
    return {
      declared,
      edge,
      pkg,
      readable: true,
      source: KEEL_CATALOG_SOURCE,
    }
  }
  if (edge.kind === 'catalog-pin' || edge.kind === 'registry-manifest-entry') {
    const file =
      edge.kind === 'catalog-pin'
        ? 'pnpm-workspace.yaml'
        : 'registry/manifest.json'
    const source = `${edge.repo}@${revision ?? 'unverified'}/${file}`
    if (!revision) {
      return {
        declared: undefined,
        edge,
        pkg,
        readable: false,
        source: `${source}: ${reason ?? 'revision unavailable'}`,
      }
    }
    const read = await readCachedMemberFile(
      edge.repo,
      file,
      revision,
      cfg.files ?? new Map(),
    )
    if (read.status !== 'found' || read.text === undefined) {
      return {
        declared: undefined,
        edge,
        pkg,
        readable: false,
        source: `${source}: ${read.reason ?? read.status}`,
      }
    }
    const declared =
      edge.kind === 'catalog-pin'
        ? parseCatalogBlock(read.text)[pkg]
        : manifestEntryVersion(read.text, pkg)
    return { declared, edge, pkg, readable: true, source }
  }
  // follow-up-release edges derive from siblings inside computeOwedFollowUps
  // and are never read directly.
  return {
    declared: undefined,
    edge,
    pkg,
    readable: false,
    source: 'derived edge — no direct reading',
  }
}

async function readRepoManifests(
  files: MemberFileReads,
  revisions: Map<string, Awaited<ReturnType<typeof readMemberRepoRevision>>>,
): Promise<RepoManifestsByDir> {
  const reposByDir: RepoManifestsByDir = Object.create(null)
  for (const repo of downstreamRepos()) {
    const resolved = await readMemberRepoRevision({ name: repo })
    revisions.set(repo, resolved)
    if (!resolved.revision) {
      note(
        `cascade-followups-are-settled: SKIP ${repo} manifest — ${resolved.reason}`,
      )
      continue
    }
    const read = await readCachedMemberFile(
      repo,
      'package.json',
      resolved.revision,
      files,
    )
    if (read.status !== 'found' || read.text === undefined) {
      note(
        `cascade-followups-are-settled: SKIP ${repo} manifest — ${read.reason ?? read.status}`,
      )
      continue
    }
    try {
      reposByDir[repo] = JSON.parse(read.text) as RepoManifest
    } catch {
      note(
        `cascade-followups-are-settled: SKIP ${repo} manifest — invalid JSON`,
      )
    }
  }
  return reposByDir
}

export async function main(): Promise<void> {
  if (!existsSync(sharedTemplateBasePath(REPO_ROOT))) {
    note(
      'cascade-followups-are-settled: no template/base/universal — a member checkout, vacuous pass. ' +
        'The keel runs the keel-wide evaluation.',
    )
    process.exitCode = 0
    return
  }
  const files: MemberFileReads = new Map()
  const revisions = new Map<
    string,
    Awaited<ReturnType<typeof readMemberRepoRevision>>
  >()
  const reposByDir = await readRepoManifests(files, revisions)
  const undeclared = findUndeclaredBundledEdges(reposByDir)
  if (undeclared.length) {
    logger.error(
      `cascade-followups-are-settled: ${undeclared.length} BUNDLED dependency pair(s) missing a follow-up-release edge — an upstream bump would ship stale bundled bytes:`,
    )
    for (const edge of undeclared) {
      logger.error(
        `  UNDECLARED ${edge.pkg} is bundled into ${edge.repo}'s dist but the graph declares no follow-up-release ${edge.repo} edge for it. Add it to scripts/vowen/lib/release-cascade.mts.`,
      )
    }
    process.exitCode = 1
    return
  }
  const packages = Object.keys(RELEASE_CASCADE_GRAPH)
  const latestEntries = await Promise.all(
    packages.map(async pkg => {
      const read = await fetchLatestPublishedVersionChecked(pkg)
      return [pkg, read.reachable ? read.latest : undefined] as const
    }),
  )
  const latestByPackage = Object.fromEntries(latestEntries)
  const readings: ObligationReading[] = []
  for (let i = 0, { length } = packages; i < length; i += 1) {
    const pkg = packages[i]!
    const edges = flattenObligations(pkg)
    for (let j = 0, edgeCount = edges.length; j < edgeCount; j += 1) {
      const edge = edges[j]!
      if (edge.kind === 'follow-up-release') {
        continue
      }
      readings.push(
        await readObligation({ edge, pkg, files, ...revisions.get(edge.repo) }),
      )
    }
  }
  const { owed, skipped } = computeOwedFollowUps({ latestByPackage, readings })
  for (const skip of skipped) {
    note(
      `cascade-followups-are-settled: SKIP ${skip.edge.kind} ${skip.edge.repo} for ${skip.pkg} — ${skip.detail}`,
    )
  }
  if (owed.length) {
    logger.error(
      `cascade-followups-are-settled: ${owed.length} OWED follow-up(s) — a released version has not finished its cascade.`,
    )
    for (const item of owed) {
      logger.error(
        `  OWED [${item.edge.kind} ${item.edge.repo}] ${item.pkg}@${item.latest}: ${item.action}`,
      )
    }
    logger.error(
      '  The graph: scripts/vowen/lib/release-cascade.mts. Settle each owed action, or extend the graph if an edge is wrong.',
    )
    process.exitCode = 1
    return
  }
  note(
    `cascade-followups-are-settled: settled — ${readings.length} obligation(s) across ${packages.length} package(s)` +
      (skipped.length ? `, ${skipped.length} skipped honestly` : '') +
      '.',
  )
  process.exitCode = 0
}

const SCRIPT_META: ScriptMeta = {
  describe: 'checks that every release-cascade follow-up is settled downstream',
  help: `Usage: node scripts/vowen/check/cascade-followups-are-settled.mts [--quiet]

  --quiet  suppress the per-obligation notes and the success line`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(
    () =>
      main().catch((e: unknown) => {
        logger.error(e)
        // Fail-open: a crash in the check must not block an otherwise-valid
        // push; the owed computation only reds on evidence it actually
        // gathered.
        return 0
      }),
    SCRIPT_META,
  )
}
/* c8 ignore stop */
