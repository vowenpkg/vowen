/**
 * @file Shared helpers for the multi-ecosystem soak-aware update runners
 *   (`brew.mts`, `cargo.mts`, `docker.mts`, `go.mts`, `node.mts`). One home for
 *   the three things every
 *   runner needs identically: the vendored-tree exclusion set, the own-file
 *   walker, and the `--soak-days` trust-gate arg parse. Each runner keeps only
 *   its ecosystem-specific logic, proxy protocol, registry dance, cargo flags.
 */

import { lstatSync, readdirSync } from 'node:fs'
import path from 'node:path'

import { normalizePath } from '../paths/normalize.mts'

/**
 * Directory names that hold vendored upstreams, package-manager output, or
 * build output — never this repo's OWN manifests. The walker skips these, plus
 * any `*-bundled` / `*-vendored` sibling.
 */
export const SKIP_DIRS: ReadonlySet<string> = new Set([
  '.cache',
  '.git',
  '.pnpm',
  '.repo-map',
  '.venv',
  'build',
  'coverage',
  'deps',
  'dist',
  'external',
  // A fixtures dir is test corpus, never the repo's own buildable surface —
  // a Cargo.toml under tests/fixtures/ must not switch the cargo capability on.
  'fixtures',
  'node_modules',
  'target',
  'third_party',
  'upstream',
  'vendor',
])

/**
 * True when `name` is a vendored / build directory the walker must not enter.
 */
/**
 * The one spelling of the opt-out. Every runner in this lane reads it through
 * `isDryRun` and forwards it by this constant, so no two spell it differently.
 */
export const DRY_RUN_FLAG = '--dry-run'

/**
 * Whether this run plans without writing.
 *
 * Applying is the DEFAULT across the update lane. `pnpm run update` exists to
 * TAKE the soak-cleared updates, and a flag you have to remember is a flag that
 * gets forgotten: the wave reports success, writes nothing, and the repo sits
 * on stale pins while every run says it is current. That is how the model
 * pricing snapshots drifted 22 days past their window.
 *
 * `--dry-run` is the deliberate opt-out for previewing a wave.
 */
export function isDryRun(argv: readonly string[]): boolean {
  return argv.includes(DRY_RUN_FLAG)
}

/**
 * The flags a runner accepts, split by whether each carries a value.
 */
export interface KnownFlags {
  /**
   * Flags that are present or absent and never take a value.
   */
  readonly boolean?: readonly string[] | undefined
  /**
   * Flags that take a value, as either `--flag value` or `--flag=value`.
   */
  readonly value?: readonly string[] | undefined
}

/**
 * Throw unless every flag in `argv` is one this runner declares.
 *
 * The update lane WRITES by default, so an unrecognized flag cannot be ignored:
 * a caller who mistypes the one flag that prevents a write gets the write
 * instead. The error names what it saw and lists what exists, which is the
 * whole correction a caller needs.
 *
 * A boolean flag carrying a value is an error too. `--dry-run` is boolean, and
 * sibling flags here take the `=` form, so `--dry-run=true` is a natural thing
 * to type; accepting the token and ignoring its value would run the write the
 * caller was preventing.
 *
 * Only tokens starting with `-` are judged. The separate-token value of a
 * value-taking flag is skipped, so a value like `-1` is never read as a flag.
 *
 * @param argv - The runner's argv slice.
 * @param known - The runner's own flags. `--dry-run` is implicit and boolean.
 */
export function assertKnownFlags(
  argv: readonly string[],
  known: KnownFlags,
): void {
  const booleans = new Set([DRY_RUN_FLAG, ...(known.boolean ?? [])])
  const valued = new Set(known.value ?? [])
  const all = [...booleans, ...valued].toSorted()
  for (let i = 0, { length } = argv; i < length; i += 1) {
    const arg = argv[i]!
    if (!arg.startsWith('-')) {
      continue
    }
    const eq = arg.indexOf('=')
    const name = eq === -1 ? arg : arg.slice(0, eq)
    if (!booleans.has(name) && !valued.has(name)) {
      throw new Error(
        `What: unrecognized flag ${name}.\n` +
          `Where: the update lane's argv.\n` +
          `Saw: ${arg}; wanted one of ${all.join(', ')}.\n` +
          `Fix: correct the flag, or drop it — this command applies by default.`,
      )
    }
    if (eq !== -1 && booleans.has(name)) {
      throw new Error(
        `What: ${name} takes no value.\n` +
          `Where: the update lane's argv.\n` +
          `Saw: ${arg}; wanted a bare ${name}.\n` +
          `Fix: pass ${name} on its own, or drop it.`,
      )
    }
    if (eq === -1 && valued.has(name)) {
      i += 1
    }
  }
}

export function isSkippedDir(name: string): boolean {
  return (
    SKIP_DIRS.has(name) ||
    name.endsWith('-bundled') ||
    name.endsWith('-vendored')
  )
}

/**
 * Every file at or under `root` whose basename satisfies `isMatch`, skipping
 * vendored / build subtrees. Returns absolute, normalized (`/`-separated),
 * sorted paths. Missing / unreadable directories and entries are skipped, never
 * thrown — a scan over a partially-built tree still succeeds.
 */
function classifyUnknownEntry(
  abs: string,
  name: string,
  isMatch: (name: string) => boolean,
  stack: string[],
  out: string[],
): void {
  try {
    const st = lstatSync(abs)
    if (st.isSymbolicLink()) {
      return
    }
    if (st.isDirectory()) {
      stack.push(abs)
    } else if (isMatch(name)) {
      out.push(normalizePath(abs))
    }
  } catch {
    // Unstatable entry — skip.
  }
}

export function findOwnFiles(
  root: string,
  isMatch: (name: string) => boolean,
): string[] {
  const out: string[] = []
  const stack = [root]
  while (stack.length) {
    const dir = stack.pop()!
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (let i = 0, { length } = entries; i < length; i += 1) {
      const entry = entries[i]!
      const { name } = entry
      if (isSkippedDir(name) || entry.isSymbolicLink()) {
        continue
      }
      if (entry.isDirectory()) {
        stack.push(path.join(dir, name))
        continue
      }
      if (entry.isFile()) {
        if (!isMatch(name)) {
          continue
        }
        const abs = path.join(dir, name)
        try {
          lstatSync(abs)
          out.push(normalizePath(abs))
        } catch {
          continue
        }
        continue
      }
      classifyUnknownEntry(path.join(dir, name), name, isMatch, stack, out)
    }
  }
  return out.toSorted()
}

/**
 * Parse + validate the `--soak-days <n>` trust-gate arg (accepts
 * `--soak-days N` and `--soak-days=N`). The soak window is a REQUIRED positive
 * integer supplied by the orchestrator — a missing / zero / negative /
 * fractional value is a hard error (What / Where / Saw / Fix), never a silent
 * default. It is the trust gate; the runner refuses to adopt a 0-day release.
 */
export function requireSoakDays(
  argv: readonly string[],
  toolName: string,
): number {
  let raw: string | undefined
  for (let i = 0, { length } = argv; i < length; i += 1) {
    const arg = argv[i]!
    if (arg === '--soak-days') {
      raw = argv[i + 1]
      break
    }
    if (arg.startsWith('--soak-days=')) {
      raw = arg.slice('--soak-days='.length)
      break
    }
  }
  const soakDays = raw === undefined ? Number.NaN : Number(raw)
  if (!Number.isInteger(soakDays) || soakDays <= 0) {
    throw new Error(
      'Missing or invalid --soak-days.\n' +
        `  Where: ${toolName} CLI args\n` +
        `  Saw: ${raw ?? '(absent)'}; wanted a positive integer day count.\n` +
        '  Fix: pass --soak-days <N>; the orchestrator supplies the vowen soak window.',
    )
  }
  return soakDays
}
