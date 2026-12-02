#!/usr/bin/env node
/**
 * @file Enforce committed `.githooks/` script hygiene when present:
 *
 *   - Must begin with a `#!` shebang.
 *   - Must have the executable bit set (`0o111`).
 *   - Must use LF line endings (no CRLF).
 *   - Must not pipe `curl|wget` into a shell or disable TLS verification.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

export interface GithookViolation {
  file: string
  rule:
    | 'githook-missing-shebang'
    | 'githook-not-executable'
    | 'githook-crlf'
    | 'githook-unsafe-command'
    | 'githook-invalid-vowen-dispatch'
  message: string
}

export interface GithooksSummary {
  ok: boolean
  checkedHooks: number
  violations: GithookViolation[]
}

const UNSAFE_HOOK_CMD_RE =
  /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh)\b|\bNODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]?0\b/u

const DISPATCH_REL_PATH = '.vowen/scripts/hooks/dispatch.cjs'
const DISPATCH_HANDLERS_RE = /\bconst\s+handlers\s*=\s*\{([^}]*)\}/u
const DISPATCH_VAR_ASSIGN_RE =
  /^(?:export\s+|local\s+)?([A-Za-z_][A-Za-z0-9_]*)=([^\s#;|&]+|'[^']*'|"[^"]*")/u

export function parseVowenDispatchHandlers(
  dispatchText: string,
): Set<string> | undefined {
  const match = DISPATCH_HANDLERS_RE.exec(dispatchText)
  if (!match?.[1]) {
    return undefined
  }
  const stripped = match[1]
    .replace(/\/\*[\s\S]*?\*\//gu, '')
    .replace(/\/\/[^\n]*/gu, '')
  const names = new Set<string>()
  for (const rawEntry of stripped.split(',')) {
    const cleaned = rawEntry.trim()
    if (!cleaned) {
      continue
    }
    const key = cleaned
      .split(':')[0]
      ?.trim()
      .replace(/^['"]|['"]$/gu, '')
    if (key && /^[A-Za-z_][A-Za-z0-9_-]*$/u.test(key)) {
      names.add(key)
    }
  }
  return names.size > 0 ? names : undefined
}

interface ShellScanState {
  readonly segments: string[][]
  tokens: string[]
  current: string
  quote: "'" | '"' | undefined
  inToken: boolean
}

function flushShellToken(state: ShellScanState): void {
  if (state.inToken) {
    state.tokens.push(state.current)
    state.current = ''
    state.inToken = false
  }
}

function flushShellSegment(state: ShellScanState): void {
  flushShellToken(state)
  if (state.tokens.length > 0) {
    state.segments.push(state.tokens)
    state.tokens = []
  }
}

function consumeQuotedChar(
  state: ShellScanState,
  line: string,
  idx: number,
): number {
  const ch = line[idx]!
  if (state.quote === '"' && ch === '\\' && idx + 1 < line.length) {
    state.current += line[idx + 1]!
    return idx + 1
  }
  if (ch === state.quote) {
    state.quote = undefined
  } else {
    state.current += ch
  }
  return idx
}

function splitShellSegments(line: string): string[][] {
  const state: ShellScanState = {
    segments: [],
    tokens: [],
    current: '',
    quote: undefined,
    inToken: false,
  }
  for (let i = 0, { length } = line; i < length; i += 1) {
    if (state.quote) {
      i = consumeQuotedChar(state, line, i)
      continue
    }
    const ch = line[i]!
    if (ch === "'" || ch === '"') {
      state.quote = ch
      state.inToken = true
    } else if (ch === '\\' && i + 1 < length) {
      state.current += line[i + 1]!
      state.inToken = true
      i += 1
    } else if (ch === '#' && !state.inToken) {
      break
    } else if (ch === ';' || ch === '|' || ch === '&') {
      flushShellSegment(state)
    } else if (ch === ' ' || ch === '\t') {
      flushShellToken(state)
    } else {
      state.current += ch
      state.inToken = true
    }
  }
  flushShellSegment(state)
  return state.segments
}

function isDispatchToken(
  token: string,
  dispatchVars: ReadonlySet<string>,
): boolean {
  if (
    token === DISPATCH_REL_PATH ||
    token.endsWith(`/${DISPATCH_REL_PATH}`) ||
    token.endsWith(`\\${DISPATCH_REL_PATH}`)
  ) {
    return true
  }
  const varMatch =
    /^\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))$/u.exec(token)
  const varName = varMatch?.[1] ?? varMatch?.[2]
  return Boolean(varName && dispatchVars.has(varName))
}

function validateDispatchArgs(
  relPath: string,
  args: readonly string[],
  registered: ReadonlySet<string> | undefined,
  violations: GithookViolation[],
): void {
  const rest = args[0] === '--' ? args.slice(1) : args
  const handler = rest[0]
  if (!handler) {
    violations.push({
      file: relPath,
      rule: 'githook-invalid-vowen-dispatch',
      message: `Git hook "${relPath}" invokes "dispatch.cjs" without a Vowen hook handler name.`,
    })
    return
  }
  if (registered && !handler.startsWith('$') && !registered.has(handler)) {
    violations.push({
      file: relPath,
      rule: 'githook-invalid-vowen-dispatch',
      message: `Git hook "${relPath}" invokes unknown Vowen dispatch handler "${handler}" (registered: ${[...registered].toSorted().join(', ')}).`,
    })
    return
  }
  if (handler === 'check') {
    const scriptArg = rest[1]
    if (!scriptArg || scriptArg === '$@' || scriptArg === '--') {
      violations.push({
        file: relPath,
        rule: 'githook-invalid-vowen-dispatch',
        message: `Git hook "${relPath}" invokes "dispatch.cjs check" without a repository check script path.`,
      })
    }
  }
}

const RUNTIME_TOKEN_RE = /^(?:(?:.*\/)?(?:node|bun|deno)|\$NODE|\$\{NODE\})$/u

function isDispatchInvocation(
  tokens: readonly string[],
  dispatchIdx: number,
): boolean {
  if (dispatchIdx === 0) {
    return true
  }
  const prev = tokens[dispatchIdx - 1]
  if (prev === 'exec') {
    return true
  }
  for (let i = 0; i < dispatchIdx; i += 1) {
    if (RUNTIME_TOKEN_RE.test(tokens[i]!)) {
      return true
    }
  }
  return false
}

function checkDispatchInvocations(
  relPath: string,
  text: string,
  registered: ReadonlySet<string> | undefined,
  violations: GithookViolation[],
): void {
  const dispatchVars = new Set<string>()
  for (const line of text.split(/\r?\n/u)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    const assignMatch = DISPATCH_VAR_ASSIGN_RE.exec(trimmed)
    if (assignMatch?.[1] && assignMatch[2]?.includes(DISPATCH_REL_PATH)) {
      dispatchVars.add(assignMatch[1])
    }
    for (const tokens of splitShellSegments(trimmed)) {
      const dispatchIdx = tokens.findIndex(token =>
        isDispatchToken(token, dispatchVars),
      )
      if (dispatchIdx !== -1 && isDispatchInvocation(tokens, dispatchIdx)) {
        validateDispatchArgs(
          relPath,
          tokens.slice(dispatchIdx + 1),
          registered,
          violations,
        )
      }
    }
  }
}

export function checkGithookContent(
  relPath: string,
  text: string,
  isExecutable: boolean,
  options?: {
    readonly registeredDispatchHandlers?: ReadonlySet<string> | undefined
  },
): GithookViolation[] {
  const violations: GithookViolation[] = []
  if (!text.startsWith('#!')) {
    violations.push({
      file: relPath,
      rule: 'githook-missing-shebang',
      message: `Git hook "${relPath}" is missing a leading #! shebang.`,
    })
  }
  if (!isExecutable) {
    violations.push({
      file: relPath,
      rule: 'githook-not-executable',
      message: `Git hook "${relPath}" is not executable; run \`chmod +x ${relPath}\`.`,
    })
  }
  if (text.includes('\r\n')) {
    violations.push({
      file: relPath,
      rule: 'githook-crlf',
      message: `Git hook "${relPath}" contains CRLF line endings; normalize to LF.`,
    })
  }
  if (UNSAFE_HOOK_CMD_RE.test(text)) {
    violations.push({
      file: relPath,
      rule: 'githook-unsafe-command',
      message: `Git hook "${relPath}" invokes curl|sh or disables TLS verification.`,
    })
  }
  checkDispatchInvocations(
    relPath,
    text,
    options?.registeredDispatchHandlers,
    violations,
  )
  return violations
}

export function checkGithooks(
  rootDir = REPO_ROOT,
  hooksRelDir = '.githooks',
): GithooksSummary {
  const absDir = path.resolve(rootDir, hooksRelDir)
  if (!existsSync(absDir)) {
    return { ok: true, checkedHooks: 0, violations: [] }
  }
  const dispatchPath = path.resolve(
    rootDir,
    '.vowen/scripts/hooks/dispatch.cjs',
  )
  const registeredDispatchHandlers = existsSync(dispatchPath)
    ? parseVowenDispatchHandlers(readFileSync(dispatchPath, 'utf8'))
    : undefined

  const violations: GithookViolation[] = []
  let checkedHooks = 0
  for (const name of readdirSync(absDir).toSorted()) {
    if (name.startsWith('.') || name.endsWith('.md')) {
      continue
    }
    const absPath = path.join(absDir, name)
    const st = statSync(absPath)
    if (!st.isFile()) {
      continue
    }
    checkedHooks += 1
    const relPath = `${hooksRelDir}/${name}`
    violations.push(
      ...checkGithookContent(
        relPath,
        readFileSync(absPath, 'utf8'),
        (st.mode & 0o111) !== 0,
        { registeredDispatchHandlers },
      ),
    )
  }
  return {
    ok: violations.length === 0,
    checkedHooks,
    violations,
  }
}

export function runCheckGithooksCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkGithooks(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Git hooks check passed (${summary.checkedHooks} hook(s) verified).`,
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] ${v.file}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Validate committed .githooks/ scripts have #! shebangs, executable mode, LF endings, and safe commands',
  help: 'Usage: node check-githooks.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckGithooksCli, meta)
}
