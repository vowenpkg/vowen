#!/usr/bin/env node
/**
 * @file Enforce "prose says WHEN and WHY; .mts does the HOW" by flagging long
 *   imperative shell recipes or inline eval loops embedded in agent/skill
 *   markdown files instead of calling committed `.mts` scripts.
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import { openCleanBlobScope } from './blob-cache.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import {
  collectFiles,
  getActiveRepoFileIndex,
  readFlagValue,
  readTextCached,
  toPosix,
} from './shared.mts'

export interface ProseRecipeViolation {
  file: string
  line: number
  rule:
    | 'long-shell-recipe'
    | 'inline-shell-loop'
    | 'inline-eval-recipe'
    | 'inline-heredoc-recipe'
    | 'forbidden-prose-runner'
    | 'raw-shell-prose-recipe'
  commandLines: number
  message: string
}

export interface ProseRecipeSummary {
  ok: boolean
  scannedFiles: number
  violations: ProseRecipeViolation[]
}

export interface ProseRecipeOptions {
  maxLines?: number
  paths?: readonly string[]
}

const SHELL_LANGS = new Set(['bash', 'sh', 'shell', 'zsh'])
const ALLOW_DIRECTIVE = /<!--\s*code-is-law:\s*allow-shell\s*-->/u
const LOOP_PATTERN = /\b(?:for|while)\s+[^\n]+(?:\n\s*|;\s*)do\b/u
const EVAL_PATTERN =
  /\b(?:node|python3?|perl|ruby|bash|sh|zsh)\s+(?:-e|--eval|-c)\s+/u
const HEREDOC_PATTERN =
  /\b(?:node|python3?|bash|sh|zsh|ruby|perl)\b[^\n]*<<-?\s*['"]?[A-Za-z0-9_]+['"]?/u
const FORBIDDEN_PROSE_RUNNER_PATTERN =
  /(?:^|[;&|(]\s*)(?:(?:npx|tsx|ts-node|corepack)\b|pnpm\s+dlx\b|rg\b[^\n;&|]*\s-[a-zA-Z]*r[a-zA-Z]+)|\bnode\b[^\n;&|]*--experimental-strip-types\b/mu
const RAW_PROSE_SHELL_RECIPE_PATTERN =
  /(?:\bCARGO_(?:TARGET_DIR|PROFILE_[A-Z0-9_]+)=\S+[^\n]*\bcargo\b|\bcargo\s+rustc\b[^\n]*-C(?:link-arg|profile-use|target-cpu)=|-Clink-arg=-Wl,)/u

function evaluateShellBlock(
  file: string,
  startLine: number,
  bodyLines: readonly string[],
  maxLines: number,
): ProseRecipeViolation | undefined {
  const commandLines = bodyLines.filter(line => {
    const trimmed = line.trim()
    return trimmed.length > 0 && !trimmed.startsWith('#')
  })
  const joined = commandLines.join('\n')
  if (EVAL_PATTERN.test(joined)) {
    return {
      file,
      line: startLine,
      rule: 'inline-eval-recipe',
      commandLines: commandLines.length,
      message:
        'Markdown shell block embeds an inline eval command; move it to a committed .mts script.',
    }
  }
  if (HEREDOC_PATTERN.test(joined)) {
    return {
      file,
      line: startLine,
      rule: 'inline-heredoc-recipe',
      commandLines: commandLines.length,
      message:
        'Markdown shell block embeds an inline heredoc script; move it to a committed .mts script.',
    }
  }
  if (LOOP_PATTERN.test(joined)) {
    return {
      file,
      line: startLine,
      rule: 'inline-shell-loop',
      commandLines: commandLines.length,
      message:
        'Markdown shell block embeds a shell loop; move imperative logic into a committed .mts script.',
    }
  }
  if (FORBIDDEN_PROSE_RUNNER_PATTERN.test(joined)) {
    return {
      file,
      line: startLine,
      rule: 'forbidden-prose-runner',
      commandLines: commandLines.length,
      message:
        'Markdown shell block uses a forbidden runner (npx/pnpm dlx/tsx/ts-node/corepack/--experimental-strip-types/rg -r...); use pnpm scripts or native node .mts.',
    }
  }
  if (RAW_PROSE_SHELL_RECIPE_PATTERN.test(joined)) {
    return {
      file,
      line: startLine,
      rule: 'raw-shell-prose-recipe',
      commandLines: commandLines.length,
      message:
        'Markdown shell block embeds a raw multi-flag build/linker recipe; wrap it in a committed .mts script.',
    }
  }
  if (commandLines.length > maxLines) {
    return {
      file,
      line: startLine,
      rule: 'long-shell-recipe',
      commandLines: commandLines.length,
      message: `Markdown shell block has ${commandLines.length} command lines (limit ${maxLines}); move it into a committed .mts script.`,
    }
  }
  return undefined
}

function checkInlineProseLine(
  file: string,
  line: string,
  prevLine: string,
  lineNumber: number,
): ProseRecipeViolation | undefined {
  if (
    ALLOW_DIRECTIVE.test(line) ||
    ALLOW_DIRECTIVE.test(prevLine) ||
    !RAW_PROSE_SHELL_RECIPE_PATTERN.test(line)
  ) {
    return undefined
  }
  return {
    file,
    line: lineNumber,
    rule: 'raw-shell-prose-recipe',
    commandLines: 1,
    message:
      'Prose line embeds a raw multi-flag shell recipe; wrap it in a committed .mts script and invoke that script instead.',
  }
}

function matchFenceClose(
  trimmed: string,
  fenceChar: string,
  fenceLen: number,
): boolean {
  const firstCode = trimmed.charCodeAt(0)
  if (firstCode !== (fenceChar === '`' ? 96 : 126)) {
    return false
  }
  const closeMatch =
    fenceChar === '`'
      ? /^(`{3,})\s*$/u.exec(trimmed)
      : /^(~{3,})\s*$/u.exec(trimmed)
  return Boolean(closeMatch && closeMatch[1]!.length >= fenceLen)
}

const SHELL_FENCE_PREFILTER_RE =
  /(?:`{3,}|~{3,})(?:bash|sh|shell|zsh)\s*(?:\r?\n|$)/iu

export function scanMarkdownText(
  file: string,
  text: string,
  maxLines = 6,
): ProseRecipeViolation[] {
  if (
    !SHELL_FENCE_PREFILTER_RE.test(text) &&
    !RAW_PROSE_SHELL_RECIPE_PATTERN.test(text)
  ) {
    return []
  }
  const lines = text.split('\n')
  const violations: ProseRecipeViolation[] = []
  let inFence = false
  let fenceChar = ''
  let fenceLen = 0
  let fenceLang = ''
  let fenceStartLine = 0
  let fenceAllowed = false
  let buffer: string[] = []

  for (let index = 0, { length } = lines; index < length; index += 1) {
    const line = lines[index]!
    const trimmed = line.trim()
    if (!inFence) {
      const prevLine = index > 0 ? lines[index - 1]!.trim() : ''
      const open =
        trimmed.startsWith('`') || trimmed.startsWith('~')
          ? /^(`{3,}|~{3,})([a-zA-Z0-9_-]*)\s*$/u.exec(trimmed)
          : null
      if (open) {
        inFence = true
        fenceChar = open[1]![0]!
        fenceLen = open[1]!.length
        fenceLang = open[2]!.toLowerCase()
        fenceStartLine = index + 1
        fenceAllowed = ALLOW_DIRECTIVE.test(prevLine)
        buffer = []
      } else {
        const inlineHit = checkInlineProseLine(file, line, prevLine, index + 1)
        if (inlineHit) {
          violations.push(inlineHit)
        }
      }
      continue
    }
    if (matchFenceClose(trimmed, fenceChar, fenceLen)) {
      if (SHELL_LANGS.has(fenceLang) && !fenceAllowed) {
        const hit = evaluateShellBlock(file, fenceStartLine, buffer, maxLines)
        if (hit) {
          violations.push(hit)
        }
      }
      inFence = false
      fenceLang = ''
      buffer = []
      continue
    }
    buffer.push(line)
  }

  return violations
}

export const DEFAULT_PROSE_RECIPE_ROOTS = [
  'skills',
  'agents',
  '.agents',
  'packages/ai/catalog/skills',
  'template/base/universal/docs',
] as const

function collectProseMarkdownFiles(
  rootDir: string,
  roots: readonly string[],
): string[] {
  const index = getActiveRepoFileIndex(rootDir)
  const files: string[] = []
  for (const rel of roots) {
    const abs = path.resolve(rootDir, rel)
    if (rel.endsWith('.md')) {
      if (index ? index.fileSet.has(rel) : existsSync(abs)) {
        files.push(toPosix(path.relative(rootDir, abs)))
      }
      continue
    }
    if (!index && !existsSync(abs)) {
      continue
    }
    collectFiles(rootDir, abs, name => name.endsWith('.md'), files)
  }
  return files.toSorted()
}

export function scanProseRecipes(
  rootDir = REPO_ROOT,
  options: ProseRecipeOptions = {},
): ProseRecipeSummary {
  const maxLines = options.maxLines ?? 6
  const roots = options.paths ?? DEFAULT_PROSE_RECIPE_ROOTS
  const index = getActiveRepoFileIndex(rootDir)
  const sortedFiles = collectProseMarkdownFiles(rootDir, roots)

  const cleanScope =
    maxLines === 6
      ? openCleanBlobScope(rootDir, index, 'prose-recipes:7')
      : undefined
  const violations: ProseRecipeViolation[] = []
  for (const relFile of sortedFiles) {
    if (cleanScope?.isClean(relFile)) {
      continue
    }
    const text = readTextCached(rootDir, relFile)
    const hits = scanMarkdownText(relFile, text, maxLines)
    if (hits.length === 0) {
      cleanScope?.markClean(relFile)
    } else {
      violations.push(...hits)
    }
  }
  cleanScope?.flush()
  return {
    ok: violations.length === 0,
    scannedFiles: sortedFiles.length,
    violations,
  }
}

export function runCheckProseRecipesCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const maxLinesRaw = readFlagValue(args, '--max-lines')
  const maxLines = maxLinesRaw ? Number.parseInt(maxLinesRaw, 10) : 6
  const pathsRaw = readFlagValue(args, '--paths')
  const defaultPaths = args.includes('--include-docs')
    ? [...DEFAULT_PROSE_RECIPE_ROOTS, 'docs']
    : [...DEFAULT_PROSE_RECIPE_ROOTS]
  const paths = pathsRaw
    ? pathsRaw
        .split(',')
        .map(entry => entry.trim())
        .filter(Boolean)
    : defaultPaths

  const summary = scanProseRecipes(rootDir, { maxLines, paths })
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Prose-vs-code check passed (${summary.scannedFiles} markdown file(s) scanned).`,
    )
  } else {
    for (const violation of summary.violations) {
      console.error(
        `${violation.file}:${violation.line} [${violation.rule}] ${violation.message}`,
      )
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe: 'Flag long imperative shell recipes in agent/skill markdown files',
  help: 'Usage: node packages/check/codify/check-prose-recipes.mts [--paths a,b] [--include-docs] [--max-lines 6] [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckProseRecipesCli, meta)
}
