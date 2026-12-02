#!/usr/bin/env node
/**
 * @file Validate ast-grep configuration (`sgconfig.yml`), rule files, utility
 *   files, and rule-test files when `sgconfig.yml` or `sgconfig.yaml` is
 *   present in a repository.
 */

import { existsSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'

import {
  isSafeRelativeDir,
  parseSgConfigDirs,
  parseSgConfigFull,
  readTopLevelFields,
  splitYamlDocuments,
} from './ast-grep-yaml.mts'
import type {
  AstGrepDocFields,
  ParsedSgConfig,
  ParsedSgTestConfig,
} from './ast-grep-yaml.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export { isSafeRelativeDir, parseSgConfigDirs }
export type { ParsedSgConfig, ParsedSgTestConfig }

export type AstGrepViolationRule =
  | 'ast-grep-missing-rule-dirs'
  | 'ast-grep-unsafe-dir'
  | 'ast-grep-missing-dir'
  | 'ast-grep-invalid-rule-id'
  | 'ast-grep-duplicate-rule-id'
  | 'ast-grep-missing-language'
  | 'ast-grep-missing-rule'
  | 'ast-grep-missing-message'
  | 'ast-grep-disabled-rule'
  | 'ast-grep-invalid-severity'
  | 'ast-grep-invalid-util'
  | 'ast-grep-orphan-rule-test'
  | 'ast-grep-empty-rule-test'

export interface AstGrepConfigViolation {
  file: string
  rule: AstGrepViolationRule
  message: string
}

export interface AstGrepConfigSummary {
  ok: boolean
  present: boolean
  checkedFiles: number
  violations: AstGrepConfigViolation[]
}

const VALID_SEVERITIES = new Set(['error', 'warning', 'info', 'hint'])
const KEBAB_ID_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u

export function checkAstGrepConfigText(
  text: string,
  relPath = 'sgconfig.yml',
): AstGrepConfigViolation[] {
  const violations: AstGrepConfigViolation[] = []
  const parsed = parseSgConfigFull(text)

  if (parsed.ruleDirs.length === 0) {
    violations.push({
      file: relPath,
      rule: 'ast-grep-missing-rule-dirs',
      message: `${relPath} must declare at least one entry in ruleDirs.`,
    })
  }

  const allDirs = [
    ...parsed.ruleDirs,
    ...parsed.utilDirs,
    ...parsed.testConfigs.flatMap(cfg =>
      cfg.snapshotDir ? [cfg.testDir, cfg.snapshotDir] : [cfg.testDir],
    ),
  ]
  for (const dir of allDirs) {
    if (!isSafeRelativeDir(dir)) {
      violations.push({
        file: relPath,
        rule: 'ast-grep-unsafe-dir',
        message: `Directory "${dir}" in ${relPath} must be a relative path inside the repository.`,
      })
    }
  }
  return violations
}

function validateTestFields(
  fields: AstGrepDocFields,
  relPath: string,
  violations: AstGrepConfigViolation[],
): void {
  if (!fields.id || !KEBAB_ID_RE.test(fields.id)) {
    violations.push({
      file: relPath,
      rule: 'ast-grep-invalid-rule-id',
      message: `Rule test "${relPath}" must declare a valid kebab-case rule id.`,
    })
  }
  if (!fields.hasValidCase && !fields.hasInvalidCase) {
    violations.push({
      file: relPath,
      rule: 'ast-grep-empty-rule-test',
      message: `Rule test "${relPath}" must declare at least one valid or invalid test list.`,
    })
  }
}

function validateRuleFields(
  fields: AstGrepDocFields,
  relPath: string,
  violations: AstGrepConfigViolation[],
): void {
  if (!fields.id || !KEBAB_ID_RE.test(fields.id)) {
    violations.push({
      file: relPath,
      rule: 'ast-grep-invalid-rule-id',
      message: `Rule "${relPath}" must declare a kebab-case id (for example "no-eval-call").`,
    })
  }
  if (!fields.language) {
    violations.push({
      file: relPath,
      rule: 'ast-grep-missing-language',
      message: `Rule "${relPath}" must declare a target language.`,
    })
  }
  if (!fields.hasRule) {
    violations.push({
      file: relPath,
      rule: 'ast-grep-missing-rule',
      message: `Rule "${relPath}" must declare a rule matcher block.`,
    })
  }
  if (!fields.message) {
    violations.push({
      file: relPath,
      rule: 'ast-grep-missing-message',
      message: `Rule "${relPath}" must declare a non-empty diagnostic message.`,
    })
  }
  if (fields.severity === 'off') {
    violations.push({
      file: relPath,
      rule: 'ast-grep-disabled-rule',
      message: `Rule "${relPath}" cannot set severity to "off"; remove or scope the rule instead.`,
    })
  } else if (fields.severity && !VALID_SEVERITIES.has(fields.severity)) {
    violations.push({
      file: relPath,
      rule: 'ast-grep-invalid-severity',
      message: `Rule "${relPath}" has invalid severity "${fields.severity}".`,
    })
  }
}

function validateDocFields(
  fields: AstGrepDocFields,
  relPath: string,
  kind: 'rule' | 'util' | 'test',
  violations: AstGrepConfigViolation[],
): void {
  if (kind === 'test') {
    validateTestFields(fields, relPath, violations)
    return
  }
  if (kind === 'util') {
    if (!fields.id || !KEBAB_ID_RE.test(fields.id) || !fields.hasRule) {
      violations.push({
        file: relPath,
        rule: 'ast-grep-invalid-util',
        message: `Utility matcher "${relPath}" must declare a kebab-case id and a rule block.`,
      })
    }
    return
  }
  validateRuleFields(fields, relPath, violations)
}

export function checkAstGrepRuleText(
  text: string,
  relPath: string,
  kind: 'rule' | 'util' | 'test' = 'rule',
): {
  id: string | undefined
  ids: string[]
  violations: AstGrepConfigViolation[]
} {
  const ids: string[] = []
  const violations: AstGrepConfigViolation[] = []
  for (const docText of splitYamlDocuments(text)) {
    const fields = readTopLevelFields(docText)
    validateDocFields(fields, relPath, kind, violations)
    if (fields.id) {
      ids.push(fields.id)
    }
  }
  return { id: ids[0], ids, violations }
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
  const found: string[] = []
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
        found.push(nextRel)
      }
    }
  }
  walk(absDir, baseRel)
  return found.toSorted()
}

function checkDeclaredDirsExist(
  rootDir: string,
  configRel: string,
  dirs: readonly string[],
  violations: AstGrepConfigViolation[],
): string[] {
  const existing: string[] = []
  for (const dir of dirs) {
    if (!isSafeRelativeDir(dir)) {
      continue
    }
    const abs = path.resolve(rootDir, dir)
    if (!existsSync(abs) || !statSync(abs).isDirectory()) {
      violations.push({
        file: configRel,
        rule: 'ast-grep-missing-dir',
        message: `Directory "${dir}" declared in ${configRel} does not exist.`,
      })
      continue
    }
    existing.push(dir)
  }
  return existing
}

function scanValidatedDirs(
  rootDir: string,
  dirs: readonly string[],
  kind: 'rule' | 'util' | 'test',
  seenRuleIds: Set<string>,
  seenUtilIds: Set<string>,
  violations: AstGrepConfigViolation[],
  skipAbsDirs: ReadonlySet<string> = new Set(),
): number {
  let count = 0
  for (const dir of dirs) {
    for (const relFile of listYamlFiles(rootDir, dir, skipAbsDirs)) {
      count += 1
      const result = checkAstGrepRuleText(
        readTextCached(rootDir, relFile),
        relFile,
        kind,
      )
      violations.push(...result.violations)
      for (const id of result.ids) {
        if (kind === 'rule') {
          if (seenRuleIds.has(id)) {
            violations.push({
              file: relFile,
              rule: 'ast-grep-duplicate-rule-id',
              message: `Duplicate ast-grep rule id "${id}" in "${relFile}".`,
            })
          }
          seenRuleIds.add(id)
        } else if (kind === 'util') {
          if (seenUtilIds.has(id)) {
            violations.push({
              file: relFile,
              rule: 'ast-grep-invalid-util',
              message: `Duplicate ast-grep utility id "${id}" in "${relFile}".`,
            })
          }
          seenUtilIds.add(id)
        } else if (!seenRuleIds.has(id)) {
          violations.push({
            file: relFile,
            rule: 'ast-grep-orphan-rule-test',
            message: `Rule test "${relFile}" references unknown rule id "${id}".`,
          })
        }
      }
    }
  }
  return count
}

export function checkAstGrepConfig(rootDir = REPO_ROOT): AstGrepConfigSummary {
  const configRel = hasRepoFile(rootDir, 'sgconfig.yml')
    ? 'sgconfig.yml'
    : hasRepoFile(rootDir, 'sgconfig.yaml')
      ? 'sgconfig.yaml'
      : undefined
  if (!configRel) {
    return { ok: true, present: false, checkedFiles: 0, violations: [] }
  }

  const configText = readTextCached(rootDir, configRel)
  const violations = checkAstGrepConfigText(configText, configRel)
  const parsed = parseSgConfigFull(configText)

  const ruleDirs = checkDeclaredDirsExist(
    rootDir,
    configRel,
    parsed.ruleDirs,
    violations,
  )
  const utilDirs = checkDeclaredDirsExist(
    rootDir,
    configRel,
    parsed.utilDirs,
    violations,
  )
  const testDirs = checkDeclaredDirsExist(
    rootDir,
    configRel,
    parsed.testConfigs.map(cfg => cfg.testDir),
    violations,
  )
  const skipSnapshotDirs = new Set<string>()
  for (const cfg of parsed.testConfigs) {
    if (
      cfg.snapshotDir &&
      isSafeRelativeDir(cfg.testDir) &&
      isSafeRelativeDir(cfg.snapshotDir)
    ) {
      skipSnapshotDirs.add(path.resolve(rootDir, cfg.testDir, cfg.snapshotDir))
    }
  }

  const seenRuleIds = new Set<string>()
  const seenUtilIds = new Set<string>()
  const checkedFiles =
    1 +
    scanValidatedDirs(
      rootDir,
      ruleDirs,
      'rule',
      seenRuleIds,
      seenUtilIds,
      violations,
    ) +
    scanValidatedDirs(
      rootDir,
      utilDirs,
      'util',
      seenRuleIds,
      seenUtilIds,
      violations,
    ) +
    scanValidatedDirs(
      rootDir,
      testDirs,
      'test',
      seenRuleIds,
      seenUtilIds,
      violations,
      skipSnapshotDirs,
    )

  return {
    ok: violations.length === 0,
    present: true,
    checkedFiles,
    violations,
  }
}

export function runCheckAstGrepConfigCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkAstGrepConfig(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      summary.present
        ? `ast-grep config check passed (${summary.checkedFiles} file(s) verified).`
        : 'ast-grep config check passed (no sgconfig.yml present).',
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
    'Validate sgconfig.yml, ast-grep rules, utilities, and rule tests when present',
  help: 'Usage: node check-ast-grep-config.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckAstGrepConfigCli, meta)
}
