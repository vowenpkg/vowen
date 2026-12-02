#!/usr/bin/env node
// Claude Code PreToolUse hook — use-the-script-guard.
//
// Blocks a raw `node <file>` call when package.json already wraps that file in
// a script. The wrapper is the operation; the file is an implementation detail
// of it.
//
// Why a BLOCK and not a nudge: the raw call usually works, which is exactly the
// problem. It works while skipping whatever the wrapper added — a preflight, an
// env pin, a receipt, an argument the script bakes in — and the skip stays
// silent until the thing the wrapper existed to prevent happens. A nudge that
// can be read past is not a rule; it is a suggestion with a paper trail.
//
// Measured, not theorized: one session ran `node .vowen/scripts/lint.mts`,
// `node .vowen/scripts/format.mts` and `node .vowen/scripts/check/*.mts` dozens
// of times while `pnpm run lint`, `pnpm run format` and `pnpm run check` sat
// unused beside them.
//
// The map is DERIVED from package.json (`_shared/script-inventory.mts`), never
// hand-listed, so it cannot fall behind the scripts it speaks for.
//
// Reads a Claude Code PreToolUse JSON payload from stdin:
//   { "tool_name": "Bash", "tool_input": { "command": "..." }, ... }
//
// Exit codes:
//   0 — pass: not Bash, no wrapped script invoked, or already routed.
//   2 — block, naming the `pnpm run <name>` to use instead.

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { normalizePath } from '../_shared/normalize-path.mts'

import {
  getMcpProvider,
  MCP_CLIENTS,
  MCP_PROVIDER_NAMES,
} from '../../../../../../.vowen/scripts/mcp/providers.mts'

import { bashGuard, block, defineHook, runHook } from '../_shared/guard.mts'
import { PACKAGE_MANAGERS } from '../_shared/package/managers.mts'
import { resolveRepoRoot } from '../_shared/repo/root.mts'
import {
  findRawScriptInvocation,
  parseScriptInventory,
} from '../_shared/script/inventory.mts'
import { commandsFor } from '../_shared/shell/command.mts'

import type { ScriptWrapper } from '../_shared/script/inventory.mts'

const MCP_CLIENT_VALUE_FLAGS = new Set([
  '--cd',
  '--config',
  '--disable',
  '--enable',
  '--log-level',
  '--profile',
  '-c',
  '-C',
  '-p',
])

/**
 * The `scripts` block of the repo's package.json, or an empty map when it
 * cannot be read.
 *
 * An unreadable manifest yields NO redirects rather than a throw: a hook that
 * throws is one the dispatcher swallows, and a guard that silently stops
 * guarding is worse than one that visibly does nothing.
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

/**
 * True when `command` already routes through a package manager.
 *
 * `pnpm run lint` does spawn `node .vowen/scripts/lint.mts`, but that spawn is
 * a child process and never reaches this hook. What reaches it is the text the
 * agent typed, so a `pnpm`/`npm`/`yarn` head means the wrapper was used.
 */
export function routesThroughPackageManager(command: string): boolean {
  for (let i = 0, { length } = PACKAGE_MANAGERS; i < length; i += 1) {
    if (commandsFor(command, PACKAGE_MANAGERS[i]!).length > 0) {
      return true
    }
  }
  return false
}

export function removedMcpConnectFlag(command: string): string | undefined {
  const removedFlags = ['--client', '--timeout-ms']
  for (let i = 0, { length } = PACKAGE_MANAGERS; i < length; i += 1) {
    const manager = PACKAGE_MANAGERS[i]!
    for (const invocation of commandsFor(command, manager)) {
      const scriptIndex = invocation.args.indexOf('mcp')
      if (
        scriptIndex < 0 ||
        !invocation.args
          .slice(0, scriptIndex)
          .every(arg => arg === 'run' || arg.startsWith('-'))
      ) {
        continue
      }
      const flag = invocation.args
        .slice(scriptIndex + 1)
        .find(arg => removedFlags.includes(arg.split('=')[0]!))
      if (flag) {
        return flag.split('=')[0]
      }
    }
  }
  return undefined
}

export function directMcpLoginServer(command: string): string | undefined {
  for (const client of MCP_CLIENTS) {
    const action = client === 'opencode' ? 'auth' : 'login'
    for (const invocation of commandsFor(command, client)) {
      const args = mcpClientArguments(invocation.args)
      if (args[0] !== 'mcp' || args[1] !== action || args.length < 3) {
        continue
      }
      const serverName = mcpLoginPositionalServer(args.slice(2))
      const providerName = MCP_PROVIDER_NAMES.find(
        provider => getMcpProvider(provider).serverName === serverName,
      )
      if (
        providerName !== undefined &&
        getMcpProvider(providerName).clients[client].kind === 'oauth'
      ) {
        return getMcpProvider(providerName).serverName
      }
    }
  }
  return undefined
}

function mcpClientArguments(args: readonly string[]): readonly string[] {
  let index = 0
  while (args[index]?.startsWith('-')) {
    const arg = args[index]!
    index += MCP_CLIENT_VALUE_FLAGS.has(arg) ? 2 : 1
    if (arg === '--') {
      break
    }
  }
  return args.slice(index)
}

function mcpLoginPositionalServer(args: readonly string[]): string | undefined {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!
    if (arg === '--') {
      return args[index + 1]
    }
    if (arg === '--scopes') {
      index += 1
    } else if (!arg.startsWith('-')) {
      return arg
    }
  }
  return undefined
}

/**
 * The wrapper a raw command went around, or undefined.
 */
// Script trees a raw `node` call may reach directly.
//
// The wrapper normally earns its place: `pnpm run x` fires the `prepare`
// lifecycle that materializes the vowen payload, so the raw call can run
// against a stale tree. That trade is wrong for a long-lived supervisor. The
// balancer's service and proxy are spawned repeatedly, including from inside
// other tooling, and each `pnpm run` pays a full resolve-and-prepare cycle —
// tens of seconds on this workspace — to reach an entry point that reads no
// materialized payload.
//
// Keep this NARROW. Every entry is a place the guard stops protecting, so a
// tree belongs here only when the wrapper's prepare step buys it nothing.
const RAW_CALL_EXEMPT_PREFIXES: readonly string[] = [
  '.vowen/scripts/ai/balancer/',
]

/**
 * Whether a raw `node <script>` call on this path is sanctioned.
 *
 * `normalizePath` first: the comparison is separator-sensitive and a Windows
 * command arrives with backslashes.
 */
export function isRawCallExempt(scriptPath: string): boolean {
  const normalized = normalizePath(scriptPath)
  return RAW_CALL_EXEMPT_PREFIXES.some(prefix => normalized.includes(prefix))
}

export function wrapperBypassed(
  command: string,
  scripts: Readonly<Record<string, string>>,
): ScriptWrapper | undefined {
  return findRawScriptInvocation(
    command,
    parseScriptInventory(scripts).filter(
      wrapper => !isRawCallExempt(wrapper.scriptPath),
    ),
  )
}

/**
 * The block text for a bypassed wrapper.
 */
export function bypassedWrapperBlock(wrapper: ScriptWrapper): string {
  const baked = wrapper.bakedArgs.length
    ? ` (the wrapper also passes ${wrapper.bakedArgs.join(' ')})`
    : ''
  return [
    `use-the-script-guard: \`${wrapper.scriptPath}\` is wrapped by \`pnpm run ${wrapper.name}\`.`,
    `saw: a raw node call, which skips what the wrapper adds${baked}`,
    `fix: pnpm run ${wrapper.name}`,
  ].join('\n')
}

/**
 * The repo whose `scripts` block governs this command.
 *
 * A command may name a file in ANOTHER repo — `node
 * /abs/other-repo/scripts/x.mts` run from this session. Judging that against
 * the SESSION's scripts names a wrapper the target repo does not have: script
 * names differ per member (`release:github` in one, `ghcr:publish` or
 * `publish:npm` in another), so the advice is both wrong and unrunnable.
 * Resolve from the target file when the command names one, and fall back to the
 * session cwd for a relative path.
 */
export function scriptOwnerDir(command: string, sessionCwd: string): string {
  const tokens = command.split(/\s+/)
  for (let i = 0, { length } = tokens; i < length; i += 1) {
    // require-regex-comment: a quote at the very start OR at the very end, so
    // a token the shell left wrapped in quotes is compared unwrapped.
    const token = tokens[i]!.replace(/^['"]|['"]$/g, '')
    // require-regex-comment: a `.js`/`.ts` extension, optionally carrying the
    // `c`/`m` module prefix, anchored at the end so `x.ts.bak` does not match.
    if (!path.isAbsolute(token) || !/\.(?:c|m)?[jt]s$/.test(token)) {
      continue
    }
    if (!existsSync(token)) {
      continue
    }
    return resolveRepoRoot(path.dirname(token))
  }
  return sessionCwd
}

export const check = bashGuard((command, payload) => {
  const removedFlag = removedMcpConnectFlag(command)
  if (removedFlag) {
    return block(
      `use-the-script-guard: mcp no longer accepts ${removedFlag}.\nfix: run pnpm mcp <vowen-server>; the active client and authentication are automatic.`,
    )
  }
  const loginServer = directMcpLoginServer(command)
  if (loginServer) {
    return block(
      `use-the-script-guard: direct MCP login for ${loginServer} bypasses the registered browser flow.\nfix: run pnpm mcp ${loginServer}; client and authentication are automatic.`,
    )
  }
  // The session cwd rides in the payload — hooks never read the process's own
  // cwd, which is unstable across the dispatcher and under the vowen
  // routinely points at `template/base/universal`.
  const baseDir = payload.cwd
  if (!baseDir) {
    return undefined
  }
  const wrapper = wrapperBypassed(
    command,
    readRepoScripts(scriptOwnerDir(command, baseDir)),
  )
  if (wrapper === undefined) {
    return undefined
  }
  return block(bypassedWrapperBlock(wrapper))
})

export const hook = defineHook({
  bypass: ['bare-package-script'],
  check,
  event: 'PreToolUse',
  matcher: ['Bash'],
  scope: 'convention',
  type: 'guard',
})

void runHook(hook, import.meta.url)
