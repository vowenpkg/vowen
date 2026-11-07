/**
 * @file Deliberate catalog holds — the keel's declaration that a package must
 *   NOT advance past a named version, and why.
 *   A hold exists because "newer" and "correct" are not the same thing. An
 *   upstream can publish a release that is broken, accidental, or untrusted,
 *   and the version number still sorts highest. Without a hold, every
 *   automation that advances a pin re-adopts that release on its next run, and
 *   a human is left re-applying the same fix forever.
 *   The holds are DATA, in the `catalogHolds:` block of
 *   `.config/vowen/pnpm-workspace.vowen.yaml`, beside the `catalog:` pins they
 *   constrain — one file answers both "what version" and "why not newer". Each
 *   entry carries `heldAt`, `reason`, and `releaseWhen` as real fields rather
 *   than prose in a comment, so reading them is a YAML parse instead of a
 *   comment scrape.
 *   Releasing a hold is always a deliberate human edit: delete the entry once
 *   `releaseWhen` is satisfied. No script may infer that a hold has expired,
 *   because the condition is a judgment (does the fix actually work here?), not
 *   a version comparison.
 */

import { readFileSync } from 'node:fs'

import { parse } from 'yaml'

import { KEEL_CATALOG_YAML } from '../paths.mts'

/**
 * One held package: the version the keel stays on, why it stopped there, and
 * the condition under which a human may lift the hold.
 */
export interface CatalogHold {
  /**
   * The exact version the keel holds at. Nothing above it may be adopted.
   */
  readonly heldAt: string
  /**
   * Why the newer release is not acceptable, in operator-readable prose.
   */
  readonly reason: string
  /**
   * What must become true before a human deletes this entry.
   */
  readonly releaseWhen: string
}

/**
 * The `pnpm-workspace.vowen.yaml` block the holds live in.
 */
export const CATALOG_HOLDS_BLOCK_KEY = 'catalogHolds'

/**
 * Every hold declared in a `pnpm-workspace.vowen.yaml`, keyed by package name.
 * Pure: takes the file text, so a test drives it without touching disk. An
 * entry missing a field is skipped rather than half-read — a hold with no
 * `heldAt` cannot constrain anything, and one with no `releaseWhen` has no
 * exit, so admitting either would hide a malformed entry behind a working
 * lookup.
 */
export function parseCatalogHolds(yamlText: string): Map<string, CatalogHold> {
  const out = new Map<string, CatalogHold>()
  const doc = parse(yamlText) as Record<string, unknown> | null | undefined
  const block = doc?.[CATALOG_HOLDS_BLOCK_KEY]
  if (!block || typeof block !== 'object') {
    return out
  }
  for (const [name, value] of Object.entries(
    block as Record<string, unknown>,
  )) {
    if (!value || typeof value !== 'object') {
      continue
    }
    const entry = value as Record<string, unknown>
    const heldAt = entry['heldAt']
    const reason = entry['reason']
    const releaseWhen = entry['releaseWhen']
    if (
      typeof heldAt !== 'string' ||
      typeof reason !== 'string' ||
      typeof releaseWhen !== 'string'
    ) {
      continue
    }
    out.set(name, { heldAt, reason, releaseWhen })
  }
  return out
}

// Read once per process: the file is cascaded and does not change mid-run, and
// the parse is pure, so a second read would only cost I/O. Lazy rather than a
// module-scope constant so importing this module stays side-effect free.
let cached: Map<string, CatalogHold> | undefined

/**
 * Every deliberate hold, keyed by package name. Consulted by the catalog
 * lockstep (`scripts/vowen/update/vowen-pins.mts`) before it mirrors any pin
 * upward, and by `lib/catalog-pin-floor.mts`.
 */
export function getCatalogHolds(): Map<string, CatalogHold> {
  if (!cached) {
    cached = parseCatalogHolds(readFileSync(KEEL_CATALOG_YAML, 'utf8'))
  }
  return cached
}

/**
 * The hold for `name`, or `undefined` when the package is not held.
 */
export function getCatalogHold(name: string): CatalogHold | undefined {
  return getCatalogHolds().get(name)
}
