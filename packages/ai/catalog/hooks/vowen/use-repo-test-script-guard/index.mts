#!/usr/bin/env node
// Claude Code PreToolUse hook — use-repo-test-script-guard.
//
// Blocks invoking a test runner DIRECTLY (`npx vitest`, `node --test`,
// `npx jest`, …) when the repo's own package.json already defines a
// script that runs it.
//
// Why this exists: a repo's runner is not inferable from the file
// extension, the directory name, or from a sibling repo. Guessing it
// produces output that reads as a defect in the CODE rather than an
// error in the invocation, which is how it wastes the most time. Real
// incident: `npx vitest run src/**` in a non-vowen repo reported "No
// test suite found in file" — that repo runs `src/**` under node:test
// via `npm run test:unit` and uses vitest only for `test/**`. The file
// was fine; the command was wrong. A vowen convention had been carried
// into a repo that is not a vowen member.
//
// The repo's own scripts are the law. They encode the runner, the
// flags, the config path, the setup files, and the env — none of which
// a hand-written invocation reproduces by accident.
//
// DENIES (only when a matching script exists):
//   - vitest run …                → <pm> run test:unit
//   - `node --test` 'src/**/*.mts'  → <pm> run test:unit
//   - `pnpm exec` jest              → <pm> run test
// A TEST-SHAPED script that DELEGATES (`test: "node .vowen/scripts/test.mts"`)
// counts as a match when the wrapper file wraps a runner — the vowen test
// runner hides vitest behind exactly that shape, one hop past the
// package.json text. Non-test-shaped delegators never match: a build script
// whose file happens to mention a runner word is not the repo's test law.
//
// DENIES ALWAYS (in a pnpm-pinned repo): any runner launched via npx — npx
// runs npm, which devEngines rejects, and fetches an unpinned runner copy.
// Suggestions follow the repo's own package manager (pnpm vs npm).
//
// ALLOWS:
//   - the package script itself (npm/pnpm run <script>)
//   - a direct run when NO script matches that runner — there is nothing
//     better to point at, and blocking would leave no way to run tests
//   - any non-test command
//
// CROSS-REPO: a leading `cd <repo> &&` retargets the package.json lookup to
// the driven repo, and `global: true` wires the guard through the user-global
// dispatcher so it fires from EVERY repo session, not just vowen-hosted
// ones — the wrong-runner mistake is easiest to make exactly there, where
// neither the session's hooks nor muscle memory covers the target repo.
//
// Bypass: `Allow direct-test-runner bypass`, shared with prefer-vitest-guard
// when one command hits both the repo script and runner-policy checks.

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { bashGuard, block, defineHook, runHook } from '../_shared/guard.mts'
import { resolveProjectPath } from '../_shared/paths.mts'
import { parseCommands } from '../_shared/shell/command.mts'
import type { Command } from '../_shared/shell/command.mts'
import { sortedStrings } from '../_shared/sorted-by.mts'
import { verdictLine } from '../_shared/verdict.mts'

const NAME = 'use-repo-test-script-guard'

export const triggers: readonly string[] = [
  'vitest',
  'jest',
  'mocha',
  '--test',
  'ava',
]

// Runner -> the token that identifies it inside a package script.
export const RUNNERS: ReadonlyArray<{
  readonly id: string
  readonly label: string
}> = [
  { id: 'vitest', label: 'vitest' },
  { id: 'jest', label: 'jest' },
  { id: 'mocha', label: 'mocha' },
  { id: 'ava', label: 'ava' },
  // node's built-in runner is a FLAG, not a binary name.
  { id: '--test', label: 'node --test' },
]

/**
 * Which runner, if any, this argv invokes directly.
 *
 * `npm run x` / `pnpm run x` are the sanctioned path and never match,
 * even though the script they run contains the runner name.
 */
export function directRunner(argv: readonly string[]): string | undefined {
  if (!argv.length) {
    return undefined
  }
  const [bin, ...rest] = argv as [string, ...string[]]
  // Running a package script IS the thing this guard wants; never match it.
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(bin) && rest[0] === 'run') {
    return undefined
  }
  const words = [bin, ...rest]
  for (let i = 0, { length } = RUNNERS; i < length; i += 1) {
    const runner = RUNNERS[i]!
    if (runner.id === '--test') {
      if (bin === 'node' && rest.includes('--test')) {
        return runner.label
      }
      continue
    }
    // `vitest …`, `npx vitest …`, `pnpm exec vitest …`
    if (words.some(w => w === runner.id || w.endsWith(`/${runner.id}`))) {
      return runner.label
    }
  }
  return undefined
}

/**
 * Every package script that runs `runner`.
 *
 * Returns ALL of them rather than guessing one. A repo commonly has
 * `test:unit` for `src/**` and `test:e2e` for `test/**`, and picking by a
 * heuristic (shortest name, first declared) sends the caller to the wrong
 * suite — worse than saying nothing, because it looks authoritative.
 * Verified against a real repo: a `src/` file "suggested" the e2e script.
 */
export function scriptsFor(
  scripts: Readonly<Record<string, string>>,
  runner: string,
): string[] {
  const token = runner === 'node --test' ? '--test' : runner
  return sortedStrings(
    Object.entries(scripts)
      .filter(([, body]) => body.includes(token))
      .map(([name]) => name),
  )
}

interface RepoPkg {
  readonly scripts: Record<string, string>
  readonly pm: 'npm' | 'pnpm'
}

/**
 * The repo's scripts plus its package manager. `npx` runs npm, so the refusal
 * lane and the suggested commands both hinge on this: a pnpm-pinned repo
 * (packageManager / devEngines / pnpm-lock.yaml) rejects npx outright.
 */
function readPkg(cwd: string): RepoPkg {
  const pkgPath = path.join(cwd, 'package.json')
  let pkg: {
    scripts?: Record<string, string> | undefined
    packageManager?: string | undefined
    devEngines?:
      | { packageManager?: { name?: string | undefined } | undefined }
      | undefined
  } = {}
  try {
    pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
  } catch {
    // Missing or unreadable — fail open with defaults.
  }
  const declared = pkg.packageManager ?? pkg.devEngines?.packageManager?.name
  const pm =
    declared?.startsWith('pnpm') ||
    (declared === undefined && existsSync(path.join(cwd, 'pnpm-lock.yaml')))
      ? 'pnpm'
      : 'npm'
  return { scripts: pkg.scripts ?? {}, pm }
}

// One level of script indirection: `test: "node .vowen/scripts/test.mts"`.
const WRAPPER_BINS = new Set(['bun', 'deno', 'node', 'tsx'])

// A wrapper file mentioning any of these OWNS test-running wholesale — which
// runner it picks per file is its dispatch business, so its package script
// then answers for every runner, `node --test` included.
const RUNNER_MENTION = /vitest|jest|mocha|ava|--test/

/**
 * The local script file a package script delegates to, when its body is a
 * bare `<bin> <file>.<ext> [args…]` invocation (leading VAR=val assignments
 * skipped). Anything richer — pipes, &&, flags first — is not a wrapper.
 */
export function delegatedTarget(body: string): string | undefined {
  const tokens = body.trim().split(/\s+/)
  let i = 0
  while (
    i < tokens.length &&
    /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i] as string)
  ) {
    i += 1
  }
  if (tokens.length - i < 2 || !WRAPPER_BINS.has(tokens[i] as string)) {
    return undefined
  }
  const target = tokens[i + 1] as string
  // A wrapper target is a JS/TS module end: .cjs, or an m?-prefixed .js/.ts
  // (.mjs/.mts/.js/.ts via the `m?` optional prefix). Alternations sorted
  // alphanumerically: cjs before the m?[jt]s form.
  return /\.(?:cjs|m?[jt]s)$/.test(target) ? target : undefined
}

// Only test-shaped scripts can wrapper-match: a `build`/`gen:*` script whose
// file merely MENTIONS a runner word (a comment, an import of a test helper)
// is not the repo's test law, and treating it as one floods the refusal with
// every script in the repo — the first version of this hop did exactly that.
const TEST_SHAPED_NAME = /^(?:test(?::|$)|.+:test(?::|$))/

/**
 * Scripts whose delegated wrapper file wraps a test runner. Bounded to one
 * hop, to test-shaped script names or target paths, and to scripts that ARE
 * wrappers; unreadable or runner-free wrappers match nothing (fail open).
 */
export function wrapperScriptsFor(
  scripts: Readonly<Record<string, string>>,
  cwd: string,
): string[] {
  const matches: string[] = []
  for (const [name, body] of Object.entries(scripts)) {
    const target = delegatedTarget(body)
    if (target === undefined) {
      continue
    }
    if (!TEST_SHAPED_NAME.test(name) && !target.includes('test')) {
      continue
    }
    try {
      const content = readFileSync(path.resolve(cwd, target), 'utf8')
      if (RUNNER_MENTION.test(content)) {
        matches.push(name)
      }
    } catch {
      // Missing/mid-install wrapper — nothing to point at.
    }
  }
  // Fresh copy; the hook bundle's engine floor is below Node 20, so toSorted()
  // is not available here.
  return sortedStrings(matches)
}

// The cwd a `cd` segment moves to. Anything unresolvable (cd ~, cd -, pushd)
// leaves cwd unchanged — fail open beats blocking on shell we cannot model.
function cdTargetDir(cmd: Command, cwd: string): string {
  const target = cmd.args[cmd.args.length - 1]
  if (target === undefined || target.startsWith('-')) {
    return cwd
  }
  return path.isAbsolute(target) ? target : path.resolve(cwd, target)
}

// Direct-fetch tools pull a runner from the network instead of the lockfile:
// npx (npm), `pnpm dlx`, bunx / `bun x`, `yarn dlx`. A pnpm-pinned repo rejects
// them by devEngines law (npm) or by policy (the lockfile is the only
// sanctioned source), so there is no direct-runner lane through any of them —
// even when no script matches, `pnpm exec` is the only direct path.
// Follow-up: cover pnpm 11's dlx shorthand once its exact form is confirmed.
function isDirectFetchInvocation(cmd: Command): boolean {
  return (
    // oxlint-disable-next-line vowen/no-npx-dlx -- detects these tools
    cmd.binary === 'npx' ||
    // oxlint-disable-next-line vowen/no-npx-dlx -- detects npx by path
    cmd.binary.endsWith('/npx') ||
    cmd.binary === 'bunx' ||
    cmd.binary.endsWith('/bunx') ||
    cmd.args[0] === 'dlx' ||
    (cmd.args[0] === 'x' && cmd.binary === 'bun')
  )
}

function renderDirectFetchRefusal(
  cmd: Command,
  runner: string,
  scripts: readonly string[],
  cwd: string,
): string {
  const invocation = cmd.args[0] ? `${cmd.binary} ${cmd.args[0]}` : cmd.binary
  const whichRepo =
    cwd === resolveProjectPath() ? 'this repo' : `the repo at ${cwd}`
  return [
    // oxlint-disable-next-line vowen/no-npx-dlx -- names banned tools
    verdictLine(
      'block',
      NAME,
      `refusing \`${invocation} ${runner}\` - direct-fetch tools (npx, pnpm dlx, bunx, yarn dlx) are not allowed: they bypass the lockfile, and ${whichRepo} is pnpm-pinned.`,
    ),
    '',
    ...(scripts.length
      ? [
          'The repo defines its own script for it:',
          '',
          ...scripts.map(name => `  pnpm run ${name}`),
          '',
        ]
      : [
          'No package script names this runner. The pnpm-native direct invocation:',
          '',
          `  pnpm exec ${runner} …`,
          '',
        ]),
    // oxlint-disable-next-line vowen/no-npx-dlx -- names banned tools
    '(devEngines rejects npm with EBADDEVENGINES; a direct-fetch tool',
    'also pulls a fresh, unpinned copy of the runner instead of the lockfile one.)',
  ].join('\n')
}

function renderRepoScriptRefusal(
  runner: string,
  scripts: readonly string[],
  pm: RepoPkg['pm'],
  cwd: string,
): string {
  const where =
    cwd === resolveProjectPath()
      ? 'this repo defines'
      : `the repo at ${cwd} defines`
  return [
    verdictLine(
      'block',
      NAME,
      `refusing a direct \`${runner}\` run - ${where} its own script for it.`,
    ),
    '',
    ...scripts.map(name => `  ${pm} run ${name}`),
    '',
    ...(scripts.length > 1
      ? ['Pick the one whose glob covers the files you mean — they differ.', '']
      : []),
    "A repo's runner is not inferable from the file extension, the directory",
    'name, or from a sibling repo, and the script encodes the config path,',
    'setup files, flags and env that a hand-written invocation does not.',
    'Guessing produces output that reads as a defect in the CODE rather than',
    'an error in the command — e.g. vitest reporting "No test suite found"',
    'for a file whose repo runs it under node:test.',
    '',
    'To run a subset, pass the path through the script:',
    `  ${pm} run ${scripts[0]} -- <path>`,
  ].join('\n')
}

const check = bashGuard(command => {
  // Track `cd` so a command DRIVING another repo (`cd <repo> && npx vitest`)
  // is judged against THAT repo's scripts, not the session's project dir —
  // the runner reads package.json from wherever it would execute. Real
  // incident: a communique-hosted session ran `node --test` against
  // vowen suites via an in-command cd; the session repo (Rust, no
  // package.json scripts) had nothing to point at, so the guard allowed a
  // wrong-runner invocation that produced "reads as a code defect" output.
  // Anything unresolvable (cd ~, cd -, pushd) leaves cwd unchanged — fail
  // open beats blocking on shell we cannot model.
  let cwd = resolveProjectPath()
  for (const cmd of parseCommands(command)) {
    if (cmd.binary === 'cd') {
      cwd = cdTargetDir(cmd, cwd)
      continue
    }
    const runner = directRunner([cmd.binary, ...cmd.args])
    if (!runner) {
      continue
    }
    const { scripts: repoScripts, pm } = readPkg(cwd)
    let scripts = scriptsFor(repoScripts, runner)
    if (!scripts.length) {
      // The repo hides its runner behind a wrapper (`node scripts/…test…`)
      // whose body never names it — follow one hop before giving up.
      scripts = wrapperScriptsFor(repoScripts, cwd)
    }
    if (isDirectFetchInvocation(cmd) && pm === 'pnpm') {
      return block(renderDirectFetchRefusal(cmd, runner, scripts, cwd))
    }
    if (!scripts.length) {
      // Nothing better to point at — do not strand the caller.
      continue
    }
    return block(renderRepoScriptRefusal(runner, scripts, pm, cwd))
  }
  return undefined
})

export const hook = defineHook({
  bypass: ['direct-test-runner'],
  bypassMode: 'manual',
  bypassOptional: true,
  check,
  event: 'PreToolUse',
  global: true,
  matcher: ['Bash'],
  triggers,
  type: 'guard',
})

void runHook(hook, import.meta.url)
