#!/usr/bin/env node
// max-file-lines: hook-adapter: cohesive PreToolUse chokepoint and agent wire adapters.
/**
 * @file Agent-agnostic PreToolUse chokepoint for code-is-law enforcement across
 *   AI coding agents (`.agents/hooks.json`, generic JSON, and harness-specific
 *   wire adapters). Blocks ad-hoc inline eval scripts, heredoc scripts,
 *   in-place mutation pipelines, unsafe tool/git invocations, direct writes to
 *   script outputs or `*.generated.*` files, and non-timeless doc writes.
 */

import { existsSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import {
  DEFAULT_ACTIONS_REGISTRY,
  buildActionsRegistry,
  routeIntent,
} from './route.mts'
import type { ActionsRegistry } from './route.mts'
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
import {
  formatBlockReason,
  formatHarnessResponse,
  parseHookPayload,
  renderAgentHooksConfig,
  resolveOutputProtocol,
} from './hook-adapters.mts'
import type {
  HookConfigTarget,
  HookProtocol,
  ParsedHookRequest,
} from './hook-adapters.mts'
import {
  compileRegistryRedirectRules,
  evaluateShellPolicyRules,
  findCommandRedirects,
} from './shell-hook-rules.mts'
import type {
  CommandRedirectRule,
  HookViolation,
  HookViolationRule,
} from './shell-hook-rules.mts'
import {
  checkTimelessDocsText,
  isTimelessDocPath,
} from '../../ai/catalog/hooks/vowen/shared/timeless-docs.mts'
import { checkRolldownConfigText } from './check-rolldown-config.mts'
import { isGeneratedFilename, readFlagValue, toPosix } from './shared.mts'
import type * as SourceInvariantsNamespace from './source-invariants.mts'
type SourceInvariantsMod = typeof SourceInvariantsNamespace
let cachedSourceInvariants: SourceInvariantsMod | undefined

function loadSourceInvariants(): SourceInvariantsMod | undefined {
  if (cachedSourceInvariants) {
    return cachedSourceInvariants
  }
  const req = createRequire(import.meta.url)
  for (const candidate of [
    './source-invariants.mts',
    '../source-invariants.mts',
  ]) {
    try {
      cachedSourceInvariants = req(candidate) as SourceInvariantsMod
      return cachedSourceInvariants
    } catch {
      // Try next candidate.
    }
  }
  return undefined
}

export {
  formatBlockReason,
  formatHarnessResponse,
  parseHookPayload,
  renderAgentHooksConfig,
  resolveOutputProtocol,
}
export type {
  HookConfigTarget,
  HookProtocol,
  HookViolation,
  HookViolationRule,
  ParsedHookRequest,
}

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
  skipCodeChecks?: boolean
  content?: string
  scriptOutputs?: readonly string[]
  outputDirs?: readonly OutputDirRule[]
  protectedDataFiles?: Readonly<Record<string, string>>
  loadManifest?: () => {
    scriptOutputs: readonly string[]
    outputDirs: readonly OutputDirRule[]
  }
  catalog?: ScriptCatalog
  loadCatalog?: () => ScriptCatalog
  rootDir?: string
}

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

const MONITORED_SOURCE_EXT_RE = /\.[cm]?[jt]s$/u
const SKIP_SOURCE_HOOK_RE =
  /(?:\/vendor\/|\.(?:generated|validator|test|spec|d)\.[cm]?[jt]s$|(?:^|\/)(?:source-invariants(?:-rules(?:-extra|-extended|-pass\d+)?|-fix(?:-helpers|-extra|-pass\d+)?)?|check-code-hygiene)\.mts$)/u
const ROLLDOWN_HOOK_TARGET_RE =
  /(?:^|\/)(?:(?:rolldown|rollup)(?:\.[^.]+)*\.config\.(?:mts|ts|mjs|js)|\.config\/rolldown\/.+|packages\/pasta\/rolldown\/(?:plugins|reference)\/.+|packages\/pasta\/rolldown\/config\.mts|scripts\/build\/(?:dist|vpg\/action)\.mts)$/u

function isMonitoredSourcePath(relPath: string): boolean {
  if (
    !MONITORED_SOURCE_EXT_RE.test(relPath) ||
    SKIP_SOURCE_HOOK_RE.test(relPath)
  ) {
    return false
  }
  return (
    relPath.startsWith('src/') ||
    relPath.startsWith('scripts/') ||
    relPath.startsWith('packages/check/')
  )
}

function appendWriteContentViolations(
  relPath: string,
  content: string,
  skipCodeChecks: boolean,
  violations: HookViolation[],
): void {
  if (isTimelessDocPath(relPath)) {
    const docHits = checkTimelessDocsText(relPath, content)
    if (docHits.length > 0) {
      const sample = docHits
        .slice(0, 3)
        .map(h => `${h.rule} "${h.match}"`)
        .join('; ')
      violations.push({
        rule: 'timeless-docs',
        message: `Doc write to "${relPath}" violates timeless-docs policy (${sample}).`,
        guidance:
          'Remove dates, implementation-stage phase/wave/tier labels, rollout vN tags, and "shipped" phrasing before writing docs.',
      })
    }
  }
  if (skipCodeChecks) {
    return
  }
  if (isMonitoredSourcePath(relPath)) {
    const sourceInvariants = loadSourceInvariants()
    const invHits = sourceInvariants
      ? sourceInvariants.checkSourceInvariantsText(relPath, content)
      : []
    if (invHits.length > 0) {
      const sample = invHits
        .slice(0, 3)
        .map(h => `${h.rule}@L${h.line}`)
        .join(', ')
      const fixRes = sourceInvariants!.fixSourceInvariantsText(relPath, content)
      violations.push({
        rule: 'source-invariants',
        message: `Source write to "${relPath}" violates ${invHits.length} invariant(s) (${sample}).`,
        guidance: fixRes.changed
          ? `Run \`node packages/check/codify/source-invariants.mts --fix\` or apply the mechanical fix (${fixRes.fixes.length} auto-fixable).`
          : invHits[0]!.message,
      })
    }
  }
  if (ROLLDOWN_HOOK_TARGET_RE.test(relPath)) {
    const rdHits = checkRolldownConfigText(relPath, content)
    if (rdHits.length > 0) {
      const sample = rdHits
        .slice(0, 3)
        .map(h => `${h.rule}@L${h.line}`)
        .join(', ')
      violations.push({
        rule: 'rolldown-config',
        message: `Rolldown config write to "${relPath}" violates ${rdHits.length} rule(s) (${sample}).`,
        guidance: rdHits[0]!.message,
      })
    }
  }
}

export function evaluateFileWrite(
  targetPath: string,
  options: HookOptions = {},
): HookEvaluation {
  const rootDir = options.rootDir ?? REPO_ROOT
  const relPath = normalizeTargetPath(targetPath, rootDir)
  const { scriptOutputs, outputDirs } = resolveManifestRules(options)
  const protectedData = options.protectedDataFiles ?? {}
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
  } else if (relPath && Object.hasOwn(protectedData, relPath)) {
    violations.push({
      rule: 'protected-data-write',
      message: `Direct file write to protected data file "${relPath}" is blocked.`,
      guidance: protectedData[relPath]!,
    })
  }

  if (options.content) {
    appendWriteContentViolations(
      relPath,
      options.content,
      Boolean(options.skipCodeChecks),
      violations,
    )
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
  const protectedData = options.protectedDataFiles ?? {}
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
    if (target && Object.hasOwn(protectedData, target)) {
      return {
        rule: 'protected-data-write',
        message: `Direct shell write to protected data file "${target}" is blocked.`,
        guidance: protectedData[target]!,
      }
    }
    match = writePattern.exec(command)
  }
  return undefined
}

const registryRedirectCache = new Map<
  string,
  { mtimeMs: number; rules: CommandRedirectRule[] }
>()

export function loadRegistryRedirectRules(
  rootDir: string,
): CommandRedirectRule[] {
  const regPath = path.resolve(rootDir, DEFAULT_ACTIONS_REGISTRY)
  if (!existsSync(regPath)) {
    return []
  }
  try {
    const mtimeMs = statSync(regPath).mtimeMs
    const cached = registryRedirectCache.get(regPath)
    if (cached && cached.mtimeMs === mtimeMs) {
      return cached.rules
    }
    const reg = JSON.parse(
      readFileSync(regPath, 'utf8'),
    ) as Partial<ActionsRegistry>
    const rules = compileRegistryRedirectRules(reg.redirects ?? [])
    registryRedirectCache.set(regPath, { mtimeMs, rules })
    return rules
  } catch {
    return []
  }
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

  const registryRedirects = loadRegistryRedirectRules(
    options.rootDir ?? REPO_ROOT,
  )
  for (const redirectHit of findCommandRedirects(trimmed, registryRedirects)) {
    violations.push({
      rule: 'canonical-script-redirect',
      message: redirectHit.reason,
      guidance: `Run \`${redirectHit.canonicalCommand}\` instead.`,
    })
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
    return evaluateFileWrite(request.targetPath ?? '', {
      ...evalOptions,
      ...(request.content !== undefined ? { content: request.content } : {}),
    })
  }
  if (request.kind === 'shell') {
    return evaluateShellCommand(request.command ?? '', evalOptions)
  }
  return { decision: 'allow', command: '', violations: [], suggestions: [] }
}

function emitHookResult(
  evaluation: HookEvaluation,
  args: readonly string[],
  protocol: HookProtocol,
): number {
  const formatted = formatHarnessResponse(protocol, evaluation)
  if (formatted !== undefined) {
    if (formatted.stdout !== undefined) {
      console.log(formatted.stdout)
    }
    return formatted.exitCode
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
  extraOptions: Pick<HookOptions, 'protectedDataFiles'> = {},
): number {
  const event = readFlagValue(args, '--event')
  if (event === 'UserPromptSubmit') {
    const raw =
      stdinText ?? (process.stdin.isTTY ? '' : readFileSync(0, 'utf8'))
    let prompt = raw.trim()
    try {
      const parsed = JSON.parse(raw) as {
        prompt?: string
        user_prompt?: string
      }
      prompt = (parsed.prompt ?? parsed.user_prompt ?? '').trim()
    } catch {
      // plain text prompt
    }
    const matches = prompt
      ? routeIntent(
          buildActionsRegistry(rootDir, loadCachedCatalog(rootDir)),
          prompt,
          5,
        )
      : []
    const out: Record<string, unknown> = { decision: 'allow' }
    if (matches.length > 0) {
      out.additionalContext = `Canonical scripts matching prompt:\n${matches.map(m => `- ${m.command} — ${m.describe}`).join('\n')}`
    }
    console.log(JSON.stringify(out))
    return 0
  }
  const request = resolveHookRequest(args, stdinText)
  const evaluation = evaluateHookRequest(request, {
    warnOnly: args.includes('--warn-only'),
    loadManifest: () => loadManifestRules(rootDir),
    loadCatalog: () => loadCachedCatalog(rootDir),
    rootDir,
    ...extraOptions,
  })
  const protocol = resolveOutputProtocol(
    readFlagValue(args, '--format'),
    request.protocol,
  )
  return emitHookResult(evaluation, args, protocol)
}

const meta: ScriptMeta = {
  describe:
    'Agent-agnostic PreToolUse hook enforcing code-is-law on shell commands, script outputs, and timeless docs',
  help: 'Usage: node check-shell-hook.mts [--command "<cmd>"|--path "<file>"] [--format auto|agents|claude|codex|cursor] [--warn-only] [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runHookCli, meta)
}
