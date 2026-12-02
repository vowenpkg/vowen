/*
 * @file The ONE registry of "this tool call has a package.json wrapper".
 *   Two resolver kinds feed one answer:
 *
 *   - `manifest` — DERIVED from the repo's package.json scripts block
 *     (`script-inventory.mts`), so it cannot fall behind the scripts it speaks
 *     for. A raw `node <file>` resolves to the `pnpm run <name>` that wraps
 *     it.
 *   - `pinned` — a static table for binaries whose CONFIG the wrapper bakes (`-c
 *     .config/oxfmtrc`, `-p .config/tsconfig.check.json`) and for
 *     runner-exec forms (`npx prettier`, `pnpm exec tsc`) that skip the script
 *     layer entirely. Guards ask `resolveScriptWrapper()`; adding a wrapped
 *     tool is a registry entry, never a new hook. Exemptions are registry data
 *     too — a path prefix belongs here only when the wrapper's prepare step
 *     buys the raw call nothing (the balancer supervisors, spawned from inside
 *     other tooling).
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { normalizePath } from '../normalize-path.mts'

import { parseCommands } from '../shell/command.mts'
import { resolveRepoRoot } from '../repo/root.mts'
import {
  findRawScriptInvocation,
  parseScriptInventory,
} from '../script/inventory.mts'

import type { ScriptWrapper } from '../script/inventory.mts'

export interface PinnedTool {
  /**
   * The binary basename a raw call uses. `node_modules/.bin/<name>` resolves
   * to the same entry — matched on basename.
   */
  readonly name: string
  /**
   * The wrapper command the block message offers. `--all` is part of the
   * answer: scope-default scripts inspect nothing on a clean tree, and the
   * raw call being replaced always named its own targets.
   */
  readonly wrapper: string
  /**
   * True when the binary WRITES rather than reports — the block message says
   * `fix`, not `lint`, so the replacement can do what the caller asked.
   */
  readonly writes?: boolean | undefined
  /**
   * `<binary> <subcommand>` pairs (`cargo fmt`); `cargo build` stays allowed.
   */
  readonly subcommands?: readonly string[] | undefined
}

// Binaries the vowen runs ONLY through repo scripts. A bare call is a double
// hazard: configless oxfmt/oxlint falls back to its own defaults (double-quote
// + semicolon) and corrupts vowen files; a bare tsc/tsgo resolves the DEFAULT
// tsconfig, which lacks `allowImportingTsExtensions` → bogus TS5097 on every
// vowen `.mts` import.
export const PINNED_TOOLS: readonly PinnedTool[] = [
  // Detection data: banned-binary list, not a config reference.
  // oxlint-disable-next-line vowen/no-eslint-biome-config-ref -- detection
  { name: 'biome', wrapper: 'pnpm run lint --all' },
  { name: 'dprint', wrapper: 'pnpm run fix --all', writes: true },
  // Detection data: banned-binary list, not a config reference.
  // oxlint-disable-next-line vowen/no-eslint-biome-config-ref -- detection
  { name: 'eslint', wrapper: 'pnpm run lint --all' },
  { name: 'gofmt', wrapper: 'pnpm run fix --all', writes: true },
  { name: 'oxfmt', wrapper: 'pnpm run fix --all', writes: true },
  { name: 'oxlint', wrapper: 'pnpm run lint --all' },
  { name: 'prettier', wrapper: 'pnpm run fix --all', writes: true },
  {
    name: 'rustfmt',
    wrapper: 'node .vowen/scripts/fmt/rust.mts',
    writes: true,
  },
  { name: 'tsc', wrapper: 'pnpm run check' },
  { name: 'tsgo', wrapper: 'pnpm run check' },
]

export const PINNED_SUBCOMMANDS: ReadonlyMap<string, readonly string[]> =
  new Map([['cargo', ['clippy', 'fmt']]])

// Package runners that execute a BIN by name (`npx`, `pnx`, `bunx`, classic
// `yarn <bin>`, and the exec/dlx/x subcommands). A runner `run <script>`
// invokes a package.json SCRIPT — the sanctioned path, never flagged.
export const PACKAGE_RUNNERS: ReadonlySet<string> = new Set([
  'bun',
  'bunx',
  'npm',
  'npx',
  'pnpm',
  'pnx',
  'yarn',
])

export const RUNNER_EXEC_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'dlx',
  'exec',
  'x',
])

// Script trees a raw `node` call may reach directly: the balancer's service
// and proxy are spawned repeatedly from inside other tooling, and each
// `pnpm run` pays a full resolve-and-prepare cycle that buys a supervisor
// nothing. Keep this NARROW — every entry stops the guard protecting.
export const RAW_CALL_EXEMPT_PREFIXES: readonly string[] = [
  '.vowen/scripts/ai/balancer/',
]

/**
 * The wrapper a raw command went around, or undefined.
 *
 * `manifest` resolution first, since it carries the script's baked args, then
 * the pinned table.
 */
export function resolveScriptWrapper(
  command: string,
  scripts: Readonly<Record<string, string>>,
):
  | { kind: 'manifest'; wrapper: ScriptWrapper }
  | { kind: 'pinned'; tool: string; wrapper: string }
  | undefined {
  const manifest = findRawScriptInvocation(
    command,
    parseScriptInventory(scripts).filter(
      wrapper =>
        !RAW_CALL_EXEMPT_PREFIXES.some(prefix =>
          normalizePrefix(wrapper.scriptPath).includes(prefix),
        ),
    ),
  )
  if (manifest) {
    return { kind: 'manifest', wrapper: manifest }
  }
  const pinned = resolvePinnedTool(command)
  if (pinned) {
    const tool = PINNED_TOOLS.find(entry => entry.name === pinned)!
    return {
      kind: 'pinned',
      tool: pinned,
      wrapper: tool.wrapper,
    }
  }
  return undefined
}

function normalizePrefix(scriptPath: string): string {
  return normalizePath(scriptPath)
}

/**
 * The pinned binary a command would execute directly, or undefined.
 *
 * AST-parsed commands (never a raw regex): the binary is matched on its
 * basename, so `node_modules/.bin/oxlint` and a bare `oxlint` both resolve.
 */
export function resolvePinnedTool(command: string): string | undefined {
  for (const cmd of parseCommands(command)) {
    const { binary } = cmd
    if (!binary) {
      continue
    }
    const base = path.basename(binary)
    const pinned = PINNED_TOOLS.find(entry => entry.name === base)
    if (pinned) {
      return pinned.name
    }
    const subs = PINNED_SUBCOMMANDS.get(base)
    if (subs) {
      const verb = cmd.args.find(a => !a.startsWith('-'))
      if (verb && subs.includes(verb)) {
        return `${base} ${verb}`
      }
    }
    const wrapped = runnerWrappedTool(base, cmd.args)
    if (wrapped) {
      return wrapped
    }
  }
  return undefined
}

function runnerWrappedTool(
  runner: string,
  args: readonly string[],
): string | undefined {
  if (!PACKAGE_RUNNERS.has(runner)) {
    return undefined
  }
  const positional = args.filter(a => !a.startsWith('-'))
  const first = positional[0]
  if (!first || first === 'run') {
    return undefined
  }
  const candidate = RUNNER_EXEC_SUBCOMMANDS.has(first) ? positional[1] : first
  if (!candidate) {
    return undefined
  }
  const candidateBase = path.basename(candidate)
  return PINNED_TOOLS.some(entry => entry.name === candidateBase)
    ? candidateBase
    : undefined
}

/**
 * The `scripts` block of the repo's package.json, or an empty map when it
 * cannot be read. An unreadable manifest yields NO redirects rather than a
 * throw: a hook that throws is one the dispatcher swallows, and a guard that
 * silently stops guarding is worse than one that visibly does nothing.
 */
export function readRepoScripts(cwd: string): Record<string, string> {
  try {
    const root = resolveRepoRoot(cwd)
    const raw = readFileSync(path.join(root, 'package.json'), 'utf8')
    const parsed = JSON.parse(raw) as {
      scripts?: Record<string, string> | undefined
    }
    return parsed.scripts ?? {}
  } catch {
    return {}
  }
}
