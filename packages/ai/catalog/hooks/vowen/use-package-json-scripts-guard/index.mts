#!/usr/bin/env node
// Claude Code PreToolUse hook — use-package-json-scripts-guard.
//
// The ONE guard for "this call routes around its package.json wrapper". Two
// facets, one registry (`_shared/package-scripts.mts`):
//
//   BASH — a raw `node <file>` resolves against the repo's scripts block, and
//   a bare lint/format/type binary (`oxfmt`, `oxlint`, `tsc`, `cargo fmt`,
//   …) resolves against the pinned table. Both block with the
//   `pnpm run <script>` (or vowen wrapper) that owns the call: the wrapper
//   carries the baked config (`-c .config/oxfmtrc`), the ignore set,
//   and the prepare lifecycle a raw call silently skips.
//
//   MANIFEST — an Edit/Write of package.json that authors a script value
//   which is NOT a thin `node <file.(c|m)?[jt]s> [baked flags]` entry
//   (compound `&&`/`|`/`;`, bare binaries, inline `node -e`) is blocked:
//   inline bash in a script field is a wrapper the registry cannot see, and
//   the Bash facet goes blind exactly there. Existing compound entries
//   grandfather through the allowlist in
//   `.vowen/scripts/check/package-scripts-are-thin-entries.mts` — flagging
//   only the lines this edit touches keeps the ratchet forward-only.
//
// Bypass: `Allow package.json script bypass` in a recent user turn —
// single-use, one action per typing. The retired per-guard phrases
// (`Allow bare-package-script bypass`, `Allow pnpm run lint bypass`,
// `Allow pnpm run fix bypass`) have no effect.
//
// Exit codes: 0 — pass; 2 — block. Fails open on any throw.

import { existsSync } from 'node:fs'
import path from 'node:path'

import { normalizePath } from '../_shared/normalize-path.mts'
import {
  readRepoScripts,
  resolveScriptWrapper,
} from '../_shared/package/scripts.mts'
import {
  bashGuard,
  block,
  defineHook,
  editGuard,
  runHook,
} from '../_shared/guard.mts'
import {
  getMcpProvider,
  MCP_CLIENTS,
  MCP_PROVIDER_NAMES,
} from '../../../../../../.vowen/scripts/mcp/providers.mts'
import { isVowenTarget, lastCdTarget } from '../_shared/vowen/context.mts'
import { readToolWorkingDir } from '../_shared/payload.mts'
import { PACKAGE_MANAGERS } from '../_shared/package/managers.mts'
import { resolveRepoRoot } from '../_shared/repo/root.mts'
import { commandsFor } from '../_shared/shell/command.mts'
import {
  normalizeScriptPath,
  type ScriptWrapper,
} from '../_shared/script/inventory.mts'

import type { GuardResult } from '../_shared/guard.mts'

/**
 * The script-name tokens a package.json VALUE may carry and still be thin:
 * the entry file plus its baked flags. Anything that executes code another
 * way — a second command, a pipeline, a bare bin, `node -e` — is a wrapper
 * the registry cannot resolve.
 */
const THIN_ENTRY_RE =
  /^\s*node\s+[\w@./\\-]+\.(?:c|m)?[jt]s(?:\s+[\w@%{}:.,\-/=]+)*\s*$/

// One auth entry per provider: the script owns local-first + AI fallback.
// A separate `*:browser` entry splits the flow; the auth script carries it.
const AUTH_ENTRY_RE = /^(.+?):(?:auth|auth-browser|browser)$/
export function authEntryViolations(
  scripts: Readonly<Record<string, string>>,
): Array<{ name: string; value: string }> {
  const seen = new Map<string, string>()
  const out: Array<{ name: string; value: string }> = []
  for (const [name, value] of Object.entries(scripts)) {
    const raw = AUTH_ENTRY_RE.exec(name)?.[1]
    if (raw === undefined) {
      continue
    }
    // `gh` and `github` are one provider.
    const provider = raw === 'gh' ? 'github' : raw
    if (seen.has(provider)) {
      out.push({ name, value })
      continue
    }
    seen.set(provider, value)
  }
  return out
}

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

export function scriptEntryViolation(value: string): string | undefined {
  const trimmed = value.trim()
  if (!trimmed) {
    return undefined
  }
  return THIN_ENTRY_RE.test(trimmed) ? undefined : trimmed.slice(0, 80)
}

export function manifestScriptViolations(
  manifest: string,
): Array<{ name: string; value: string }> {
  let parsed: { scripts?: Record<string, string> | undefined }
  try {
    parsed = JSON.parse(manifest) as {
      scripts?: Record<string, string> | undefined
    }
  } catch {
    return []
  }
  const scripts = parsed.scripts ?? {}
  const out: Array<{ name: string; value: string }> = []
  for (const [name, value] of Object.entries(scripts)) {
    const violation = scriptEntryViolation(value)
    if (violation !== undefined) {
      out.push({ name, value: violation })
    }
  }
  out.push(...authEntryViolations(scripts))
  return out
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

export function flagScriptAlias(
  command: string,
  scripts: Readonly<Record<string, string>>,
): { flag: string; script: string } | undefined {
  const invocations = commandsFor(command, 'pnpm')
  for (
    let invocationIndex = 0, { length: invocationCount } = invocations;
    invocationIndex < invocationCount;
    invocationIndex += 1
  ) {
    const invocation = invocations[invocationIndex]!
    const runIndex = invocation.args.indexOf('run')
    const scriptIndex = runIndex === -1 ? 0 : runIndex + 1
    const scriptName = invocation.args[scriptIndex]
    if (!scriptName) {
      continue
    }
    const args = invocation.args.slice(scriptIndex + 1)
    for (
      let argIndex = 0, { length: argCount } = args;
      argIndex < argCount;
      argIndex += 1
    ) {
      const arg = args[argIndex]!
      if (!arg.startsWith('--')) {
        continue
      }
      const flag = arg.slice(2).split('=')[0]!
      const script = `${scriptName}:${flag}`
      if (flag && Object.hasOwn(scripts, script)) {
        return { flag, script }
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

export const bashCheck = bashGuard((command, payload) => {
  const removedFlag = removedMcpConnectFlag(command)
  if (removedFlag) {
    return block(
      `use-package-json-scripts-guard: mcp no longer accepts ${removedFlag}.\nfix: run pnpm mcp <vowen-server>; the active client and authentication are automatic.`,
    )
  }
  const loginServer = directMcpLoginServer(command)
  if (loginServer) {
    return block(
      `use-package-json-scripts-guard: direct MCP login for ${loginServer} bypasses the registered browser flow.\nfix: run pnpm mcp ${loginServer}; client and authentication are automatic.`,
    )
  }
  // Convention guard: the wrapper registry only describes the vowen
  // toolchain. In a non-vowen repo the native binary IS the sanctioned path.
  const baseDir = readToolWorkingDir(payload) ?? payload.cwd
  if (!baseDir || !isVowenTarget({ ...payload, cwd: baseDir })) {
    return undefined
  }
  const scripts = readRepoScripts(
    scriptOwnerDir(command, lastCdTarget(command, baseDir) ?? baseDir),
  )
  const alias = flagScriptAlias(command, scripts)
  if (alias) {
    return block(
      `use-package-json-scripts-guard: use the dedicated script instead of passing --${alias.flag} to its base script.\nfix: pnpm run ${alias.script}`,
    )
  }
  const resolved = resolveScriptWrapper(command, scripts)
  if (resolved === undefined) {
    return undefined
  }
  if (resolved.kind === 'manifest') {
    return block(renderScriptWrapperBlock(command, resolved.wrapper))
  }
  return block(
    [
      `use-package-json-scripts-guard: direct \`${resolved.tool}\` invocation - the repo script owns the config flags and ignore set a bare binary skips.`,
      `fix: run \`${resolved.wrapper}\` instead of \`${resolved.tool}\` directly.`,
    ].join('\n'),
  )
})

/**
 * Give the operator a paste-ready wrapper command with the raw argv preserved.
 */
export function renderScriptWrapperBlock(
  command: string,
  wrapper: ScriptWrapper,
): string {
  const match = commandsFor(command, 'node')
    .map(invocation => ({
      invocation,
      scriptIndex: invocation.args.findIndex(argument => {
        const normalized = normalizeScriptPath(argument)
        const scriptPath = normalizeScriptPath(wrapper.scriptPath)
        return (
          normalized === scriptPath || normalized.endsWith(`/${scriptPath}`)
        )
      }),
    }))
    .find(({ scriptIndex }) => scriptIndex >= 0)
  const rawArgs = match
    ? match.invocation.args.slice(match.scriptIndex + 1)
    : []
  const args = rawArgs.map(quoteShellArgument)
  const attempted = ['node', wrapper.scriptPath, ...args].join(' ')
  const replacement = ['pnpm', 'run', wrapper.name, ...args].join(' ')
  const baked = wrapper.bakedArgs.length
    ? ` (wrapper includes ${wrapper.bakedArgs.map(quoteShellArgument).join(' ')})`
    : ''
  return [
    `use-package-json-scripts-guard: \`${attempted}\` bypasses \`pnpm run ${wrapper.name}\`${baked}.`,
    `fix: \`${replacement}\``,
  ].join('\n')
}

function quoteShellArgument(value: string): string {
  if (
    value.length > 0 &&
    [...value].every(character => {
      const code = character.codePointAt(0)!
      return (
        (code >= 48 && code <= 57) ||
        (code >= 65 && code <= 90) ||
        (code >= 97 && code <= 122) ||
        '_./:@%+=,-'.includes(character)
      )
    })
  ) {
    return value
  }
  return `'${value.replaceAll("'", "'\\''")}'`
}

export const editCheck = editGuard((filePath, content, payload) => {
  const base = path.basename(normalizePath(filePath))
  if (base !== 'package.json' || !isVowenTarget(payload)) {
    return undefined
  }
  const source = content
  if (!source?.trim()) {
    return undefined
  }
  // Ratchet: a Write lands the whole manifest, so every violation is new;
  // an Edit can only have introduced violations whose VALUE text its
  // new_string carries.
  const violations =
    payload.tool_name === 'Write'
      ? manifestScriptViolations(source)
      : manifestScriptViolations(source).filter(({ value }) =>
          source.includes(value),
        )
  if (!violations.length) {
    return undefined
  }
  return block(
    [
      'use-package-json-scripts-guard: package.json script values must be thin entries - `node <file.(c|m)?[jt]s> [baked flags]`.',
      `saw: inline bash in ${violations.map(({ name }) => `"${name}"`).join(', ')}; a wrapper the script registry cannot resolve.`,
      'fix: move the logic into an .mts entry and point the script value at it.',
    ].join('\n'),
  )
})

export const check = async (payload: {
  tool_name?: string | undefined
}): Promise<GuardResult> => {
  if (payload?.tool_name === 'Bash') {
    return bashCheck(payload)
  }
  return editCheck(payload)
}

export const hook = defineHook({
  bypass: ['package-json-script'],
  check,
  event: 'PreToolUse',
  matcher: ['Bash', 'Edit', 'MultiEdit', 'Write'],
  scope: 'convention',
  type: 'guard',
})

void runHook(hook, import.meta.url)
