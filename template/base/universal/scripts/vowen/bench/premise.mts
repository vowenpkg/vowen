import { fileURLToPath } from 'node:url'

import { getDefaultLogger } from '@fleet/lib-stable/logger/default'
const logger = getDefaultLogger()

/**
 * Premise check: count how often a repeated-work pattern occurs in real
 * dependency data BEFORE benchmarking an optimization for it. A component
 * win on a pattern that never repeats is overhead with a nice percentage
 * attached — see `docs/vowen/perf/practices.md` ("Choose what to measure").
 *
 * Node scripts/vowen/bench/premise.mts <lockfile> [more.lockfiles…]
 *
 * Counts, per file:
 *
 * - Store-entry repeats: packages keyed by the same tarball integrity, so one
 *   install would read and verify that store entry once per placement.
 * - Spec-ask repeats: edges asking for the same (name, specifier), so one install
 *   would read, parse and pick the same manifest more than once.
 *
 * Understands JSON lockfiles with a `packages` map and per-entry
 * dependency groups (npm `package-lock.json` v2/v3, vlt-lock.json,
 * upm.lock) plus root/workspace dependency maps. YAML lockfiles are not
 * covered yet.
 *
 * Print-only evidence, not a gate: run it before writing the benchmark,
 * and put the numbers in the review description.
 */

export type Counts = { distinct: number; total: number; repeats: number }

/**
 * One parsed lockfile: `placements` maps a placement key to the store
 * integrity placed there; `asks` lists one (name, specifier) pair per
 * dependency edge.
 */
export type PremiseInputs = {
  placements: Map<string, string>
  asks: Array<{ name: string; spec: string }>
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const stringMap = (value: unknown): Record<string, unknown> | undefined =>
  isRecord(value) ? value : undefined

/**
 * Read the dependency groups of one parsed lockfile entry. The groups
 * hold `string` specifiers in every supported format; anything else is
 * skipped rather than trusted.
 */
function* depAsks(
  entry: unknown,
  includeDev = false,
): Generator<{ name: string; spec: string }> {
  if (!isRecord(entry)) {
    return
  }
  const groups: Record<string, unknown> = {
    dependencies: entry['dependencies'],
    optionalDependencies: entry['optionalDependencies'],
    peerDependencies: entry['peerDependencies'],
    // A dependency package does not install its own devDependencies,
    // so those count only where the developer wrote them: the root
    // manifest entries (npm's "" key, upm root, workspaces).
    devDependencies: includeDev ? entry['devDependencies'] : undefined,
  }
  for (const key of [
    'dependencies',
    'optionalDependencies',
    'peerDependencies',
    'devDependencies',
  ]) {
    const specs = stringMap(groups[key])
    if (!specs) {
      continue
    }
    for (const [name, spec] of Object.entries(specs)) {
      if (typeof spec === 'string') {
        yield { name, spec }
      }
    }
  }
}

/**
 * The vlt-lock.json shape: node value is `[ref, name, integrity,
 * resolved?]`; edge id is `"<ref> <name>"` and the value is
 * `"<type> <specifier> [target]"` — the manifest ask per edge is the
 * (name, specifier) pair.
 */
function vltInputs(
  nodes: Record<string, unknown>,
  edges: Record<string, unknown>,
): PremiseInputs {
  const placements = new Map<string, string>()
  const asks: Array<{ name: string; spec: string }> = []
  for (const [nodeId, node] of Object.entries(nodes)) {
    if (!Array.isArray(node)) {
      continue
    }
    const integrity = node[2]
    if (typeof integrity === 'string' && integrity !== '') {
      placements.set(nodeId, integrity)
    }
  }
  for (const [id, value] of Object.entries(edges)) {
    if (typeof value !== 'string') {
      continue
    }
    const name = id.includes(' ') ? id.slice(id.indexOf(' ') + 1) : id
    const spec = value.split(' ')[1] ?? ''
    asks.push({ name, spec })
  }
  return { placements, asks }
}

/**
 * Parse one lockfile document. Understands the `packages`-map shape
 * (npm `package-lock.json` v2/v3, upm.lock) and the vlt-lock.json
 * `nodes`/`edges` shape; unknown shapes parse to empty inputs so a
 * caller reports zeros instead of guessing.
 */
export function premiseInputs(text: string): PremiseInputs {
  let root: Record<string, unknown>
  try {
    root = JSON.parse(text) as Record<string, unknown>
  } catch {
    // yarn.lock and pnpm-lock.yaml are YAML: a text lockfile reaching
    // here is a format this tool cannot count. Name the formats it
    // does count instead of letting JSON.parse speak for us.
    throw new Error(
      'unrecognized lockfile shape: expected npm package-lock.json (v2/v3), vlt-lock.json or upm.lock; YAML lockfiles are not supported',
    )
  }
  // Keyed by placement id (not integrity) so the COUNT of duplicate
  // integrities survives; repeatCount does the dedup later.
  const placements = new Map<string, string>()
  const asks: Array<{ name: string; spec: string }> = []
  const nodes = stringMap(root['nodes'])
  const edges = stringMap(root['edges'])
  if (nodes && edges) {
    return vltInputs(nodes, edges)
  }
  const packages = stringMap(root['packages'])
  for (const [packageKey, entry] of Object.entries(packages ?? {})) {
    if (!isRecord(entry)) {
      continue
    }
    const integrity = entry['integrity']
    if (typeof integrity === 'string' && integrity !== '') {
      placements.set(packageKey, integrity)
    }
    // npm package-lock v3 puts the ROOT manifest at the "" key; its
    // devDependencies are real asks.
    for (const ask of depAsks(entry, packageKey === '')) {
      asks.push(ask)
    }
  }
  for (const source of [
    root['root'],
    ...Object.values(stringMap(root['workspaces']) ?? {}),
  ]) {
    for (const ask of depAsks(source, true)) {
      asks.push(ask)
    }
  }
  return { placements, asks }
}

const pct = (part: number, total: number): number =>
  total === 0 ? 0 : (part / total) * 100

/**
 * Count duplicate values in an iterable of strings.
 */
export function repeatCount(values: Iterable<string>): Counts {
  const seen = new Map<string, number>()
  for (const value of values) {
    seen.set(value, (seen.get(value) ?? 0) + 1)
  }
  let repeats = 0
  for (const count of seen.values()) {
    if (count > 1) {
      repeats += count - 1
    }
  }
  return { distinct: seen.size, total: repeats + seen.size, repeats }
}

/**
 * Aggregate repeated asks across one lockfile's dependency edges: an
 * ask repeated N times counts N-1 repeats, because one of them is the
 * read the install had to do anyway.
 */
export function specAskRepeats(inputs: PremiseInputs): Counts {
  return repeatCount(inputs.asks.map(ask => `${ask.name} ${ask.spec}`))
}

/**
 * Count store-entry repeats: distinct integrities vs packages carrying
 * them.
 */
export function storeEntryRepeats(inputs: PremiseInputs): Counts {
  return repeatCount(inputs.placements.values())
}

/**
 * Read one lockfile document and report both repeat patterns.
 */
export function premiseFor(text: string): { store: Counts; specs: Counts } {
  const inputs = premiseInputs(text)
  return {
    store: storeEntryRepeats(inputs),
    specs: specAskRepeats(inputs),
  }
}

/**
 * One-line-per-pattern summary for a review description. Numbers carry
 * thousands separators so a reader can compare against the benchmark
 * table without recounting.
 */
export function premiseSummary(premise: { store: Counts; specs: Counts }): {
  storePercent: string
  specPercent: string
  text: string
} {
  const storePercent = pct(premise.store.repeats, premise.store.total).toFixed(
    1,
  )
  const specPercent = pct(premise.specs.repeats, premise.specs.total).toFixed(1)
  const comma = (n: number): string => n.toLocaleString('en-US')
  const text =
    `store entries: ${comma(premise.store.total)} placements, ` +
    `${comma(premise.store.distinct)} distinct, ` +
    `${comma(premise.store.repeats)} repeats (${storePercent}%) — ` +
    `spec asks: ${comma(premise.specs.total)} edges, ` +
    `${comma(premise.specs.distinct)} distinct, ` +
    `${comma(premise.specs.repeats)} repeats (${specPercent}%)`
  return { storePercent, specPercent, text }
}

async function main(): Promise<number> {
  const files = process.argv.slice(2)
  if (files.length === 0) {
    logger.fail(
      'usage: node scripts/vowen/bench/premise.mts <lockfile> [more…]',
    )
    return 1
  }
  const { readFileSync } = await import('node:fs')
  for (let i = 0, { length } = files; i < length; i += 1) {
    const file = files[i]!
    const premise = premiseFor(readFileSync(file, 'utf8'))
    logger.log(`${file}: ${premiseSummary(premise).text}`)
  }
  return 0
}

if (
  process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === process.argv[1]
) {
  main().then(
    code => {
      process.exitCode = code
    },
    (error: unknown) => {
      logger.fail(error instanceof Error ? error.message : error)
      process.exitCode = 1
    },
  )
}
