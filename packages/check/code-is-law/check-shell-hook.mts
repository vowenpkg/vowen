#!/usr/bin/env node
/**
 * @file PreToolUse chokepoint for code-is-law enforcement across Antigravity
 *   and Claude Code. Blocks ad-hoc inline eval scripts, heredoc scripts,
 *   in-place mutation pipelines, unsafe tool/git invocations, and direct shell
 *   or file writes to script outputs or `*.generated.*` files.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import {
  DEFAULT_CATALOG_PATH,
  buildScriptCatalog,
  findCatalogMatches,
} from './catalog.mts'
import type { ScriptCatalog } from './catalog.mts'
import {
  DEFAULT_OUTPUTS_MANIFEST,
  loadOutputsManifest,
} from './outputs-manifest.mts'
import type { OutputDirRule } from './outputs-manifest.mts'
import { evaluateShellPolicyRules } from './shell-hook-rules.mts'
import type { HookViolation, HookViolationRule } from './shell-hook-rules.mts'
import { isGeneratedFilename, readFlagValue, toPosix } from './shared.mts'

export type { HookViolation, HookViolationRule }

export interface HookEvaluation {
  decision: 'allow' | 'block' | 'warn'
  command: string
  targetPath?: string
  violations: HookViolation[]
  suggestions: string[]
}

export interface HookOptions {
  maxInlineChars?: number
  maxInlineLines?: number
  warnOnly?: boolean
  scriptOutputs?: readonly string[]
  outputDirs?: readonly OutputDirRule[]
  loadManifest?: () => {
    scriptOutputs: readonly string[]
    outputDirs: readonly OutputDirRule[]
  }
  catalog?: ScriptCatalog
  loadCatalog?: () => ScriptCatalog
  rootDir?: string
}

export interface ParsedHookRequest {
  protocol: 'agy' | 'claude' | 'raw'
  kind: 'shell' | 'write' | 'other'
  command?: string
  targetPath?: string
}

const WRITE_TOOLS = new Set([
  'write',
  'edit',
  'multiedit',
  'write_file',
  'edit_file',
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
])

const SHELL_TOOLS = new Set(['bash', 'run_command', 'shell'])

function normalizeTargetPath(rawTarget: string, rootDir: string): string {
  const trimmed = rawTarget.trim().replace(/^['"]|['"]$/gu, '')
  if (!trimmed) {
    return ''
  }
  if (path.isAbsolute(trimmed)) {
    return toPosix(path.relative(rootDir, trimmed))
  }
  return toPosix(trimmed).replace(/^\.\//u, '')
}

function matchesOutputDir(
  relPath: string,
  rules: readonly OutputDirRule[],
): boolean {
  for (const rule of rules) {
    const prefix = `${rule.dir.replace(/\/+$/u, '')}/`
    if (!relPath.startsWith(prefix) || !relPath.endsWith(rule.ext)) {
      continue
    }
    const rest = relPath.slice(prefix.length)
    if (rule.recursive || !rest.includes('/')) {
      return true
    }
  }
  return false
}

function resolveManifestRules(options: HookOptions): {
  scriptOutputs: readonly string[]
  outputDirs: readonly OutputDirRule[]
} {
  const loaded =
    options.scriptOutputs === undefined && options.outputDirs === undefined
      ? options.loadManifest?.()
      : undefined
  return {
    scriptOutputs: options.scriptOutputs ?? loaded?.scriptOutputs ?? [],
    outputDirs: options.outputDirs ?? loaded?.outputDirs ?? [],
  }
}

export function evaluateFileWrite(
  targetPath: string,
  options: HookOptions = {},
): HookEvaluation {
  const rootDir = options.rootDir ?? REPO_ROOT
  const relPath = normalizeTargetPath(targetPath, rootDir)
  const { scriptOutputs, outputDirs } = resolveManifestRules(options)
  const violations: HookViolation[] = []

  if (scriptOutputs.includes(relPath)) {
    violations.push({
      rule: 'script-output-write',
      message: `Direct file write to script output "${relPath}" is blocked.`,
      guidance: `Update its owning .mts generator in ${DEFAULT_OUTPUTS_MANIFEST} and re-run \`pnpm run gen\` instead of hand-editing "${relPath}".`,
    })
  } else if (
    isGeneratedFilename(relPath) ||
    matchesOutputDir(relPath, outputDirs)
  ) {
    violations.push({
      rule: 'script-output-write',
      message: `Direct write to generated output path "${relPath}" is blocked.`,
      guidance: `Create or extend a committed .mts generator under scripts/gen/, register "${relPath}" in ${DEFAULT_OUTPUTS_MANIFEST}, and generate it via \`pnpm run gen\`.`,
    })
  }

  const decision =
    violations.length === 0 ? 'allow' : options.warnOnly ? 'warn' : 'block'
  return {
    decision,
    command: '',
    targetPath: relPath,
    violations,
    suggestions: [],
  }
}

function detectOutputWrite(
  command: string,
  options: HookOptions,
): HookViolation | undefined {
  const writePattern =
    /(?:>>?|\|\s*tee(?:\s+-a)?|\b(?:cp|mv)\s+\S+)\s+['"]?([^\s'"|;&]+)/gu
  let match = writePattern.exec(command)
  if (match === null) {
    return undefined
  }
  const { scriptOutputs, outputDirs } = resolveManifestRules(options)
  const rootDir = options.rootDir ?? REPO_ROOT
  while (match !== null) {
    const target = normalizeTargetPath(match[1] ?? '', rootDir)
    if (
      scriptOutputs.includes(target) ||
      isGeneratedFilename(target) ||
      matchesOutputDir(target, outputDirs)
    ) {
      return {
        rule: 'script-output-write',
        message: `Direct shell write to script output "${target}" is blocked.`,
        guidance: `Update its owning .mts generator listed in ${DEFAULT_OUTPUTS_MANIFEST} and run \`pnpm run gen\` instead of overwriting "${target}" directly.`,
      }
    }
    match = writePattern.exec(command)
  }
  return undefined
}

export function evaluateShellCommand(
  command: string,
  options: HookOptions = {},
): HookEvaluation {
  const trimmed = command.trim()
  if (!trimmed) {
    return {
      decision: 'allow',
      command: trimmed,
      violations: [],
      suggestions: [],
    }
  }

  const maxChars = options.maxInlineChars ?? 140
  const maxLines = options.maxInlineLines ?? 2
  const violations: HookViolation[] = []

  const outputHit = detectOutputWrite(trimmed, options)
  if (outputHit) {
    violations.push(outputHit)
  }
  violations.push(...evaluateShellPolicyRules(trimmed, maxChars, maxLines))

  const catalog =
    violations.length > 0
      ? (options.catalog ?? options.loadCatalog?.())
      : undefined
  const suggestions = catalog
    ? findCatalogMatches(catalog, trimmed)
        .slice(0, 5)
        .map(entry => `node ${entry.path}`)
    : []

  const decision =
    violations.length === 0 ? 'allow' : options.warnOnly ? 'warn' : 'block'

  return { decision, command: trimmed, violations, suggestions }
}

interface AgyToolCallPayload {
  name?: string
  args?: {
    CommandLine?: string
    command?: string
    Path?: string
    TargetFile?: string
    file_path?: string
  }
}

interface RawHookPayload {
  command?: string
  tool_name?: string
  tool_input?: {
    command?: string
    CommandLine?: string
    file_path?: string
    path?: string
  }
  toolCall?: AgyToolCallPayload
}

function parseAgyToolCall(toolCall: AgyToolCallPayload): ParsedHookRequest {
  const toolName = (toolCall.name ?? '').toLowerCase()
  const args = toolCall.args ?? {}
  if (WRITE_TOOLS.has(toolName)) {
    return {
      protocol: 'agy',
      kind: 'write',
      targetPath: args.Path ?? args.TargetFile ?? args.file_path ?? '',
    }
  }
  const cmd = args.CommandLine ?? args.command
  if (SHELL_TOOLS.has(toolName) || cmd) {
    return { protocol: 'agy', kind: 'shell', command: cmd ?? '' }
  }
  return { protocol: 'agy', kind: 'other' }
}

function parseClaudePayload(payload: RawHookPayload): ParsedHookRequest {
  const toolName = (payload.tool_name ?? '').toLowerCase()
  const input = payload.tool_input ?? {}
  if (WRITE_TOOLS.has(toolName)) {
    return {
      protocol: 'claude',
      kind: 'write',
      targetPath: input.file_path ?? input.path ?? '',
    }
  }
  return {
    protocol: 'claude',
    kind: 'shell',
    command: input.command ?? input.CommandLine ?? payload.command ?? '',
  }
}

export function parseHookPayload(rawInput: string): ParsedHookRequest {
  const trimmed = rawInput.trim()
  if (!trimmed.startsWith('{')) {
    return { protocol: 'raw', kind: 'shell', command: trimmed }
  }
  try {
    const payload = JSON.parse(trimmed) as RawHookPayload
    return payload.toolCall
      ? parseAgyToolCall(payload.toolCall)
      : parseClaudePayload(payload)
  } catch {
    return { protocol: 'raw', kind: 'shell', command: trimmed }
  }
}

export function extractCommandFromHookPayload(rawInput: string): string {
  return parseHookPayload(rawInput).command ?? ''
}

function loadManifestRules(rootDir: string): {
  scriptOutputs: string[]
  outputDirs: OutputDirRule[]
} {
  if (!existsSync(path.resolve(rootDir, DEFAULT_OUTPUTS_MANIFEST))) {
    return { scriptOutputs: [], outputDirs: [] }
  }
  try {
    const manifest = loadOutputsManifest(rootDir)
    return {
      scriptOutputs: manifest.outputs.map(entry => entry.output),
      outputDirs: manifest.outputDirs ?? [],
    }
  } catch {
    return { scriptOutputs: [], outputDirs: [] }
  }
}

function formatBlockReason(evaluation: HookEvaluation): string {
  const lines = evaluation.violations.map(
    violation =>
      `[code-is-law:${violation.rule}] ${violation.message} ${violation.guidance}`,
  )
  if (evaluation.suggestions.length > 0) {
    lines.push(`Existing scripts: ${evaluation.suggestions.join(', ')}`)
  }
  return lines.join(' ')
}

function resolveHookRequest(
  args: readonly string[],
  stdinText?: string,
): ParsedHookRequest {
  const directCommand = readFlagValue(args, '--command')
  if (directCommand) {
    return { protocol: 'raw', kind: 'shell', command: directCommand }
  }
  const directPath = readFlagValue(args, '--path')
  if (directPath) {
    return { protocol: 'raw', kind: 'write', targetPath: directPath }
  }
  const rawInput =
    stdinText ?? (!process.stdin.isTTY ? readFileSync(0, 'utf8') : '')
  return parseHookPayload(rawInput)
}

export function evaluateHookRequest(
  request: ParsedHookRequest,
  evalOptions: HookOptions,
): HookEvaluation {
  if (request.kind === 'write') {
    return evaluateFileWrite(request.targetPath ?? '', evalOptions)
  }
  if (request.kind === 'shell') {
    return evaluateShellCommand(request.command ?? '', evalOptions)
  }
  return { decision: 'allow', command: '', violations: [], suggestions: [] }
}

function emitHookResult(
  evaluation: HookEvaluation,
  args: readonly string[],
  useAgyProtocol: boolean,
): number {
  if (useAgyProtocol) {
    const response =
      evaluation.decision === 'block'
        ? { decision: 'deny', reason: formatBlockReason(evaluation) }
        : { decision: 'allow' }
    console.log(JSON.stringify(response))
    return 0
  }
  if (args.includes('--json')) {
    console.log(JSON.stringify(evaluation, null, 2))
  } else if (evaluation.violations.length > 0) {
    for (const violation of evaluation.violations) {
      console.error(`[code-is-law:${violation.rule}] ${violation.message}`)
      console.error(`  -> ${violation.guidance}`)
    }
    if (evaluation.suggestions.length > 0) {
      console.error(
        `  Existing scripts to consider: ${evaluation.suggestions.join(', ')}`,
      )
    }
  }
  return evaluation.decision === 'block' ? 2 : 0
}

export function loadCachedCatalog(rootDir: string): ScriptCatalog {
  const cachedPath = path.resolve(rootDir, DEFAULT_CATALOG_PATH)
  if (existsSync(cachedPath)) {
    try {
      const parsed = JSON.parse(
        readFileSync(cachedPath, 'utf8'),
      ) as ScriptCatalog
      if (parsed && Array.isArray(parsed.scripts)) {
        return parsed
      }
    } catch {
      // Fall back to live catalog build when cache is unreadable.
    }
  }
  return buildScriptCatalog(rootDir)
}

export function runHookCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
  stdinText?: string,
): number {
  const request = resolveHookRequest(args, stdinText)
  const evaluation = evaluateHookRequest(request, {
    warnOnly: args.includes('--warn-only'),
    loadManifest: () => loadManifestRules(rootDir),
    loadCatalog: () => loadCachedCatalog(rootDir),
    rootDir,
  })
  const useAgy =
    readFlagValue(args, '--format') === 'agy' || request.protocol === 'agy'
  return emitHookResult(evaluation, args, useAgy)
}

const meta: ScriptMeta = {
  describe:
    'PreToolUse hook enforcing code-is-law on shell commands and script-output writes',
  help: 'Usage: node scripts/code-is-law/hook.mts [--command "<cmd>"|--path "<file>"] [--format agy] [--warn-only] [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runHookCli, meta)
}
