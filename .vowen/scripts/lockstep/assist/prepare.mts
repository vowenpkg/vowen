import { loadSelectionManifest } from './manifest.mts'
import { gitIn } from '../git.mts'
import { readBlob } from './git.mts'
import { physicalPath, relativePath, within } from './paths.mts'
import type { WorkItem } from './contract.mts'
import type { Row } from '../schema.mts'

export interface PrepareConfig {
  repo: string
  row: string
  base?: string | undefined
  target?: string | undefined
  local?: string[] | undefined
  tests?: string[] | undefined
  upstreamPaths?: string[] | undefined
}

export function commit(root: string, ref: string): string {
  if (!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/u.test(ref)) {
    throw new Error('Use a full immutable commit SHA for --base and --target.')
  }
  return gitIn(root, ['rev-parse', '--verify', `${ref}^{commit}`]).trim()
}

function localAreas(row: Row): string[] {
  switch (row.kind) {
    case 'file-fork':
      return [row.local]
    case 'feature-parity':
      return [row.local_area]
    case 'spec-conformance':
      return [row.local_impl]
    default:
      return []
  }
}

function selectedRow(config: PrepareConfig) {
  const manifest = loadSelectionManifest(config.repo)
  const rows = manifest.rows.filter(row => row.id === config.row)
  if (rows.length !== 1 || !('upstream' in rows[0]!)) {
    throw new Error(
      'Select exactly one upstream-backed lockstep row with --row.',
    )
  }
  const row = rows[0]!
  if (!('upstream' in row)) {
    throw new Error('The selected row has no upstream mapping.')
  }
  const upstream = manifest.upstreams?.[row.upstream]
  if (!upstream) {
    throw new Error('The selected row has no declared submodule.')
  }
  const pins = manifest.rows.filter(
    candidate =>
      candidate.kind === 'version-pin' && candidate.upstream === row.upstream,
  )
  if (pins.length > 1) {
    throw new Error(
      'The upstream has multiple version-pin rows. Resolve the manifest ambiguity first.',
    )
  }
  const pin = pins[0]?.kind === 'version-pin' ? pins[0] : undefined
  return { __proto__: null, row, upstream, pin }
}

export function entriesAt(root: string, sha: string, areas: string[]) {
  const entries = gitIn(root, ['ls-tree', '-r', '-z', sha, '--', ...areas])
    .split('\0')
    .filter(Boolean)
  return entries
    .map(entry => {
      const { 0: metadata, 1: file } = entry.split('\t')
      if (!metadata?.startsWith('100') || !file) {
        throw new Error(
          'Evidence must contain regular tracked files, not links or nested submodules.',
        )
      }
      return {
        __proto__: null,
        path: relativePath(file),
        mode: metadata.startsWith('100755') ? 0o755 : 0o644,
      }
    })
    .toSorted((a, b) => (a.path < b.path ? -1 : Number(a.path > b.path)))
}

export function filesAt(root: string, sha: string, areas: string[]): string[] {
  return entriesAt(root, sha, areas).map(entry => entry.path)
}

function appendEvidence(
  input: WorkItem,
  root: string,
  sha: string,
  areas: string[],
  side: 'upstream' | 'local' | 'test',
): void {
  const files = filesAt(root, sha, areas)
  let used = input.evidence.reduce((sum, entry) => sum + entry.text.length, 0)
  for (let i = 0, { length } = files; i < length; i += 1) {
    if (i >= 48 || input.evidence.length >= 48 || used >= 128_000) {
      input.truncated = true
      break
    }
    const file = files[i]!
    const size = Number(
      gitIn(root, ['cat-file', '-s', `${sha}:${file}`]).trim(),
    )
    if (size === 0) {
      continue
    }
    if (size > 12_000 || used + size > 128_000) {
      input.truncated = true
      continue
    }
    const text = readBlob(root, sha, file)
    if (text.includes('\0')) {
      input.truncated = true
      continue
    }
    input.evidence.push({
      id: `e${input.evidence.length + 1}`,
      side,
      path: file,
      sha,
      startLine: 1,
      text,
    })
    used += text.length
  }
}

function testAreas(row: Row): string[] {
  if (row.kind === 'feature-parity' && row.test_area) {
    return [row.test_area]
  }
  return row.conformance_test ? [row.conformance_test] : []
}

function upstreamAreas(row: Row, cone: string[]): string[] {
  if (row.kind === 'file-fork') {
    return [row.upstream_path]
  }
  return row.kind === 'spec-conformance' && row.spec_path
    ? [row.spec_path]
    : cone
}

function normalizeArea(value: string): string {
  return relativePath(value.replace(/\/+$/u, ''))
}

function mappedAreas(
  config: PrepareConfig,
  selected: ReturnType<typeof selectedRow>,
) {
  const { row, pin } = selected
  const local = (config.local ?? localAreas(row)).map(normalizeArea)
  const tests = (config.tests ?? testAreas(row)).map(normalizeArea)
  if (!local.length || !tests.length) {
    throw new Error(
      'Declare local and test mappings on the selected lockstep row.',
    )
  }
  const sparseCone = (pin?.sparse_cone ?? []).map(normalizeArea)
  const areas = (config.upstreamPaths ?? upstreamAreas(row, sparseCone)).map(
    normalizeArea,
  )
  const materialization = pin?.materialization ?? 'full'
  if (!areas.length) {
    throw new Error(
      'Declare an upstream file mapping for the selected lockstep row.',
    )
  }
  if (
    materialization === 'sparse' &&
    areas.some(area => !within(area, sparseCone))
  ) {
    throw new Error(
      'Upstream evidence paths must stay inside the declared sparse cone.',
    )
  }
  const all = [...local, ...tests, ...areas]
  for (let i = 0, { length } = all; i < length; i += 1) {
    relativePath(all[i]!)
  }
  return { __proto__: null, areas, local, materialization, sparseCone, tests }
}

export function prepare(config: PrepareConfig): WorkItem {
  const selected = selectedRow(config)
  const { row, upstream, pin } = selected
  const upstreamRoot = physicalPath(config.repo, upstream.submodule)
  const base =
    config.base ?? (row.kind === 'file-fork' ? row.forked_at_sha : undefined)
  const target = config.target ?? pin?.pinned_sha
  if (!base || !target) {
    throw new Error(
      'Supply --base when the manifest has no previous commit, and declare the target pin. The current pin is not an inferred baseline.',
    )
  }
  const { areas, local, materialization, sparseCone, tests } = mappedAreas(
    config,
    selected,
  )
  const input: WorkItem = {
    version: 1,
    row: {
      id: row.id,
      kind: row.kind,
      materialization,
      upstream: row.upstream,
      baseSha: commit(upstreamRoot, base),
      targetSha: commit(upstreamRoot, target),
      localAreas: local,
      testAreas: tests,
      deviations: row.kind === 'file-fork' ? row.deviations : [],
      sparseCone,
    },
    evidence: [],
    truncated: false,
  }
  const localSha = gitIn(config.repo, ['rev-parse', 'HEAD']).trim()
  for (const area of [...local, ...tests]) {
    physicalPath(config.repo, area)
  }
  const dirty = gitIn(config.repo, [
    'status',
    '--porcelain',
    '--',
    ...local,
    ...tests,
  ])
  if (dirty) {
    throw new Error(
      'Commit the selected local and test areas before collecting immutable evidence.',
    )
  }
  appendEvidence(input, upstreamRoot, input.row.baseSha, areas, 'upstream')
  appendEvidence(input, upstreamRoot, input.row.targetSha, areas, 'upstream')
  appendEvidence(input, config.repo, localSha, local, 'local')
  appendEvidence(input, config.repo, localSha, tests, 'test')
  return input
}
