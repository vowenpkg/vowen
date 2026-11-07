// The repo's own package.json scripts, as a lookup from the FILE a script runs
// to the `pnpm run <name>` that wraps it.
//
// Why derived instead of listed: SCRIPT_REDIRECTS is a hand-written table of
// raw commands, and a hand-written table only covers what someone remembered to
// add. The wrapper set is already written down in package.json, and it moves
// every time a script is added or renamed. Reading it means the redirect map is
// never behind the repo.
//
// The key is the SCRIPT PATH, not the command text. `node scripts/vowen/lint.mts
// --all` and `node ./scripts/vowen/lint.mts src/` are the same wrapper bypass
// with different argv, and both resolve through the path.
//
// Both sides parse through the shell AST rather than matching command text: a
// script body is a shell string, and the same quoting and chaining that defeats
// a regex on the Bash side defeats one here.
//
// What this deliberately does NOT do: infer a wrapper for a pipeline, a chained
// script, or anything that is not ONE plain `node <path>` call. A script that
// pipes or chains owns behavior the path alone does not describe, and
// redirecting a caller to it could change what they asked for.

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { commandsFor, parseCommands } from './shell-command.mts'
import { sortedByString } from './sorted-by.mts'

/**
 * A package.json script that wraps a single `.mts`/`.mjs`/`.js` entry point.
 */
export interface ScriptWrapper {
  /**
   * Args baked into the script after the path, e.g. `['--all']`.
   */
  readonly bakedArgs: readonly string[]
  /**
   * The package.json script name, e.g. `lint`.
   */
  readonly name: string
  /**
   * Repo-relative path the script runs, e.g. `scripts/vowen/lint.mts`.
   */
  readonly scriptPath: string
}

/**
 * Strip a leading `./` and normalize separators, so every spelling of one path
 * lands on one key.
 */
export function normalizeScriptPath(raw: string): string {
  return normalizePath(raw).replace(/^\.\//, '')
}

/**
 * True when `arg` names a JS entry point this inventory can key on.
 */
export function isScriptEntryPath(arg: string): boolean {
  return /\.(?:c|m)?[jt]s$/.test(normalizeScriptPath(arg))
}

/**
 * The entry file and baked args of a package.json script body, or undefined
 * when the body is not exactly one plain `node <file> [args…]` call.
 */
export function parseScriptBody(
  body: string,
): { bakedArgs: string[]; scriptPath: string } | undefined {
  const commands = parseCommands(body)
  // Exactly one segment: a pipeline or `&&` chain does more than run the file.
  if (commands.length !== 1) {
    return undefined
  }
  const only = commands[0]!
  if (only.binary !== 'node' || only.viaEval || only.viaVariable) {
    return undefined
  }
  const [first, ...rest] = only.args
  if (
    first === undefined ||
    first.startsWith('-') ||
    !isScriptEntryPath(first)
  ) {
    return undefined
  }
  return { bakedArgs: rest, scriptPath: normalizeScriptPath(first) }
}

/**
 * Whether `candidate` should represent a path over `held`: fewer baked args
 * first, then the shorter name.
 */
export function isBetterWrapper(
  candidate: ScriptWrapper,
  held: ScriptWrapper,
): boolean {
  if (candidate.bakedArgs.length !== held.bakedArgs.length) {
    return candidate.bakedArgs.length < held.bakedArgs.length
  }
  return candidate.name.length < held.name.length
}

/**
 * Build the wrapper inventory from a package.json `scripts` block.
 *
 * When two names run the same file, the one with FEWER baked args wins: `lint`
 * (`node scripts/vowen/lint.mts`) is the general wrapper and `lint:all`
 * (`… --all`) is a preset, so a bare raw call should be told about `lint`.
 * Ties break on the shorter name, which keeps the answer stable rather than
 * dependent on key order.
 */
export function parseScriptInventory(
  scripts: Readonly<Record<string, string>>,
): ScriptWrapper[] {
  const byPath = new Map<string, ScriptWrapper>()
  const names = Object.keys(scripts)
  for (let i = 0, { length } = names; i < length; i += 1) {
    const name = names[i]!
    const parsed = parseScriptBody(String(scripts[name] ?? ''))
    if (parsed === undefined) {
      continue
    }
    const candidate: ScriptWrapper = {
      bakedArgs: parsed.bakedArgs,
      name,
      scriptPath: parsed.scriptPath,
    }
    const held = byPath.get(parsed.scriptPath)
    if (held === undefined || isBetterWrapper(candidate, held)) {
      byPath.set(parsed.scriptPath, candidate)
    }
  }
  return sortedByString([...byPath.values()], w => w.name)
}

/**
 * The wrapper for a raw `node <script>` call inside `command`, or undefined.
 *
 * The caller decides what to do about it; this answers only "does a
 * package.json script already own this file".
 */
export function findRawScriptInvocation(
  command: string,
  inventory: readonly ScriptWrapper[],
): ScriptWrapper | undefined {
  for (const cmd of commandsFor(command, 'node')) {
    const first = cmd.args.find(a => !a.startsWith('-'))
    if (first === undefined) {
      continue
    }
    const wrapper = inventory.find(
      w => w.scriptPath === normalizeScriptPath(first),
    )
    if (wrapper !== undefined) {
      return wrapper
    }
  }
  return undefined
}
