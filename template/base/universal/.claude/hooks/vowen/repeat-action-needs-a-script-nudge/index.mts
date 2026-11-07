#!/usr/bin/env node
/*
 * @file Claude Code PostToolUse hook — repeat-action-needs-a-script-nudge.
 *
 * The other half of `use-the-script-guard`. That one blocks a raw invocation
 * when package.json already wraps it: "a script exists, use it". This one
 * covers the case it cannot see: a command run over and over that NO script
 * wraps yet.
 *
 * WHY IT MATTERS FOR TOKENS, NOT TIDINESS. A repeated action re-derived by a
 * model each time costs a full reasoning pass per repetition - the flags, the
 * ordering, the paths, rebuilt from scratch and paid for every run. The same
 * action behind `pnpm run <name>` costs one line. Repetition is the signal
 * that the knowledge is stable enough to freeze into a `.mts`, and freezing it
 * moves the work from tokens to code, where it is also tested and linted.
 *
 * NUDGE, never a guard. Whether a repeated command is a stable action worth a
 * script or three superficially similar one-offs is a judgment call, and
 * blocking on that judgment would stop real work. It surfaces the pattern with
 * the exact package.json line to add, once per shape, and gets out of the way.
 *
 * SHAPE, NOT TEXT. `pnpm test a.mts` and `pnpm test b.mts` are the same action
 * with a different argument, so counting raw strings would never reach the
 * threshold. The shape keeps the leading verb tokens and drops the operands.
 *
 * Already-wrapped commands are silent: a `pnpm run` invocation IS the script,
 * and anything package.json already covers is `use-the-script-guard`'s ground.
 *
 * THE LEDGER IS PER-USER, NOT PER-CHECKOUT. The keel is many repos running
 * the same handful of actions, so a per-repo count would reset at every repo
 * boundary and a habit spread thinly across five of them would never reach the
 * threshold - while being exactly the habit most worth scripting, because a
 * script in `template/` cascades to all of them. Counting per user catches it,
 * and recording WHICH repos a shape appeared in lets the nudge say where the
 * script belongs: the template when it spans repos, this package.json when it
 * does not.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { actedOnPath } from '../_shared/vowen-context.mts'
import { bashGuard, defineHook, notify, runHook } from '../_shared/guard.mts'
import { resolveProjectPath } from '../_shared/paths.mts'
import { resolveRepoRoot } from '../_shared/repo-root.mts'
import { parseCommands } from '../_shared/shell-command.mts'

import type { ToolCallPayload } from '../_shared/payload.mts'

/**
 * How many times a shape must recur before the nudge fires.
 *
 * Two is coincidence. Three is a habit, and a habit is what a script is for.
 */
export const REPEAT_THRESHOLD = 3

/**
 * Verbs whose repetition means nothing. Navigating, listing and reading are
 * how any session moves around; they are not actions to freeze.
 */
export const TRIVIAL_VERBS: ReadonlySet<string> = new Set([
  'cat',
  'cd',
  'echo',
  'grep',
  'head',
  'ls',
  'printf',
  'pwd',
  'rg',
  'sed',
  'tail',
  'wc',
  'which',
])

/**
 * Package managers whose presence means the caller already went through a
 * wrapper rather than around one.
 */
const PACKAGE_MANAGERS: ReadonlySet<string> = new Set(['npm', 'pnpm', 'yarn'])

/**
 * Where the shape counts live: the per-USER store, shared by every keel repo.
 *
 * Deliberately not the per-checkout `.cache/`, which is for state belonging to
 * one working copy. This is a habit across working copies.
 */
export function ledgerPath(homeDir: string = os.homedir()): string {
  return path.join(homeDir, '.vowen', '_state', 'repeat-actions.json')
}

/**
 * The action shape of a command: its leading verb tokens, operands dropped.
 *
 * Returns undefined for anything not worth counting - a trivial verb, an
 * invocation already routed through a package manager, or an empty command.
 */
export function actionShape(command: string): string | undefined {
  for (const cmd of parseCommands(command)) {
    const verb = cmd.binary
    if (!verb || TRIVIAL_VERBS.has(verb)) {
      continue
    }
    if (PACKAGE_MANAGERS.has(verb)) {
      // `pnpm run x` IS the script. `pnpm test`, `pnpm install` and friends are
      // the manager's own verbs and equally not something to re-wrap.
      continue
    }
    // Keep the verb plus the first operand when that operand names a file or a
    // subcommand, which is what distinguishes `node scripts/a.mts` from
    // `node scripts/b.mts` and `git status` from `git commit`.
    const first = cmd.args.find(arg => !arg.startsWith('-'))
    if (first === undefined) {
      return verb
    }
    return `${verb} ${first}`
  }
  return undefined
}

/**
 * One shape's history: how often, and in which repos.
 */
export interface ShapeRecord {
  count: number
  repos: string[]
}

export interface ShapeCounts {
  [shape: string]: ShapeRecord
}

/**
 * Read the ledger. A missing or malformed file is an empty ledger: this is a
 * convenience counter, so every failure degrades to counting from zero.
 */
export function readCounts(homeDir: string = os.homedir()): ShapeCounts {
  try {
    const parsed: unknown = JSON.parse(
      readFileSync(ledgerPath(homeDir), 'utf8'),
    )
    return parsed !== null && typeof parsed === 'object'
      ? (parsed as ShapeCounts)
      : {}
  } catch {
    return {}
  }
}

/**
 * Record one occurrence of `shape` and return its new count.
 *
 * Never throws. A ledger that cannot be written is a ledger that does not
 * exist, and the session continues unaffected.
 */
export function recordShape(config: {
  readonly homeDir?: string | undefined
  readonly repoRoot: string
  readonly shape: string
}): ShapeRecord {
  const {
    homeDir = os.homedir(),
    repoRoot,
    shape,
  } = {
    __proto__: null,
    ...config,
  } as { homeDir?: string | undefined; repoRoot: string; shape: string }
  const counts = readCounts(homeDir)
  const prior = counts[shape] ?? { count: 0, repos: [] }
  const repo = path.basename(repoRoot)
  const record: ShapeRecord = {
    count: prior.count + 1,
    repos: prior.repos.includes(repo) ? prior.repos : [...prior.repos, repo],
  }
  counts[shape] = record
  try {
    const file = ledgerPath(homeDir)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, `${JSON.stringify(counts)}\n`, 'utf8')
  } catch {
    // Read-only home or a race with a peer session.
  }
  return record
}

/**
 * Whether package.json already exposes a script whose body runs this shape.
 *
 * Reads the manifest directly rather than importing the inventory parser: this
 * asks only "does any script body mention the shape", which is a substring
 * question, and the parser answers a different and stricter one.
 */
export function isAlreadyWrapped(repoRoot: string, shape: string): boolean {
  try {
    const manifest: unknown = JSON.parse(
      readFileSync(path.join(repoRoot, 'package.json'), 'utf8'),
    )
    const scripts = (
      manifest as { scripts?: Record<string, string> | undefined }
    ).scripts
    if (!scripts) {
      return false
    }
    return Object.values(scripts).some(body => body.includes(shape))
  } catch {
    return false
  }
}

/**
 * A script name proposed from the shape: the operand's basename when there is
 * one, else the verb.
 */
export function proposedScriptName(shape: string): string {
  const { 0: verb, 1: operand } = shape.split(' ')
  if (operand === undefined) {
    return verb!
  }
  const base = path.basename(operand).replace(/\.[^.]+$/, '')
  return base.length > 0 ? base : verb!
}

/**
 * The nudge text: what recurred, and the exact line that ends the repetition.
 */
export function formatRepeatNudge(shape: string, record: ShapeRecord): string {
  const name = proposedScriptName(shape)
  const spansRepos = record.repos.length > 1
  const where = spansRepos
    ? `across ${record.repos.length} repos (${record.repos.join(', ')}), so the script belongs in template/ where it cascades to all of them`
    : 'in this repo, so the script belongs in its package.json'
  return (
    `repeat-action-needs-a-script-nudge: \`${shape}\` has run ${record.count} times ${where}. ` +
    'Each run pays a fresh reasoning pass for flags and paths that are not changing. ' +
    `fix: add \`"${name}": "${shape} ..."\` to scripts, then call \`pnpm run ${name}\`.`
  )
}

export const check = bashGuard((command: string, payload: ToolCallPayload) => {
  const shape = actionShape(command)
  if (shape === undefined) {
    return undefined
  }
  // The repo the command ACTS on, so a `cd <sibling> && ...` is attributed
  // where it ran rather than to the session repo.
  const repoRoot = resolveRepoRoot(actedOnPath(payload) || resolveProjectPath())
  if (isAlreadyWrapped(repoRoot, shape)) {
    return undefined
  }
  const record = recordShape({ repoRoot, shape })
  // Fire ONCE, exactly at the threshold. Repeating the nudge every run after
  // that is nagging, and a nudge that is always on stops being read.
  if (record.count !== REPEAT_THRESHOLD) {
    return undefined
  }
  return notify(formatRepeatNudge(shape, record))
})

export const hook = defineHook({
  check,
  event: 'PostToolUse',
  matcher: ['Bash'],
  scope: 'convention',
  type: 'nudge',
})

void runHook(hook, import.meta.url)
