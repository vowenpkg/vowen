#!/usr/bin/env node
/**
 * @file Enforce 40 authored-source invariants across `src/`, `scripts/`, and
 *   `packages/check/` in a single lexer-backed cached pass with deterministic
 *   `--fix` mechanical codemods: type safety, immutability, error hygiene,
 *   V8 deopt avoidance, ESM correctness, security, and modern Node 26 idioms.
 */

import { existsSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { openCleanBlobScope } from './blob-cache.mts'
import { runVowenScanPrefilter } from './native-scan.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import {
  collectFiles,
  getActiveRepoFileIndex,
  readTextCached,
  toPosix,
} from './shared.mts'
import {
  buildUnifiedPatch,
  fixSourceInvariantsText,
} from './source-invariants-fix.mts'
import type {
  AppliedSourceFix,
  SkippedSourceFix,
  SourceFixResult,
} from './source-invariants-fix.mts'
import {
  INVARIANT_PREFILTER_RE,
  SOURCE_INVARIANT_RULES,
} from './source-invariants-rules.mts'
import type {
  SourceInvariantCategory,
  SourceInvariantRule,
  SourceInvariantRuleId,
} from './source-invariants-rules.mts'
import { isOffsetInNonCode, lexSource, offsetToLine } from './source-lexer.mts'

export { SOURCE_INVARIANT_RULES, buildUnifiedPatch, fixSourceInvariantsText }
export type {
  AppliedSourceFix,
  SkippedSourceFix,
  SourceFixResult,
  SourceInvariantCategory,
  SourceInvariantRule,
  SourceInvariantRuleId,
}

export interface SourceInvariantViolation {
  file: string
  line: number
  rule: SourceInvariantRuleId
  message: string
}

export interface SourceInvariantSummary {
  ok: boolean
  scannedFiles: number
  rulesCount: number
  violations: SourceInvariantViolation[]
}

export interface SourceInvariantFixSummary {
  ok: boolean
  dryRun: boolean
  scannedFiles: number
  changedFiles: number
  appliedFixes: number
  skippedFixes: number
  results: SourceFixResult[]
}

interface CompiledRule {
  readonly rule: SourceInvariantRule
  readonly globalPattern: RegExp
  readonly literalGuard: string | undefined
}

const LITERAL_TOKEN_RE = /[A-Za-z_][A-Za-z0-9_]{3,}/gu

function extractLiteralGuard(
  source: string,
  flags: string,
): string | undefined {
  if (flags.includes('i')) {
    return undefined
  }
  let parenDepth = 0
  let bracketDepth = 0
  let braceDepth = 0
  let escaped = false
  // Collect top-level literal runs outside (), [], {} and not followed by ?, *, {0,
  let best = ''
  let current = ''
  for (let i = 0, { length } = source; i < length; i += 1) {
    const ch = source[i]!
    if (escaped) {
      escaped = false
      current = ''
      continue
    }
    if (ch === '\\') {
      escaped = true
      current = ''
      continue
    }
    if (ch === '[' && bracketDepth === 0) {
      bracketDepth += 1
      current = ''
      continue
    }
    if (ch === ']' && bracketDepth > 0) {
      bracketDepth -= 1
      current = ''
      continue
    }
    if (bracketDepth > 0) {
      continue
    }
    if (ch === '(') {
      parenDepth += 1
      current = ''
      continue
    }
    if (ch === ')' && parenDepth > 0) {
      parenDepth -= 1
      current = ''
      continue
    }
    if (ch === '{') {
      braceDepth += 1
      current = ''
      continue
    }
    if (ch === '}' && braceDepth > 0) {
      braceDepth -= 1
      current = ''
      continue
    }
    if (parenDepth > 0 || braceDepth > 0) {
      continue
    }
    if (ch === '|') {
      // Top-level alternation: cannot guarantee any single literal.
      return undefined
    }
    if (/[A-Za-z0-9_]/u.test(ch)) {
      current += ch
    } else {
      if (ch !== '?' && ch !== '*' && current.length > best.length) {
        best = current
      }
      current = ''
    }
  }
  if (current.length > best.length) {
    best = current
  }
  LITERAL_TOKEN_RE.lastIndex = 0
  const m = LITERAL_TOKEN_RE.exec(best)
  return m ? m[0] : undefined
}

let compiledRulesCache: readonly CompiledRule[] | undefined

function getCompiledRules(): readonly CompiledRule[] {
  if (!compiledRulesCache) {
    compiledRulesCache = SOURCE_INVARIANT_RULES.map(rule => {
      const flags = rule.pattern.flags.includes('g')
        ? rule.pattern.flags
        : `${rule.pattern.flags}g`
      return {
        rule,
        globalPattern: new RegExp(rule.pattern.source, flags),
        literalGuard: extractLiteralGuard(rule.pattern.source, flags),
      }
    })
  }
  return compiledRulesCache
}

const SKIPPED_SOURCE_SUFFIX_RE =
  /\.(?:generated\.(?:mts|mjs|cjs)|validator\.mts|d\.m?ts|(?:test|spec)\.mts)$/u

const SKIPPED_SOURCE_FILE_RE =
  /^(?:source-invariants(?:-rules(?:-extra|-extended|-pass\d+)?|-fix(?:-helpers|-extra|-pass\d+)?)?|check-code-hygiene)\.mts$/u

function isSkippedSourceFile(rel: string): boolean {
  return (
    rel.includes('/vendor/') ||
    SKIPPED_SOURCE_SUFFIX_RE.test(rel) ||
    SKIPPED_SOURCE_FILE_RE.test(path.posix.basename(rel))
  )
}

function isFalsePositiveMatch(
  rule: SourceInvariantRule,
  source: string,
  matchStart: number,
  matchText: string,
  nonCodeSpans: ReturnType<typeof lexSource>['nonCodeSpans'],
): boolean {
  if (rule.allowCommentInside) {
    const rawSlice = source.slice(matchStart, matchStart + matchText.length)
    if (rawSlice.includes('//') || rawSlice.includes('/*')) {
      return true
    }
  }
  if (
    (rule.target === 'code-with-strings' || rule.target === 'source') &&
    !rule.allowStringStart
  ) {
    if (rule.id === 'no-math-random-temp-path') {
      const randOffset = matchText.indexOf('Math.random')
      if (randOffset !== -1) {
        return isOffsetInNonCode(nonCodeSpans, matchStart + randOffset)
      }
    }
    return isOffsetInNonCode(nonCodeSpans, matchStart)
  }
  return false
}

export function checkSourceInvariantsText(
  relPath: string,
  text: string,
): SourceInvariantViolation[] {
  const normalized = toPosix(relPath)
  if (!INVARIANT_PREFILTER_RE.test(text)) {
    return []
  }
  const lexed = lexSource(text)
  const violations: SourceInvariantViolation[] = []
  const seen = new Set<string>()

  const compiledRules = getCompiledRules()
  for (let i = 0, { length } = compiledRules; i < length; i += 1) {
    const { rule, globalPattern, literalGuard } = compiledRules[i]!
    if (rule.fileFilter && !rule.fileFilter(normalized)) {
      continue
    }
    const targetText =
      rule.target === 'comments' || rule.matchComments
        ? lexed.commentText
        : rule.target === 'source'
          ? text
          : rule.target === 'code-with-strings'
            ? lexed.codeWithStrings
            : lexed.codeText
    if (literalGuard && !targetText.includes(literalGuard)) {
      continue
    }
    globalPattern.lastIndex = 0
    let match = globalPattern.exec(targetText)
    while (match !== null) {
      const matchStart = match.index
      const matchText = match[0]
      if (
        !isFalsePositiveMatch(
          rule,
          text,
          matchStart,
          matchText,
          lexed.nonCodeSpans,
        )
      ) {
        const line = offsetToLine(lexed.lineStarts, matchStart)
        const key = `${rule.id}:${line}`
        if (!seen.has(key)) {
          seen.add(key)
          violations.push({
            file: normalized,
            line,
            rule: rule.id,
            message: rule.message,
          })
        }
      }
      if (matchText.length === 0) {
        globalPattern.lastIndex += 1
      }
      match = globalPattern.exec(targetText)
    }
  }

  return violations.toSorted(
    (a, b) =>
      a.line - b.line || (a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0),
  )
}

function collectCandidateSources(
  rootDir: string,
  relRoots: readonly string[],
  hasIndex: boolean,
): string[] {
  const found: string[] = []
  for (let i = 0, { length } = relRoots; i < length; i += 1) {
    const relRoot = relRoots[i]!
    const absRoot = path.resolve(rootDir, relRoot)
    if (!hasIndex && !existsSync(absRoot)) {
      continue
    }
    collectFiles(
      rootDir,
      absRoot,
      name => /\.[cm]?[jt]s$/u.test(name),
      found,
      true,
    )
  }
  const normalized = hasIndex ? found : found.map(toPosix)
  return [
    ...new Set(normalized.filter(rel => !isSkippedSourceFile(rel))),
  ].toSorted()
}

export function checkSourceInvariants(
  rootDir = REPO_ROOT,
  relRoots: readonly string[] = ['src', 'scripts', 'packages/check'],
): SourceInvariantSummary {
  const index = getActiveRepoFileIndex(rootDir)
  const files = collectCandidateSources(rootDir, relRoots, Boolean(index))
  const cleanScope = openCleanBlobScope(rootDir, index, 'source-invariants-v22')
  const uncachedFiles: string[] = []
  for (let i = 0, { length } = files; i < length; i += 1) {
    const relFile = files[i]!
    if (!cleanScope?.isClean(relFile)) {
      uncachedFiles.push(relFile)
    }
  }
  const compiledRules = getCompiledRules()
  const allGuarded = compiledRules.every(entry => Boolean(entry.literalGuard))
  let prefilterHits: Set<string> | undefined
  if (allGuarded && uncachedFiles.length >= 16) {
    const needles = Array.from(
      new Set(compiledRules.map(entry => entry.literalGuard!).filter(Boolean)),
    )
    const scanResult = runVowenScanPrefilter(
      rootDir,
      [{ id: 'source-invariants', needles }],
      uncachedFiles,
    )
    if (scanResult) {
      prefilterHits = scanResult.get('source-invariants') ?? new Set<string>()
    }
  }
  const violations: SourceInvariantViolation[] = []
  for (let i = 0, { length } = uncachedFiles; i < length; i += 1) {
    const relFile = uncachedFiles[i]!
    if (prefilterHits && !prefilterHits.has(relFile)) {
      cleanScope?.markClean(relFile)
      continue
    }
    const hits = checkSourceInvariantsText(
      relFile,
      readTextCached(rootDir, relFile),
    )
    if (hits.length === 0) {
      cleanScope?.markClean(relFile)
    } else {
      violations.push(...hits)
    }
  }
  cleanScope?.flush()
  return {
    ok: violations.length === 0,
    scannedFiles: files.length,
    rulesCount: SOURCE_INVARIANT_RULES.length,
    violations,
  }
}

export function fixSourceInvariants(
  rootDir = REPO_ROOT,
  options: {
    dryRun?: boolean
    includePatch?: boolean
    relRoots?: readonly string[]
  } = {},
): SourceInvariantFixSummary {
  const dryRun = Boolean(options.dryRun)
  const relRoots = options.relRoots ?? ['src', 'scripts', 'packages/check']
  const index = getActiveRepoFileIndex(rootDir)
  const files = collectCandidateSources(rootDir, relRoots, Boolean(index))
  const results: SourceFixResult[] = []
  let appliedFixes = 0
  let skippedFixes = 0

  for (let i = 0, { length } = files; i < length; i += 1) {
    const relFile = files[i]!
    const before = readTextCached(rootDir, relFile)
    if (!INVARIANT_PREFILTER_RE.test(before)) {
      continue
    }
    const res = fixSourceInvariantsText(relFile, before, {
      includePatch: options.includePatch,
    })
    if (res.changed || res.skipped.length > 0) {
      if (res.changed && !dryRun) {
        writeFileSync(path.resolve(rootDir, relFile), res.output, 'utf8')
      }
      appliedFixes += res.fixes.length
      skippedFixes += res.skipped.length
      results.push(res)
    }
  }

  return {
    ok: true,
    dryRun,
    scannedFiles: files.length,
    changedFiles: results.filter(r => r.changed).length,
    appliedFixes,
    skippedFixes,
    results,
  }
}

export function runCheckSourceInvariantsCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const isFix = args.includes('--fix') || args.includes('--dry-run')
  if (isFix) {
    const dryRun = args.includes('--dry-run')
    const fixSummary = fixSourceInvariants(rootDir, {
      dryRun,
      includePatch: dryRun,
    })
    if (args.includes('--json')) {
      console.log(JSON.stringify(fixSummary, null, 2))
    } else if (fixSummary.changedFiles === 0 && fixSummary.skippedFixes === 0) {
      console.log(
        `Source invariants autofix: 0 changes across ${fixSummary.scannedFiles} files.`,
      )
    } else {
      const verb = dryRun ? 'WOULD FIX' : 'FIXED'
      for (let i = 0, { length } = fixSummary.results; i < length; i += 1) {
        const res = fixSummary.results[i]!
        for (let j = 0, fLen = res.fixes.length; j < fLen; j += 1) {
          const fix = res.fixes[j]!
          console.log(
            `${verb} [${fix.rule}] ${res.file}:${fix.line}: ${fix.before} -> ${fix.after}`,
          )
        }
        for (let j = 0, sLen = res.skipped.length; j < sLen; j += 1) {
          const skip = res.skipped[j]!
          console.log(
            `SKIP [${skip.rule}] ${res.file}:${skip.line}: ${skip.reason}`,
          )
        }
      }
    }
    return 0
  }

  const summary = checkSourceInvariants(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Source invariants passed (${summary.rulesCount} rules across ${summary.scannedFiles} files).`,
    )
  } else {
    for (let i = 0, { length } = summary.violations; i < length; i += 1) {
      const v = summary.violations[i]!
      console.error(`FAIL [${v.rule}] ${v.file}:${v.line}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'Enforce and auto-fix 40 authored-source invariants (lexer-backed, zero string/comment false positives) across src/, scripts/, and packages/check/',
  help: 'Usage: node source-invariants.mts [--fix] [--dry-run] [--json]',
  json: 'native',
  intents: ['check source invariants', 'fix source invariants'],
}

if (isMainModule(import.meta.url)) {
  runMain(() => runCheckSourceInvariantsCli(process.argv.slice(2)), SCRIPT_META)
}
