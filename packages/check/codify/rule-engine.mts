/**
 * @file Declarative rule-engine primitives for code-is-law checkers:
 *   `defineLineChecker`, `definePresenceLineChecker`, and `defineJsoncChecker`
 *   eliminate per-checker boilerplate (file discovery, comment stripping,
 *   JSONC parsing, and CLI output) so laws stay compact and uniform.
 */

import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'

import { stripJsoncComments } from './check-tsconfig.mts'
import { REPO_ROOT } from './runtime.mts'
import {
  collectFiles,
  getActiveRepoFileIndex,
  getIndexByExt,
  readTextCached,
} from './shared.mts'

export interface RuleViolation<TRule extends string = string> {
  file: string
  line?: number
  rule: TRule
  message: string
  fixCommand?: string
}

export interface LineRuleViolation<TRule extends string = string> {
  file: string
  line: number
  rule: TRule
  message: string
  fixCommand?: string
}

export interface RuleCheckSummary<TRule extends string = string> {
  ok: boolean
  checkedFiles: number
  violations: RuleViolation<TRule>[]
}

export interface LineCheckSummary<TRule extends string = string> {
  ok: boolean
  checkedFiles: number
  violations: LineRuleViolation<TRule>[]
}

export interface PresenceCheckSummary<TRule extends string = string> {
  ok: boolean
  present: boolean
  violations: LineRuleViolation<TRule>[]
}

export type FileTargetSpec =
  | { kind: 'exact'; paths: readonly string[] }
  | { kind: 'root-match'; pattern: RegExp }
  | {
      kind: 'dir-match'
      dirs: readonly string[]
      pattern: RegExp
    }
  | {
      kind: 'walk'
      match: (fileName: string) => boolean
      dirs?: readonly string[]
    }
  | { kind: 'names'; names: ReadonlySet<string> }
  | {
      kind: 'exts'
      exts: readonly string[]
      names?: ReadonlySet<string>
      filter?: (base: string) => boolean
    }
  | { kind: 'union'; targets: readonly FileTargetSpec[] }

export type CommentStyle =
  | 'hash'
  | 'hash-inline'
  | 'hash-semi'
  | 'hash-slash'
  | 'slash'
  | 'xml'
  | 'none'

export interface LineRuleSpec<TRule extends string = string> {
  rule: TRule
  re: RegExp
  message: string
}

export interface DeclarativeLineCheckerSpec<TRule extends string = string> {
  id: string
  label: string
  target: FileTargetSpec
  commentStyle?: CommentStyle
  matchRawLine?: boolean
  rules: readonly LineRuleSpec<TRule>[]
}

export interface PresenceLineCheckerSpec<TRule extends string = string> {
  id: string
  label: string
  file: string
  commentStyle?: CommentStyle
  matchRawLine?: boolean
  rules: readonly LineRuleSpec<TRule>[]
}

export interface JsoncRuleSpec<TRule extends string = string> {
  rule: TRule
  check: (
    doc: Record<string, unknown>,
    relFile: string,
    rawText: string,
  ) => string | undefined
}

export interface DeclarativeJsoncCheckerSpec<TRule extends string = string> {
  id: string
  label: string
  target: FileTargetSpec
  invalidRule: TRule
  rules: readonly JsoncRuleSpec<TRule>[]
}

export interface DeclarativeChecker<TRule extends string = string> {
  id: string
  label: string
  target?: FileTargetSpec
  checkText: (relFile: string, text: string) => RuleViolation<TRule>[]
  check: (rootDir?: string) => RuleCheckSummary<TRule>
  runCli: (args: readonly string[], rootDir?: string) => number
}

export interface DeclarativeLineChecker<TRule extends string = string> {
  id: string
  label: string
  target?: FileTargetSpec
  checkText: (relFile: string, text: string) => LineRuleViolation<TRule>[]
  check: (rootDir?: string) => LineCheckSummary<TRule>
  runCli: (args: readonly string[], rootDir?: string) => number
}

export interface DeclarativePresenceChecker<TRule extends string = string> {
  id: string
  label: string
  checkText: (relFile: string, text: string) => LineRuleViolation<TRule>[]
  check: (rootDir?: string) => PresenceCheckSummary<TRule>
  runCli: (args: readonly string[], rootDir?: string) => number
}

function appendIndexedNames(
  byBase: ReadonlyMap<string, readonly string[]>,
  names: ReadonlySet<string>,
  found: string[],
): void {
  for (const name of names) {
    const hits = byBase.get(name)
    if (hits) {
      found.push(...hits)
    }
  }
}

export function discoverTargetFiles(
  rootDir: string,
  target: FileTargetSpec,
): string[] {
  const index = getActiveRepoFileIndex(rootDir)
  if (target.kind === 'exact') {
    const found: string[] = []
    for (const rel of target.paths) {
      const normalized = rel.replace(/^\.\//u, '')
      const exists = index
        ? index.fileSet.has(normalized)
        : existsSync(path.resolve(rootDir, rel))
      if (exists) {
        found.push(rel)
      }
    }
    return found.toSorted()
  }
  if (target.kind === 'root-match') {
    const found: string[] = []
    if (index) {
      for (const item of index.dirChildren.get('') ?? []) {
        if (target.pattern.test(item.base)) {
          found.push(item.base)
        }
      }
      return found.toSorted()
    }
    for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
      if (entry.isFile() && target.pattern.test(entry.name)) {
        found.push(entry.name)
      }
    }
    return found.toSorted()
  }
  if (target.kind === 'dir-match') {
    const found: string[] = []
    for (const dir of target.dirs) {
      if (index) {
        for (const item of index.dirChildren.get(dir) ?? []) {
          if (target.pattern.test(item.base)) {
            found.push(item.rel)
          }
        }
        continue
      }
      const absDir = dir ? path.resolve(rootDir, dir) : rootDir
      if (!existsSync(absDir)) {
        continue
      }
      for (const entry of readdirSync(absDir, { withFileTypes: true })) {
        if (entry.isFile() && target.pattern.test(entry.name)) {
          found.push(dir ? `${dir}/${entry.name}` : entry.name)
        }
      }
    }
    return [...new Set(found)].toSorted()
  }
  if (target.kind === 'names') {
    const found: string[] = []
    if (index) {
      appendIndexedNames(index.byBase, target.names, found)
      return found.toSorted()
    }
    collectFiles(rootDir, rootDir, name => target.names.has(name), found)
    return [...new Set(found)].toSorted()
  }
  if (target.kind === 'exts') {
    const found: string[] = []
    if (index) {
      const byExt = getIndexByExt(index)
      for (const ext of target.exts) {
        const hits = byExt.get(ext)
        if (!hits) {
          continue
        }
        if (target.filter) {
          for (const rel of hits) {
            const slash = rel.lastIndexOf('/')
            const base = slash === -1 ? rel : rel.slice(slash + 1)
            if (target.filter(base)) {
              found.push(rel)
            }
          }
        } else {
          found.push(...hits)
        }
      }
      if (target.names) {
        appendIndexedNames(index.byBase, target.names, found)
      }
      return found.length > 1 ? [...new Set(found)].toSorted() : found
    }
    collectFiles(
      rootDir,
      rootDir,
      name =>
        Boolean(target.names?.has(name)) ||
        (target.exts.some(ext => name.endsWith(ext)) &&
          (!target.filter || target.filter(name))),
      found,
    )
    return [...new Set(found)].toSorted()
  }
  if (target.kind === 'union') {
    const found: string[] = []
    for (const sub of target.targets) {
      found.push(...discoverTargetFiles(rootDir, sub))
    }
    return [...new Set(found)].toSorted()
  }
  const found: string[] = []
  const dirs = target.dirs ?? ['.']
  for (const relDir of dirs) {
    const start = path.resolve(rootDir, relDir)
    if (existsSync(start)) {
      collectFiles(rootDir, start, target.match, found)
    }
  }
  return [...new Set(found)].toSorted()
}

function stripLineComment(rawLine: string, style: CommentStyle): string {
  if (style === 'hash-inline') {
    return rawLine.replace(/#.*$/u, '').trim()
  }
  const trimmed = rawLine.trim()
  if (!trimmed) {
    return ''
  }
  if (style === 'hash') {
    return trimmed.startsWith('#') ? '' : trimmed
  }
  if (style === 'hash-semi') {
    return trimmed.startsWith('#') || trimmed.startsWith(';') ? '' : trimmed
  }
  if (style === 'hash-slash') {
    return trimmed.startsWith('#') || trimmed.startsWith('//') ? '' : trimmed
  }
  if (style === 'slash') {
    return trimmed.startsWith('//') ||
      trimmed.startsWith('/*') ||
      trimmed.startsWith('*')
      ? ''
      : trimmed
  }
  if (style === 'xml') {
    return trimmed.startsWith('<!--') ? '' : trimmed
  }
  return trimmed
}

function scanLines<TRule extends string>(
  relFile: string,
  text: string,
  rules: readonly LineRuleSpec<TRule>[],
  style: CommentStyle,
  matchRawLine: boolean,
): LineRuleViolation<TRule>[] {
  const violations: LineRuleViolation<TRule>[] = []
  const lines = text.split('\n')
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const raw = lines[index]!
    const trimmed = stripLineComment(raw, style)
    if (!trimmed) {
      continue
    }
    const target = matchRawLine ? raw : trimmed
    for (const ruleSpec of rules) {
      if (ruleSpec.re.test(target)) {
        violations.push({
          file: relFile,
          line: index + 1,
          rule: ruleSpec.rule,
          message: ruleSpec.message,
        })
      }
    }
  }
  return violations
}

export function runSectionCli<TRule extends string>(
  label: string,
  summary: RuleCheckSummary<TRule>,
  args: readonly string[],
): number {
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `${label} check passed (${summary.checkedFiles} file(s) verified).`,
    )
  } else {
    for (const v of summary.violations) {
      const loc = v.line ? `${v.file}:${v.line}` : v.file
      console.error(`FAIL [${v.rule}] ${loc}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

function runTargetFilesCheck<TViolation>(
  rootDir: string,
  target: FileTargetSpec,
  checkText: (relFile: string, text: string) => TViolation[],
): { ok: boolean; checkedFiles: number; violations: TViolation[] } {
  const files = discoverTargetFiles(rootDir, target)
  const violations: TViolation[] = []
  for (let i = 0, { length } = files; i < length; i += 1) {
    violations.push(...checkText(files[i]!, readTextCached(rootDir, files[i]!)))
  }
  return { ok: violations.length === 0, checkedFiles: files.length, violations }
}

export function defineLineChecker<TRule extends string = string>(
  spec: DeclarativeLineCheckerSpec<TRule>,
): DeclarativeLineChecker<TRule> {
  // Normalize optional spec fields onto one monomorphic shape so LoadICs never go megamorphic.
  const norm = {
    commentStyle: 'hash' as CommentStyle,
    matchRawLine: false,
    ...spec,
  }
  const { id, label, target, commentStyle: style, rules } = norm
  const matchRawLine = Boolean(norm.matchRawLine)
  const checkText = (relFile: string, text: string) =>
    scanLines(relFile, text, rules, style, matchRawLine)
  const check = (rootDir = REPO_ROOT): LineCheckSummary<TRule> =>
    runTargetFilesCheck(rootDir, target, checkText)
  return {
    id,
    label,
    target,
    checkText,
    check,
    runCli: (args, rootDir = REPO_ROOT) =>
      runSectionCli(label, check(rootDir), args),
  }
}

export function definePresenceLineChecker<TRule extends string = string>(
  spec: PresenceLineCheckerSpec<TRule>,
): DeclarativePresenceChecker<TRule> {
  const style = spec.commentStyle ?? 'hash'
  const matchRawLine = Boolean(spec.matchRawLine)
  const checkText = (relFile: string, text: string) =>
    scanLines(relFile, text, spec.rules, style, matchRawLine)

  const check = (rootDir = REPO_ROOT): PresenceCheckSummary<TRule> => {
    const index = getActiveRepoFileIndex(rootDir)
    const present = index
      ? index.fileSet.has(spec.file.replace(/^\.\//u, ''))
      : existsSync(path.resolve(rootDir, spec.file))
    if (!present) {
      return { ok: true, present: false, violations: [] }
    }
    const violations = checkText(spec.file, readTextCached(rootDir, spec.file))
    return { ok: violations.length === 0, present: true, violations }
  }

  const runCli = (args: readonly string[], rootDir = REPO_ROOT): number => {
    const summary = check(rootDir)
    if (args.includes('--json')) {
      console.log(JSON.stringify(summary, null, 2))
    } else if (summary.ok) {
      console.log(
        summary.present
          ? `${spec.label} check passed (${spec.file} verified).`
          : `${spec.label} check passed (no ${spec.file} present).`,
      )
    } else {
      for (const v of summary.violations) {
        console.error(`FAIL [${v.rule}] ${v.file}:${v.line}: ${v.message}`)
      }
    }
    return summary.ok ? 0 : 1
  }

  return { id: spec.id, label: spec.label, checkText, check, runCli }
}

export function defineJsoncChecker<TRule extends string = string>(
  spec: DeclarativeJsoncCheckerSpec<TRule>,
): DeclarativeChecker<TRule> {
  const checkText = (
    relFile: string,
    rawText: string,
  ): RuleViolation<TRule>[] => {
    let parsed: unknown
    try {
      const cleaned = stripJsoncComments(rawText).replace(/,\s*([}\]])/gu, '$1')
      parsed = JSON.parse(cleaned)
    } catch (error) {
      return [
        {
          file: relFile,
          rule: spec.invalidRule,
          message: `Invalid JSON/JSONC in ${relFile}: ${String(error)}`,
        },
      ]
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return [
        {
          file: relFile,
          rule: spec.invalidRule,
          message: `${relFile} must be a JSON object.`,
        },
      ]
    }
    const doc = parsed as Record<string, unknown>
    const violations: RuleViolation<TRule>[] = []
    for (const ruleSpec of spec.rules) {
      const msg = ruleSpec.check(doc, relFile, rawText)
      if (msg) {
        violations.push({ file: relFile, rule: ruleSpec.rule, message: msg })
      }
    }
    return violations
  }

  const check = (rootDir = REPO_ROOT): RuleCheckSummary<TRule> =>
    runTargetFilesCheck(rootDir, spec.target, checkText)

  return {
    id: spec.id,
    label: spec.label,
    target: spec.target,
    checkText,
    check,
    runCli: (args, rootDir = REPO_ROOT) =>
      runSectionCli(spec.label, check(rootDir), args),
  }
}
