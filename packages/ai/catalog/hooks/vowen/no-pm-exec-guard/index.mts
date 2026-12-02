#!/usr/bin/env node
// Claude Code PreToolUse(Bash) hook — no-pm-exec-guard.
//
// Blocks two banned package-manager run forms at Bash time:
//
//   1. `pnpm exec` / `npm exec` / `yarn exec` — run an already-installed
//      `node_modules/.bin` binary but wrap it in the package manager's startup +
//      in this vowen, the Vowen PURL Guard interception layer on every call —
//      pure overhead. `bare node_modules/.bin/tsgo` ran in 422ms vs the
//      multi-second `pnpm exec tsgo` wrapper (2026-06-03 slowdown investigation).
//      fix: run the bin directly (`node_modules/.bin/<tool>`) or `pnpm run <x>`.
//
//   2. `npx` / `pnx` / `pnpm dlx` / `yarn dlx` / `bunx` / `bun x` / `<pm>
//      create` — FETCH + execute unpinned code, a supply-chain risk. `npm
//      create <name>` / `pnpm create <name>` / `yarn create <name>` / `bun
//      create <name>` are the same hazard under a scaffolding name: each
//      resolves to fetching and running `create-<name>` exactly like `npx
//      create-<name>`. The `vowen/no-npx-dlx` oxlint rule already bans the
//      npx/dlx forms in committed SOURCE, but a Claude Bash invocation runs
//      before any lint — so this hook is the run-time block (2026-06-06:
//      round-2 code-is-law scan found dlx/npx had no Bash-time gate, only the
//      source lint rule; 2026-08-21: added the other fetch+exec aliases —
//      pnx, bunx/bun x, and the four `create` forms — that shared the same
//      hazard but no gate).
//      fix: add the dep + run it installed, or `pipx`/`node_modules/.bin`.
//
// AST-parses the command via shell-command.mts/findInvocation (per the
// no-command-regex-in-hooks rule) — never a raw regex on the command string.
//
// Bypass: `Allow pm-exec bypass` in a recent user turn.
//
// Exit codes: 0 — pass; 2 — block. Fails open on any throw.

import { normalizePath } from '../_shared/normalize-path.mts'

import { findInvocation, parseCommands } from '../_shared/shell/command.mts'
import { bashGuard, block, defineHook, runHook } from '../_shared/guard.mts'

// binary, label, pairs whose `exec` subcommand is banned (overhead/wrapper).
const PM_EXEC: ReadonlyArray<readonly [string, string]> = [
  ['pnpm', 'pnpm exec'],
  ['npm', 'npm exec'],
  ['yarn', 'yarn exec'],
]

// binary, subcommand, label, for the fetch+execute forms — `pnpm dlx` /
// `yarn dlx` / `bun x` / `<pm> create` carry a subcommand; `npx` / `pnx` /
// `bunx` are bare binaries (no subcommand). All fetch unpinned code and are
// banned at run time.
const FETCH_EXEC: ReadonlyArray<readonly [string, string | undefined, string]> =
  [
    ['pnpm', 'dlx', 'pnpm dlx'],
    ['yarn', 'dlx', 'yarn dlx'],
    ['npx', undefined, 'npx'],
    ['pnx', undefined, 'pnx'],
    ['bunx', undefined, 'bunx'],
    ['bun', 'x', 'bun x'],
    ['npm', 'create', 'npm create'],
    ['pnpm', 'create', 'pnpm create'],
    ['yarn', 'create', 'yarn create'],
    ['bun', 'create', 'bun create'],
  ]

const PNPM_CREATE_VALUE_FLAGS = new Set([
  '--config',
  '--dir',
  '--filter',
  '--loglevel',
  '--package-import-method',
  '--registry',
  '--store-dir',
  '--use-node-version',
  '-C',
  '-F',
])

export function bannedPmExec(command: string): string | undefined {
  for (let i = 0, { length } = PM_EXEC; i < length; i += 1) {
    const { 0: binary, 1: label } = PM_EXEC[i]!
    if (findInvocation(command, { binary, subcommand: 'exec' })) {
      return label
    }
  }
  return undefined
}

export function bannedFetchExec(command: string): string | undefined {
  for (let i = 0, { length } = FETCH_EXEC; i < length; i += 1) {
    const { 0: binary, 1: subcommand, 2: label } = FETCH_EXEC[i]!
    if (
      binary === 'pnpm' &&
      subcommand === 'create' &&
      !hasPnpmCreateCommand(command)
    ) {
      continue
    }
    const query = subcommand ? { binary, subcommand } : { binary }
    if (findInvocation(command, query)) {
      return label
    }
  }
  return undefined
}

function hasPnpmCreateCommand(command: string): boolean {
  return parseCommands(command).some(segment => {
    const binary = normalizePath(segment.binary).split('/').at(-1)
    if (binary !== 'pnpm') {
      return false
    }
    const { args } = segment
    for (let i = 0; i < args.length; i += 1) {
      const arg = args[i]!
      if (PNPM_CREATE_VALUE_FLAGS.has(arg)) {
        i += 1
        continue
      }
      if (arg.startsWith('-')) {
        continue
      }
      return arg === 'create'
    }
    return false
  })
}

export const check = bashGuard(
  command => {
    const execLabel = bannedPmExec(command)
    const fetchLabel = bannedFetchExec(command)
    if (!execLabel && !fetchLabel) {
      return undefined
    }
    if (fetchLabel) {
      return block(
        [
          `no-pm-exec-guard: \`${fetchLabel}\` fetches and executes unpinned code - a supply-chain risk the vowen bans.`,
          `fix: add the dep and run it installed (\`pnpm add -D <pkg> && node_modules/.bin/<tool>\`) instead of \`${fetchLabel} <pkg>\`.`,
        ].join('\n'),
      )
    }
    return block(
      [
        `no-pm-exec-guard: \`${execLabel}\` wraps the installed bin in package-manager + Vowen PURL Guard startup overhead.`,
        `fix: run \`node_modules/.bin/<tool>\` directly, or \`pnpm run <script>\`, instead of \`${execLabel} <tool>\`.`,
      ].join('\n'),
    )
  },
  { vowenOnly: true },
)

export const hook = defineHook({
  bypass: ['pm-exec'],
  check,
  event: 'PreToolUse',
  matcher: ['Bash'],
  type: 'guard',
})

void runHook(hook, import.meta.url)
