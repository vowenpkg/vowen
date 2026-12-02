#!/usr/bin/env node
// Claude Code PreToolUse hook — no-shell-injection-bypass-guard.
//
// The vowen's Bash defenses are command allowlists (`Bash(curl:*)` deny rules)
// and AST `findInvocation` guards that key off the *base command*. A handful of
// shell constructs route around all of them by hiding or rewriting the command
// the parser sees. They have no legitimate vowen use, so this hook blocks them:
//
//   1. Zsh EQUALS expansion — `=cmd` at word start expands to `$(which cmd)`.
//      `=curl denied.com` runs `/usr/bin/curl denied.com`, but a `Bash(curl:*)`
//      deny never fires because the parser's base command is `=curl`, not
//      `curl`. The single most effective allowlist bypass.
//   2. Process substitution — `<(...)`, `>(...)`, `=(...)` run an arbitrary
//      inner command whose name no allowlist inspects.
//   3. Zsh-module exfil / exec / file-IO builtins — `zmodload` (loads
//      zsh/net/tcp, zsh/system, zsh/zpty, zsh/files) plus the builtins it
//      enables (`ztcp` network exfil, `zpty` command exec, `sysopen`/`sysread`/
//      `syswrite`/`sysseek` raw file IO that bypass binary checks), and
//      `emulate -c`, an eval-equivalent. Blocked as defense-in-depth.
//
// NOT blocked: `$(...)` / `${...}` / backtick substitution — legitimate and
// common in vowen Bash (e.g. `$(git symbolic-ref ...)` in the default-branch
// recipe). This hook targets only the evasion-only forms.
//
// Detection is AST-based (the vowen shell parser — parseShell / parseCommands),
// not raw-string regex, per `no-command-regex-in-hooks-guard`. Lifted from the
// Claude Code client's BashTool/bashSecurity.ts threat model.
//
// Exit codes: 0 — pass; 2 — block. Fails open on a malformed payload.

import { parseShell } from '../_shared/shell/parse.mts'

import { bashGuard, block, defineHook, runHook } from '../_shared/guard.mts'
import type { GuardResult } from '../_shared/guard.mts'
import { parseCommands } from '../_shared/shell/command.mts'

// Pre-flight skip set: the dispatcher imports this guard only when the raw
// command contains at least one of these substrings. Every block path requires
// one — `=` (EQUALS expansion `=cmd` whose binary starts with `=`, and the
// zsh `=(` proc-sub), `(` (all process-substitution forms `<(` / `>(` / `=(`
// place a `(` in the stream), and each zsh-module builtin name appears verbatim
// as the base command. A command containing none of these can never block.
export const triggers: readonly string[] = [
  '(',
  '=',
  'emulate',
  'sysopen',
  'sysread',
  'sysseek',
  'syswrite',
  'zmodload',
  'zpty',
  'ztcp',
]

// Single-token process-substitution op markers the parser collapses into one
// op entry (e.g. `<(` from `diff <(cat a) b`). The `>(` and `=(` forms do NOT
// collapse — the parser splits them (`> >(` → `>` `>` `(`; `=(` → word `=`
// then `(`), so those are detected by the adjacency scan in
// processSubstitutionBypass, not from this set.
const SUBSTITUTION_OPS = new Set(['<(', '=(', '>('])

// Zsh module loader + the builtins it enables — network exfil, command exec,
// raw file IO that bypass binary checks.
const ZSH_MODULE_BUILTINS = new Set([
  'emulate',
  'sysopen',
  'sysread',
  'sysseek',
  'syswrite',
  'zmodload',
  'zpty',
  'ztcp',
])

// A shell-quote operator entry, `{ op: '<(' }`.
function isOpEntry(entry: unknown): entry is { op: string } {
  return typeof entry === 'object' && entry !== null && 'op' in entry
}

// True when `entry` is the op `op`.
function isOp(entry: unknown, op: string): boolean {
  return isOpEntry(entry) && entry.op === op
}

// The bypass found in `command`, or undefined when clean. Pure — the test
// drives it directly. Uses the vowen shell parser; on a parse failure returns
// undefined (fail-open — a string we can't parse isn't a confirmed bypass).
// A heredoc introducer at the head of a slice: `<<WORD`, `<<-WORD`,
// `<<'WORD'`, `<<"WORD"`. Anchored, so the caller controls WHERE it may match.
const HEREDOC_INTRODUCER_RE = /^<<-?[ \t]*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/

/**
 * The heredoc delimiter words `line` opens, in order. Quote state is tracked so
 * a `<<` inside a string (`echo "a << b"`) never counts — treating one as an
 * introducer would swallow the following lines and could hide a real bypass in
 * them. A `<<<` herestring is not a heredoc and is skipped.
 */
export function heredocDelimitersOf(line: string): string[] {
  const delimiters: string[] = []
  let quote = ''
  for (let i = 0, { length } = line; i < length; i += 1) {
    const char = line[i]!
    if (char === '\\') {
      i += 1
      continue
    }
    if (quote) {
      if (char === quote) {
        quote = ''
      }
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      continue
    }
    if (char !== '<' || line.charCodeAt(i + 1) !== 60 /* '<' */) {
      continue
    }
    if (line.charCodeAt(i + 2) === 60 /* '<' */) {
      i += 2
      continue
    }
    const match = HEREDOC_INTRODUCER_RE.exec(line.slice(i))
    if (!match) {
      continue
    }
    delimiters.push(match[2]!)
    i += match[0].length - 1
  }
  return delimiters
}

/**
 * `command` with every heredoc BODY removed, introducer line kept.
 *
 * A heredoc body is DATA the shell hands to a command's stdin; it is never
 * parsed as shell syntax. The tokenizer below has no heredoc model, so body
 * text lexed as ops: a JS arrow function `(k, v) => (k)` in a body became the
 * word `=` plus the op `>` plus the op `(`, which read as the `=(` / `>(`
 * process-substitution forms and blocked an entirely ordinary file write.
 */
export function stripHeredocBodies(command: string): string {
  if (!command.includes('<<')) {
    return command
  }
  const lines = command.split(/\r?\n/)
  const kept: string[] = []
  // Delimiters awaiting their terminator line, in the order they were opened.
  const pending: string[] = []
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    if (pending.length > 0) {
      // `<<-` permits a tab-indented terminator, so compare trimmed.
      if (line.trim() === pending[0]) {
        pending.shift()
      }
      continue
    }
    kept.push(line)
    pending.push(...heredocDelimitersOf(line))
  }
  return kept.join('\n')
}

export function shellInjectionBypass(rawCommand: string): string | undefined {
  const command = stripHeredocBodies(rawCommand)
  let commands
  try {
    commands = parseCommands(command)
  } catch {
    /* c8 ignore start - parseCommands wraps parseShell in its own try/catch and returns [] on error; this branch is structurally unreachable */
    return undefined
    /* c8 ignore stop */
  }
  for (let i = 0, { length } = commands; i < length; i += 1) {
    const cmd = commands[i]!
    // Zsh EQUALS expansion: the base command literally starts with `=`.
    if (/^=[a-zA-Z_]/.test(cmd.binary)) {
      return `Zsh EQUALS expansion \`${cmd.binary}\` (dodges command allowlists — expands to \`$(which ${cmd.binary.slice(1)})\`)`
    }
    // Zsh-module builtin as the base command (zmodload, ztcp, …).
    if (ZSH_MODULE_BUILTINS.has(cmd.binary)) {
      // `emulate` is only dangerous with -c (eval-equivalent); a bare
      // `emulate zsh` shell-mode switch is fine.
      if (cmd.binary === 'emulate' && !cmd.args.includes('-c')) {
        continue
      }
      return `zsh-module builtin \`${cmd.binary}\` (network exfil / command exec / raw file IO that bypasses binary checks)`
    }
  }
  // Process substitution: scan the raw parser ops (parseCommands collapses them
  // into segment boundaries, so check the op stream directly).
  return processSubstitutionBypass(command)
}

function processSubstitutionBypass(command: string): string | undefined {
  let entries: unknown[]
  try {
    entries = parseShell(command) as unknown[]
  } catch {
    /* c8 ignore start - parseShell (shell-quote) does not throw on any observed input; this catch is a defensive backstop */
    return undefined
    /* c8 ignore stop */
  }
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const entry = entries[i]
    // Single-token form: the parser collapsed `<(` into one op entry. (Only
    // `<(` collapses this way; `>(`/`=(` arrive split — handled below.)
    if (isOpEntry(entry) && SUBSTITUTION_OPS.has(entry.op)) {
      return `process substitution \`${entry.op})\` (runs an inner command no allowlist inspects)`
    }
    // Split form: an opening `(` whose immediately-preceding token marks it as
    // a process substitution rather than a subshell or command substitution.
    //   - `>(tee …)`  → parser emits `{op:'>'}` then `{op:'('}`, output proc-sub
    //   - `=(sort …)` → parser emits the WORD `=` then `{op:'('}`, zsh proc-sub
    // We must NOT flag the lookalikes the parser tokenizes the same shape as:
    //   - `$(…)` command substitution → `(` preceded by the WORD `$` (allowed)
    //   - a bare subshell `(…)` → `(` at position 0 / not preceded by `>`|`=`
    if (isOp(entry, '(') && i > 0) {
      const prev = entries[i - 1]
      const isOutputProcSub = isOp(prev, '>') || isOp(prev, '<')
      const isZshEqualsProcSub = prev === '='
      if (isOutputProcSub || isZshEqualsProcSub) {
        const form = isZshEqualsProcSub ? '=(' : '>('
        return `process substitution \`${form})\` (runs an inner command no allowlist inspects)`
      }
    }
  }
  return undefined
}

export const check = bashGuard((command): GuardResult => {
  const bypass = shellInjectionBypass(command)
  if (!bypass) {
    return undefined
  }
  return block(
    [
      `no-shell-injection-bypass-guard: command-allowlist bypass detected - ${bypass}.`,
      'fix: rewrite the command without this construct; `$(...)`, `${...}`, and backticks stay allowed.',
    ].join('\n'),
  )
})

export const hook = defineHook({
  bypass: ['shell-injection'],
  check,
  event: 'PreToolUse',
  matcher: ['Bash'],
  triggers,
  type: 'guard',
})
void runHook(hook, import.meta.url)
