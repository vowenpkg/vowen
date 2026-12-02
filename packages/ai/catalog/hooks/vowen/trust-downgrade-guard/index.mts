#!/usr/bin/env node
// Claude Code PreToolUse hook — trust-downgrade-guard.
//
// Blocks any action that WEAKENS a supply-chain trust gate unless the
// user has typed `Allow trust-downgrade bypass` — and the bypass is
// SINGLE-USE, never persisted (each prior downgrade this session
// consumes one phrase occurrence, like release-workflow-guard's
// per-dispatch model).
//
// Two trigger surfaces:
//
//   1. Bash commands that relax a policy at invocation time:
//      - `--config.trustPolicy=trust-all` (or any non-`no-downgrade`
//        value): disables pnpm's package-takeover protection.
//      - `--config.minimumReleaseAge=0` / `--no-verify-store-integrity`
//        / `--config.dangerouslyAllowAllBuilds` style relaxations.
//      - npm `--dangerously-allow-all-scripts`, `ignore-scripts=false`
//        flips on install.
//
//   2. Edit/Write that weakens a policy file:
//      - removing or downgrading `trustPolicy: no-downgrade` in
//        pnpm-workspace.yaml (to `trust-all` / `trust` / deleting it).
//      - deleting `blockExoticSubdeps: true`.
//      - lowering `minimumReleaseAge` below the vowen floor (10080).
//      - lowering the npm `.npmrc` `min-release-age` (days) below its floor —
//        the npm-side parallel of the pnpm `minimumReleaseAge` soak.
//
// The Bash surface AST-parses the command via _shared/shell-command.mts
// per the no-command-regex-in-hooks rule, and inspects the pnpm/npm
// segment args, so a downgrade flag can't be smuggled behind a `&&`
// chain, quoting, or `$(…)` substitution, and a flag mentioned inside an
// unrelated quoted string never false-fires.
//
// Why this exists (incident 2026-05-27): an agent ran
// `pnpm install --config.trustPolicy=trust-all` to force a lockfile
// refresh past a stale-entry rejection — disabling the no-downgrade
// takeover protection to make a command succeed. The correct fix was
// to add the soak/exclude entry and re-resolve, never to relax the
// policy. CLAUDE.md "Never weaken a supply-chain trust gate" states
// the rule; this hook enforces it.
//
// Single-use bypass rationale: a persisted bypass (env var, or a phrase
// that authorizes every future downgrade in the session) is itself a
// trust downgrade. Each downgrade must be individually authorized.
//
// Verdict:
//   block — a trust downgrade without an unconsumed bypass phrase.
//   undefined — allowed (not a downgrade, or an unconsumed bypass is
//       present), and on any hook error (fail-open via runGuard).
//
// Reads a PreToolUse JSON payload (via runGuard):
//   { "tool_name": "Bash" | "Edit" | "Write" | "MultiEdit",
//     "tool_input": { "command"? , "file_path"?, "content"?, "new_string"? },
//     "transcript_path": "/.../session.jsonl" }

import { readFileSync } from 'node:fs'
import path from 'node:path'

import { block, defineHook, runHook } from '../_shared/guard.mts'
import type { GuardResult } from '../_shared/guard.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'
import { commandsFor, parseCommands } from '../_shared/shell/command.mts'
import {
  detectNpmrcMinReleaseAgeDowngrade,
  MIN_RELEASE_AGE_MINUTES,
} from '../_shared/trust-gates.mts'
import { bypassPhraseRemaining } from '../_shared/transcript.mts'

const BYPASS_PHRASE = 'Allow trust-downgrade bypass'

// Vowen minimumReleaseAge floor (minutes) — 7 days. A lower value is a
// downgrade. Owned by _shared/trust-gates.mts so the hook, the npm-key
// detector, and the commit-time check never disagree on the number.
const MIN_RELEASE_AGE_FLOOR = MIN_RELEASE_AGE_MINUTES

// Package managers whose flags can relax a trust gate at invocation time.
const TRUST_GATE_MANAGERS = ['pnpm', 'npm'] as const

// Split an arg token into its flag name and inline value. `--config.x=y`
// → ['--config.x', 'y']; `--no-verify-store-integrity` → [that, undefined].
function splitFlag(arg: string): { name: string; value: string | undefined } {
  const eq = arg.indexOf('=')
  return eq > 0
    ? { name: arg.slice(0, eq), value: arg.slice(eq + 1) }
    : { name: arg, value: undefined }
}

// The value for a flag, whether inline (`--flag=v`) or the next arg token
// (`--flag v`). Returns undefined when no value follows.
function valueOf(
  args: readonly string[],
  index: number,
  inlineValue: string | undefined,
): string | undefined {
  if (inlineValue !== undefined) {
    return inlineValue
  }
  const next = args[index + 1]
  return next !== undefined && !next.startsWith('-') ? next : undefined
}

// Inspect ONE parsed pnpm/npm command segment's args for a downgrade flag.
// AST-based, per the no-command-regex-in-hooks rule: the command line is
// tokenized by _shared/shell-command.mts first, so `&&` chains, quoting, and
// `$(…)` substitution can't smuggle a flag past us, and a flag mentioned
// inside an unrelated quoted string, a commit message, a grep arg, is not a
// segment arg and never matches.
// `pnpm config set <key> <value>` is the persisted-config form of a flag.
function persistedConfigDowngrade(args: readonly string[]): string | undefined {
  if (args[0] !== 'config' || args[1] !== 'set') {
    return undefined
  }
  const key = args[2]
  const value = args[3]
  if (
    key === 'trustPolicy' &&
    value !== undefined &&
    value !== 'no-downgrade'
  ) {
    return 'trustPolicy override to a value other than no-downgrade'
  }
  if (key === 'minimumReleaseAge' && Number(value) === 0) {
    return 'minimumReleaseAge override to 0'
  }
  return undefined
}

// The two `--config.<key>=<value>` flags whose DOWNGRADE depends on the value,
// plus the catch-all `--config.dangerously*` family.
function configFlagDowngrade(
  args: readonly string[],
  index: number,
  name: string,
  inline: string | undefined,
): string | undefined {
  if (
    name === '--config.trust-policy' ||
    name === '--config.trustPolicy' ||
    name === '--trust-policy'
  ) {
    const value = valueOf(args, index, inline)
    return value !== undefined && value !== 'no-downgrade'
      ? 'trustPolicy override to a value other than no-downgrade'
      : undefined
  }
  if (name === '--config.minimumReleaseAge') {
    return Number(valueOf(args, index, inline)) === 0
      ? 'minimumReleaseAge override to 0'
      : undefined
  }
  if (name.startsWith('--config.dangerously') && inline === 'true') {
    return '--config.dangerously* = true'
  }
  return undefined
}

// The bare escape-hatch flags, where the flag NAME alone is the downgrade
// (`--ignore-scripts` excepted: only `=false` weakens anything).
function escapeHatchFlagDowngrade(
  args: readonly string[],
  index: number,
  name: string,
  inline: string | undefined,
): string | undefined {
  switch (name) {
    case '--trust-lockfile':
    case '--config.trust-lockfile':
    case '--config.trustLockfile':
      return inline === 'false'
        ? undefined
        : 'trust-lockfile skips verification'
    case '--no-verify-store-integrity':
      return '--no-verify-store-integrity'
    case '--dangerously-allow-all-scripts':
    case '--dangerously-allow-all-builds':
      return '--dangerously-allow-all-* escape hatch'
    case '--ignore-scripts':
    case '-ignore-scripts':
      return valueOf(args, index, inline) === 'false'
        ? 'ignore-scripts=false'
        : undefined
    default:
      return undefined
  }
}

function downgradeFlagInArgs(args: readonly string[]): string | undefined {
  const persisted = persistedConfigDowngrade(args)
  if (persisted) {
    return persisted
  }
  for (let i = 0, { length } = args; i < length; i += 1) {
    const { name, value: inline } = splitFlag(args[i]!)
    const hit =
      configFlagDowngrade(args, i, name, inline) ??
      escapeHatchFlagDowngrade(args, i, name, inline)
    if (hit) {
      return hit
    }
  }
  return undefined
}

export function detectBashDowngrade(command: string): string | undefined {
  // Cheap gate: if the command names no trust-gate manager AND no bare
  // downgrade flag, skip the tokenize. `parseCommands` returns segments whose
  // binary is the resolved manager; a `$VAR`-sourced binary collapses to ''
  // and is handled by also scanning every segment's args below.
  const commands = parseCommands(command)
  for (const manager of TRUST_GATE_MANAGERS) {
    for (const cmd of commandsFor(command, manager)) {
      const hit = downgradeFlagInArgs(cmd.args)
      if (hit) {
        return hit
      }
    }
  }
  // A downgrade flag on a variable-sourced or unrecognized binary (e.g.
  // `$PM install --no-verify-store-integrity`) still disables the gate —
  // scan args of any segment whose binary we could not resolve.
  for (const cmd of commands) {
    if (cmd.binary === 'npm' || cmd.binary === 'pnpm') {
      continue
    }
    if (cmd.binary === '' || cmd.viaVariable) {
      const hit = downgradeFlagInArgs(cmd.args)
      if (hit) {
        return hit
      }
    }
  }
  return undefined
}

// Is the edited file a supply-chain policy file we gate?
function isPolicyFile(filePath: string): boolean {
  const base = path.basename(filePath)
  return base === '.npmrc' || base === 'pnpm-workspace.yaml'
}

// Inspect the NEW text an Edit/Write would write. We can only see the
// replacement fragment (Edit `new_string`) or full `content` (Write),
// not the resulting whole file — so we flag the *removal/weakening
// shapes* that appear in the new text, and, for Write, the absence of
// the no-downgrade line when the file is being rewritten wholesale.
// Weakening shapes visible in the replacement fragment alone: a value set to
// something the policy forbids. A deletion is invisible here and is caught at
// commit time by `trust-gates-are-not-weakened.mts`, which sees before+after.
function policyFragmentDowngrade(
  filePath: string,
  newText: string,
): string | undefined {
  // A fragment that sets trustPolicy to a non-no-downgrade value.
  if (/trustPolicy\s*:\s*(?!no-downgrade\b)\S+/i.test(newText)) {
    return 'trustPolicy set to a value other than no-downgrade'
  }
  // Lowering minimumReleaseAge below the floor.
  const lowered = /minimumReleaseAge\s*:\s*(?<value>\d+)/i.exec(newText)
  if (lowered && Number(lowered.groups!['value']) < MIN_RELEASE_AGE_FLOOR) {
    return `minimumReleaseAge lowered below the ${MIN_RELEASE_AGE_FLOOR} floor`
  }
  // npm's `.npmrc` `min-release-age` (days) is the npm-side soak — a parallel
  // gate to pnpm's `minimumReleaseAge`. A fragment that sets it below the day
  // floor is the npm equivalent downgrade.
  if (path.basename(filePath) === '.npmrc') {
    return detectNpmrcMinReleaseAgeDowngrade('', newText)
  }
  return undefined
}

// The lines a whole pnpm-workspace.yaml must still carry after a wholesale
// Write. Dropping either one makes the gate vanish silently.
const REQUIRED_WORKSPACE_LINES: ReadonlyArray<
  readonly [pattern: RegExp, label: string]
> = [
  [/trustPolicy\s*:\s*no-downgrade\b/i, 'trustPolicy: no-downgrade'],
  [/blockExoticSubdeps\s*:\s*true\b/i, 'blockExoticSubdeps: true'],
]

// A wholesale Write of pnpm-workspace.yaml that drops a required gate line is
// a downgrade. Only a full body can prove an absence, so an Edit fragment with
// no `content` is never judged here.
function rewrittenWorkspaceDowngrade(
  toolName: string,
  filePath: string,
  newText: string,
  fullContent: string | undefined,
): string | undefined {
  if (
    (toolName !== 'Write' && fullContent === undefined) ||
    path.basename(filePath) !== 'pnpm-workspace.yaml'
  ) {
    return undefined
  }
  const body = fullContent ?? newText
  if (!body) {
    return undefined
  }
  for (const [pattern, label] of REQUIRED_WORKSPACE_LINES) {
    if (!pattern.test(body)) {
      return `pnpm-workspace.yaml rewritten without \`${label}\``
    }
  }
  return undefined
}

export function detectEditDowngrade(
  toolName: string,
  filePath: string,
  newText: string,
  fullContent: string | undefined,
): string | undefined {
  if (!isPolicyFile(filePath)) {
    return undefined
  }
  return (
    policyFragmentDowngrade(filePath, newText) ??
    rewrittenWorkspaceDowngrade(toolName, filePath, newText, fullContent)
  )
}

// Count prior trust-downgrade actions in the assistant tool-use history
// — each consumes one bypass-phrase occurrence, single-use semantics.
// Mirrors release-workflow-guard's countPriorDispatches.
// The text an Edit/Write would put on disk. Write carries the whole `content`;
// Edit carries only the `new_string` fragment. Only a whole body can prove a
// line is ABSENT, so `fullContent` stays undefined for a fragment.
function editedPolicyText(input: {
  content?: unknown | undefined
  new_string?: unknown | undefined
}): { fullContent: string | undefined; newText: string } {
  const fullContent =
    typeof input.content === 'string' ? input.content : undefined
  const fragment = typeof input.new_string === 'string' ? input.new_string : ''
  return { fullContent, newText: fragment || fullContent || '' }
}

// Whether one recorded tool use performed a trust downgrade.
function isDowngradeToolUse(
  name: string,
  input: Record<string, unknown>,
): boolean {
  if (name === 'Bash') {
    const command = input['command']
    return (
      typeof command === 'string' && detectBashDowngrade(command) !== undefined
    )
  }
  if (name !== 'Edit' && name !== 'MultiEdit' && name !== 'Write') {
    return false
  }
  const filePath = input['file_path']
  if (typeof filePath !== 'string') {
    return false
  }
  const { fullContent, newText } = editedPolicyText(input)
  return detectEditDowngrade(name, filePath, newText, fullContent) !== undefined
}

// The assistant turn's content parts, or undefined for any line that is not a
// parsable assistant event.
function assistantContentParts(line: string): unknown[] | undefined {
  if (!line) {
    return undefined
  }
  let evt: unknown
  try {
    evt = JSON.parse(line)
  } catch {
    return undefined
  }
  if (
    !evt ||
    typeof evt !== 'object' ||
    (evt as Record<string, unknown>)['type'] !== 'assistant'
  ) {
    return undefined
  }
  const msg = (evt as { message?: unknown | undefined }).message
  const content =
    msg !== null && typeof msg === 'object'
      ? (msg as { content?: unknown | undefined }).content
      : undefined
  return Array.isArray(content) ? content : undefined
}

function downgradesInParts(content: readonly unknown[]): number {
  let count = 0
  for (let i = 0, { length } = content; i < length; i += 1) {
    const part = content[i]!
    if (!part || typeof part !== 'object') {
      continue
    }
    const name = (part as { name?: unknown | undefined }).name
    const input = (part as { input?: unknown | undefined }).input
    if (typeof name !== 'string' || !input || typeof input !== 'object') {
      continue
    }
    if (isDowngradeToolUse(name, input as Record<string, unknown>)) {
      count += 1
    }
  }
  return count
}

export function countPriorDowngrades(
  transcriptPath: string | undefined,
): number {
  if (!transcriptPath) {
    return 0
  }
  let raw: string
  try {
    raw = readFileSync(transcriptPath, 'utf8')
  } catch {
    return 0
  }
  let count = 0
  const lines = raw.split(/\r?\n/)
  for (let j = 0, { length: jlen } = lines; j < jlen; j += 1) {
    const content = assistantContentParts(lines[j]!)
    if (content) {
      count += downgradesInParts(content)
    }
  }
  return count
}

// The downgrade THIS tool call would perform, named for the block message.
function downgradeInToolCall(
  tool: string | undefined,
  input: ToolCallPayload['tool_input'],
): string | undefined {
  if (tool === 'Bash') {
    const command = input?.command
    return typeof command === 'string' && command.trim()
      ? detectBashDowngrade(command)
      : undefined
  }
  if (tool !== 'Edit' && tool !== 'MultiEdit' && tool !== 'Write') {
    return undefined
  }
  const filePath = input?.file_path
  if (typeof filePath !== 'string' || !filePath) {
    return undefined
  }
  const { fullContent, newText } = editedPolicyText(input ?? {})
  return detectEditDowngrade(tool, filePath, newText, fullContent)
}

export const check = (payload: ToolCallPayload): GuardResult => {
  const downgrade = downgradeInToolCall(payload.tool_name, payload.tool_input)
  if (!downgrade) {
    return undefined
  }

  // Single-use bypass: total phrase occurrences minus prior downgrades
  // already performed this session. > 0 means an unconsumed phrase
  // authorizes THIS one.
  const prior = countPriorDowngrades(payload.transcript_path)
  const remaining = bypassPhraseRemaining(
    payload.transcript_path,
    BYPASS_PHRASE,
    prior,
  )
  if (remaining > 0) {
    return undefined
  }

  return block(
    [
      `trust-downgrade-guard: Blocked ${downgrade} - this weakens a supply-chain trust gate (package-takeover / malicious-install protection); disabling the policy to make a command succeed is never the fix.`,
      'fix: if a stale lockfile is being rejected, add the soak/exclude entry for the specific version and re-resolve - keep the policy.',
    ].join('\n'),
  )
}

export const hook = defineHook({
  bypass: ['trust-downgrade'],
  bypassMode: 'manual',
  check,
  event: 'PreToolUse',
  matcher: ['Bash', 'Edit', 'MultiEdit', 'Write'],
  type: 'guard',
})
void runHook(hook, import.meta.url)
