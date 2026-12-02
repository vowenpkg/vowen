#!/usr/bin/env node
/**
 * @file Vowen check — validates `sgconfig.yml` (or `sgconfig.yaml`) and all
 *   declared ast-grep rules, utilities, and rule tests using strict YAML
 *   parsing. No-op when no sgconfig file is present in the repository.
 *   Usage: node .vowen/scripts/check/ast-grep-config-is-valid.mts [--quiet]
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { parse as parseYaml, parseAllDocuments } from 'yaml'

import { debugNs } from './debug.mts'
import { errorMessage } from './shared/utils.mts'

import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { getScriptLogger } from '../process/script-output.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

const KEBAB_ID_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u
const DRIVE_PATH_RE = /^[a-zA-Z]:/u
const VALID_SEVERITIES = new Set(['error', 'warning', 'info', 'hint'])

export interface AstGrepIssue {
  readonly file: string
  readonly message: string
}

export interface AstGrepScanResult {
  readonly checkedFiles: number
  readonly issues: AstGrepIssue[]
  readonly present: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isContainedRelativeDir(dir: string): boolean {
  const normalized = dir.trim().replaceAll('\\', '/')
  if (
    !normalized ||
    normalized.startsWith('/') ||
    DRIVE_PATH_RE.test(normalized)
  ) {
    return false
  }
  return !normalized.split('/').includes('..')
}

function listYamlFiles(
  rootDir: string,
  relDir: string,
  skipAbsDirs: ReadonlySet<string> = new Set(),
): string[] {
  const absDir = path.resolve(rootDir, relDir)
  if (!existsSync(absDir) || !statSync(absDir).isDirectory()) {
    return []
  }
  const files: string[] = []
  const baseRel = relDir.replaceAll('\\', '/').replace(/\/+$/u, '')
  const walk = (currentAbs: string, currentRel: string): void => {
    for (const entry of readdirSync(currentAbs, { withFileTypes: true })) {
      if (entry.name === '__snapshots__') {
        continue
      }
      const nextAbs = path.join(currentAbs, entry.name)
      if (skipAbsDirs.has(nextAbs)) {
        continue
      }
      const nextRel = `${currentRel}/${entry.name}`
      if (entry.isDirectory()) {
        walk(nextAbs, nextRel)
      } else if (
        entry.isFile() &&
        (entry.name.endsWith('.yml') || entry.name.endsWith('.yaml'))
      ) {
        files.push(nextRel)
      }
    }
  }
  walk(absDir, baseRel)
  return files.toSorted()
}

function parseYamlSafe(
  rootDir: string,
  relFile: string,
  issues: AstGrepIssue[],
): unknown {
  try {
    return parseYaml(readFileSync(path.join(rootDir, relFile), 'utf8'))
  } catch (error) {
    issues.push({
      file: relFile,
      message: `invalid YAML: ${errorMessage(error)}`,
    })
    return undefined
  }
}

function parseAllYamlSafe(
  rootDir: string,
  relFile: string,
  issues: AstGrepIssue[],
): unknown[] {
  const source = readFileSync(path.join(rootDir, relFile), 'utf8')
  const docs = parseAllDocuments(source)
  const values: unknown[] = []
  let hadErrors = false
  for (let i = 0, { length } = docs; i < length; i += 1) {
    const doc = docs[i]!
    if (doc.errors.length > 0) {
      hadErrors = true
      issues.push({
        file: relFile,
        message: `invalid YAML: ${doc.errors[0]!.message}`,
      })
      continue
    }
    const js = doc.toJS()
    if (js !== null && js !== undefined) {
      values.push(js)
    }
  }
  if (!hadErrors && values.length === 0) {
    values.push(null)
  }
  return values
}

function collectValidDirs(
  rootDir: string,
  configRel: string,
  rawDirs: readonly unknown[],
  issues: AstGrepIssue[],
): string[] {
  const valid: string[] = []
  for (let i = 0, { length } = rawDirs; i < length; i += 1) {
    const entry = rawDirs[i]
    if (typeof entry !== 'string' || !isContainedRelativeDir(entry)) {
      issues.push({
        file: configRel,
        message: `directory entry "${String(entry)}" must be a relative path inside the repository`,
      })
      continue
    }
    const abs = path.resolve(rootDir, entry)
    if (!existsSync(abs) || !statSync(abs).isDirectory()) {
      issues.push({
        file: configRel,
        message: `declared directory "${entry}" does not exist`,
      })
      continue
    }
    valid.push(entry)
  }
  return valid
}

interface ParsedTestConfigEntry {
  readonly snapshotDir?: string | undefined
  readonly testDir: string
}

function extractTestConfigs(
  configRel: string,
  rawTestConfigs: unknown,
  issues: AstGrepIssue[],
): ParsedTestConfigEntry[] {
  if (rawTestConfigs === undefined) {
    return []
  }
  if (!Array.isArray(rawTestConfigs)) {
    issues.push({
      file: configRel,
      message: 'testConfigs must be an array',
    })
    return []
  }
  const entries: ParsedTestConfigEntry[] = []
  for (let i = 0, { length } = rawTestConfigs; i < length; i += 1) {
    const entry = rawTestConfigs[i]
    if (!isRecord(entry) || typeof entry['testDir'] !== 'string') {
      issues.push({
        file: configRel,
        message: 'each testConfigs item must declare a string testDir',
      })
      continue
    }
    const rawSnap = entry['snapshotDir']
    if (rawSnap !== undefined) {
      if (typeof rawSnap !== 'string' || !isContainedRelativeDir(rawSnap)) {
        issues.push({
          file: configRel,
          message: `snapshotDir entry "${String(rawSnap)}" must be a relative path inside the repository`,
        })
        entries.push({ testDir: entry['testDir'] })
        continue
      }
      entries.push({ snapshotDir: rawSnap, testDir: entry['testDir'] })
      continue
    }
    entries.push({ testDir: entry['testDir'] })
  }
  return entries
}

function validateRuleDoc(
  doc: unknown,
  relFile: string,
  seenRuleIds: Set<string>,
  issues: AstGrepIssue[],
): void {
  if (!isRecord(doc)) {
    issues.push({ file: relFile, message: 'rule file must be a YAML mapping' })
    return
  }
  const id = doc['id']
  if (typeof id !== 'string' || !KEBAB_ID_RE.test(id)) {
    issues.push({
      file: relFile,
      message: 'rule must declare a valid kebab-case id',
    })
  } else {
    if (seenRuleIds.has(id)) {
      issues.push({ file: relFile, message: `duplicate rule id "${id}"` })
    }
    seenRuleIds.add(id)
  }
  if (typeof doc['language'] !== 'string' || !doc['language'].trim()) {
    issues.push({ file: relFile, message: 'rule must declare a language' })
  }
  if (!isRecord(doc['rule'])) {
    issues.push({ file: relFile, message: 'rule must declare a rule mapping' })
  }
  if (typeof doc['message'] !== 'string' || !doc['message'].trim()) {
    issues.push({
      file: relFile,
      message: 'rule must declare a non-empty message',
    })
  }
  const severity = doc['severity']
  if (severity === 'off') {
    issues.push({
      file: relFile,
      message: 'rule cannot set severity to "off"; remove or scope it instead',
    })
  } else if (
    severity !== undefined &&
    (typeof severity !== 'string' || !VALID_SEVERITIES.has(severity))
  ) {
    issues.push({
      file: relFile,
      message: `invalid rule severity "${String(severity)}"`,
    })
  }
}

function validateUtilDoc(
  doc: unknown,
  relFile: string,
  seenUtilIds: Set<string>,
  issues: AstGrepIssue[],
): void {
  if (!isRecord(doc)) {
    issues.push({ file: relFile, message: 'util file must be a YAML mapping' })
    return
  }
  const id = doc['id']
  if (
    typeof id !== 'string' ||
    !KEBAB_ID_RE.test(id) ||
    !isRecord(doc['rule'])
  ) {
    issues.push({
      file: relFile,
      message: 'util matcher must declare a kebab-case id and a rule mapping',
    })
    return
  }
  if (seenUtilIds.has(id)) {
    issues.push({ file: relFile, message: `duplicate util id "${id}"` })
  }
  seenUtilIds.add(id)
}

function validateTestDoc(
  doc: unknown,
  relFile: string,
  seenRuleIds: Set<string>,
  issues: AstGrepIssue[],
): void {
  if (!isRecord(doc)) {
    issues.push({ file: relFile, message: 'rule test must be a YAML mapping' })
    return
  }
  const id = doc['id']
  if (typeof id !== 'string' || !KEBAB_ID_RE.test(id)) {
    issues.push({
      file: relFile,
      message: 'rule test must declare a kebab-case id',
    })
  } else if (!seenRuleIds.has(id)) {
    issues.push({
      file: relFile,
      message: `rule test references unknown rule id "${id}"`,
    })
  }
  const validCount = Array.isArray(doc['valid']) ? doc['valid'].length : 0
  const invalidCount = Array.isArray(doc['invalid']) ? doc['invalid'].length : 0
  if (validCount + invalidCount === 0) {
    issues.push({
      file: relFile,
      message: 'rule test must declare at least one valid or invalid case',
    })
  }
}

function scanYamlDirs(
  rootDir: string,
  dirs: readonly string[],
  issues: AstGrepIssue[],
  validate: (doc: unknown, relFile: string) => void,
  skipAbsDirs: ReadonlySet<string> = new Set(),
): number {
  let count = 0
  for (const dir of dirs) {
    for (const relFile of listYamlFiles(rootDir, dir, skipAbsDirs)) {
      count += 1
      const docs = parseAllYamlSafe(rootDir, relFile, issues)
      for (let i = 0, { length } = docs; i < length; i += 1) {
        validate(docs[i], relFile)
      }
    }
  }
  return count
}

function extractUtilDirs(
  configRel: string,
  rawUtilDirs: unknown,
  issues: AstGrepIssue[],
): unknown[] {
  if (rawUtilDirs === undefined) {
    return []
  }
  if (!Array.isArray(rawUtilDirs)) {
    issues.push({
      file: configRel,
      message: 'utilDirs must be an array',
    })
    return []
  }
  return rawUtilDirs
}

export function scanAstGrepConfig(rootDir: string): AstGrepScanResult {
  const configRel = existsSync(path.join(rootDir, 'sgconfig.yml'))
    ? 'sgconfig.yml'
    : existsSync(path.join(rootDir, 'sgconfig.yaml'))
      ? 'sgconfig.yaml'
      : undefined
  if (!configRel) {
    return { checkedFiles: 0, issues: [], present: false }
  }

  const issues: AstGrepIssue[] = []
  const parsed = parseYamlSafe(rootDir, configRel, issues)
  if (!isRecord(parsed)) {
    if (issues.length === 0) {
      issues.push({
        file: configRel,
        message: `${configRel} must be a YAML mapping`,
      })
    }
    return { checkedFiles: 1, issues, present: true }
  }

  const rawRuleDirs = Array.isArray(parsed['ruleDirs'])
    ? parsed['ruleDirs']
    : []
  if (rawRuleDirs.length === 0) {
    issues.push({
      file: configRel,
      message: `${configRel} must declare a non-empty ruleDirs list`,
    })
  }

  const rawUtilDirs = extractUtilDirs(configRel, parsed['utilDirs'], issues)
  const testConfigs = extractTestConfigs(
    configRel,
    parsed['testConfigs'],
    issues,
  )

  const ruleDirs = collectValidDirs(rootDir, configRel, rawRuleDirs, issues)
  const utilDirs = collectValidDirs(rootDir, configRel, rawUtilDirs, issues)
  const testDirs = collectValidDirs(
    rootDir,
    configRel,
    testConfigs.map(cfg => cfg.testDir),
    issues,
  )
  const skipSnapshotDirs = new Set<string>()
  for (let i = 0, { length } = testConfigs; i < length; i += 1) {
    const cfg = testConfigs[i]!
    if (cfg.snapshotDir && isContainedRelativeDir(cfg.testDir)) {
      skipSnapshotDirs.add(path.resolve(rootDir, cfg.testDir, cfg.snapshotDir))
    }
  }

  const seenRuleIds = new Set<string>()
  const seenUtilIds = new Set<string>()
  const checkedFiles =
    1 +
    scanYamlDirs(rootDir, ruleDirs, issues, (doc, relFile) =>
      validateRuleDoc(doc, relFile, seenRuleIds, issues),
    ) +
    scanYamlDirs(rootDir, utilDirs, issues, (doc, relFile) =>
      validateUtilDoc(doc, relFile, seenUtilIds, issues),
    ) +
    scanYamlDirs(
      rootDir,
      testDirs,
      issues,
      (doc, relFile) => validateTestDoc(doc, relFile, seenRuleIds, issues),
      skipSnapshotDirs,
    )

  return { checkedFiles, issues, present: true }
}

export function main(
  options?:
    | { argv?: readonly string[] | undefined; repoRoot?: string | undefined }
    | undefined,
): number {
  const opts = { __proto__: null, ...options } as {
    argv?: readonly string[] | undefined
    repoRoot?: string | undefined
  }
  const argv = opts.argv ?? process.argv.slice(2)
  const quiet = argv.includes('--quiet')
  const result = scanAstGrepConfig(opts.repoRoot ?? REPO_ROOT)
  if (result.issues.length > 0) {
    logger.fail(
      '[check-ast-grep-config-is-valid] ast-grep configuration issues found:',
    )
    for (let i = 0, { length } = result.issues; i < length; i += 1) {
      const issue = result.issues[i]!
      logger.fail(`  ${issue.file}: ${issue.message}`)
    }
    return 1
  }
  if (!quiet) {
    debugNs(
      'vowen:check',
      result.present
        ? `[check-ast-grep-config-is-valid] ${result.checkedFiles} ast-grep file(s) validated.`
        : '[check-ast-grep-config-is-valid] no sgconfig.yml present; skipped.',
    )
  }
  return 0
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'validates sgconfig.yml and declared ast-grep rules, utilities, and rule tests',
  help: `Usage: node .vowen/scripts/check/ast-grep-config-is-valid.mts [--quiet]

  --quiet  suppress the pass message`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
