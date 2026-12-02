#!/usr/bin/env node
/**
 * @file Changed-file scoped runner for fast pre-commit / CI enforcement: maps
 *   modified/staged file paths to the exact relevant code-is-law checkers and
 *   runs file-scoped checks ONLY on the matching changed files (zero full-repo
 *   walks on typical commits).
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

import { checkAgentsIndex } from './check-agents-index.mts'
import { checkAstGrepConfig } from './check-ast-grep-config.mts'
import { checkCrossFileParity } from './check-cross-file-parity.mts'
import { checkDockerHygiene } from './check-docker-hygiene.mts'
import { checkDockerignore } from './check-dockerignore.mts'
import { checkFileSizeText, checkFileSizes } from './check-file-size.mts'
import { checkExplicitStateMachines } from './check-explicit-state-machines.mts'
import { checkGitignore } from './check-gitignore.mts'
import { checkGhcr, checkGhcrText, isGhcrScannedFile } from './check-ghcr.mts'
import { checkJsonIntegrity } from './check-json-integrity.mts'
import { checkLinterConfig } from './check-linter-config.mts'
import { checkMarkdownlintConfig } from './check-markdownlint-config.mts'
import { checkPackageScripts } from './check-package-scripts.mts'
import { checkPackageSecurity } from './check-package-security.mts'
import { checkPrettierIgnore } from './check-prettier-ignore.mts'
import {
  checkRolldownConfig,
  checkRolldownConfigText,
} from './check-rolldown-config.mts'
import { checkSecrets, scanSecretsText } from './check-secrets.mts'
import { checkSkillsCatalog } from './check-skills.mts'
import { checkTazeConfig } from './check-taze-config.mts'
import {
  checkTimelessDocs,
  checkTimelessDocsText,
} from './check-timeless-docs.mts'
import { checkTsconfigs } from './check-tsconfig.mts'
import { checkVitestConfig } from './check-vitest-config.mts'
import { checkWorkflows } from './check-workflows.mts'
import { checkWorkspaceSoak } from './check-workspace-soak.mts'
import { checkDeclarativeRulePacks } from './rule-packs.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { readFlagValue, toPosix, withRepoFileIndex } from './shared.mts'

const SECRET_FILE_EXT_RE = /\.(?:mts|mjs|ts|js|md|yml|yaml|json)$/u
const MAX_SCOPED_SECRET_BYTES = 2 * 1024 * 1024

export interface ScopedCheckEntry {
  id: string
  group: 'vowen' | 'security' | 'ci' | 'infra' | 'parity' | 'js'
  repoWide?: boolean
  matches: (filePath: string) => boolean
  run: (
    rootDir: string,
    matchedFiles?: readonly string[],
  ) => { ok: boolean; violations: readonly unknown[] }
}

function runScopedFileSizes(
  rootDir: string,
  matchedFiles?: readonly string[],
): { ok: boolean; violations: readonly unknown[] } {
  if (!matchedFiles || matchedFiles.length === 0) {
    return checkFileSizes(rootDir)
  }
  const violations: unknown[] = []
  for (const rel of matchedFiles) {
    if (
      !rel.endsWith('.mts') ||
      rel.endsWith('.test.mts') ||
      rel.endsWith('.generated.mts')
    ) {
      continue
    }
    const abs = path.resolve(rootDir, rel)
    if (!existsSync(abs)) {
      continue
    }
    const hit = checkFileSizeText(rel, readFileSync(abs, 'utf8'))
    if (hit) {
      violations.push(hit)
    }
  }
  return { ok: violations.length === 0, violations }
}

function runScopedSecrets(
  rootDir: string,
  matchedFiles?: readonly string[],
): { ok: boolean; violations: readonly unknown[] } {
  if (!matchedFiles || matchedFiles.length === 0) {
    return checkSecrets(rootDir)
  }
  const violations: unknown[] = []
  for (const rel of matchedFiles) {
    if (!SECRET_FILE_EXT_RE.test(rel) || rel.endsWith('.test.mts')) {
      continue
    }
    const abs = path.resolve(rootDir, rel)
    if (!existsSync(abs) || statSync(abs).size > MAX_SCOPED_SECRET_BYTES) {
      continue
    }
    violations.push(...scanSecretsText(rel, readFileSync(abs, 'utf8')))
  }
  return { ok: violations.length === 0, violations }
}

function runScopedRolldown(
  rootDir: string,
  matchedFiles?: readonly string[],
): { ok: boolean; violations: readonly unknown[] } {
  if (!matchedFiles || matchedFiles.length === 0) {
    return checkRolldownConfig(rootDir)
  }
  const violations: unknown[] = []
  for (const rel of matchedFiles) {
    if (!/\.config\.(?:mts|ts|mjs|js)$/u.test(rel)) {
      continue
    }
    const abs = path.resolve(rootDir, rel)
    if (!existsSync(abs)) {
      continue
    }
    violations.push(...checkRolldownConfigText(rel, readFileSync(abs, 'utf8')))
  }
  return { ok: violations.length === 0, violations }
}

export const SCOPED_CHECKS: readonly ScopedCheckEntry[] = [
  {
    id: 'agents-index',
    group: 'vowen',
    repoWide: true,
    matches: f => f === 'AGENTS.md' || f.startsWith('agents/'),
    run: rootDir => checkAgentsIndex(rootDir),
  },
  {
    id: 'skills',
    group: 'vowen',
    repoWide: true,
    matches: f => f.includes('/SKILL.md') || f.startsWith('skills/'),
    run: rootDir => checkSkillsCatalog(rootDir),
  },
  {
    id: 'workflows',
    group: 'ci',
    matches: f => f.startsWith('.github/workflows/'),
    run: rootDir => checkWorkflows(rootDir),
  },
  {
    id: 'package-security',
    group: 'security',
    matches: f => f === 'package.json' || f.endsWith('/package.json'),
    run: (rootDir, files) =>
      checkPackageSecurity(
        rootDir,
        files && files.length > 0 ? files : undefined,
      ),
  },
  {
    id: 'package-scripts',
    group: 'js',
    matches: f => f === 'package.json' || f.endsWith('/package.json'),
    run: rootDir => checkPackageScripts(rootDir),
  },
  {
    id: 'linter-config',
    group: 'js',
    matches: f => f === '.oxlintrc.json' || f.startsWith('.config/oxlint'),
    run: rootDir => checkLinterConfig(rootDir),
  },
  {
    id: 'ast-grep-config',
    group: 'js',
    matches: f =>
      f === 'sgconfig.yml' ||
      f === 'sgconfig.yaml' ||
      f.startsWith('.config/ast-grep/'),
    run: rootDir => checkAstGrepConfig(rootDir),
  },
  {
    id: 'markdownlint-config',
    group: 'vowen',
    matches: f => f.includes('markdownlint'),
    run: rootDir => checkMarkdownlintConfig(rootDir),
  },
  {
    id: 'taze-config',
    group: 'vowen',
    matches: f => f.includes('taze.config') || f.startsWith('.tazerc'),
    run: rootDir => checkTazeConfig(rootDir),
  },
  {
    id: 'vitest-config',
    group: 'js',
    matches: f => f.includes('vitest') && f.includes('.config.'),
    run: rootDir => checkVitestConfig(rootDir),
  },
  {
    id: 'rolldown-config',
    group: 'js',
    matches: f => f.includes('rolldown') || f.includes('rollup'),
    run: (rootDir, files) => runScopedRolldown(rootDir, files),
  },
  {
    id: 'tsconfig',
    group: 'js',
    matches: f => f.includes('tsconfig') && f.endsWith('.json'),
    run: (rootDir, files) =>
      checkTsconfigs(rootDir, files && files.length > 0 ? files : undefined),
  },
  {
    id: 'ignore-files',
    group: 'vowen',
    matches: f =>
      f.endsWith('.gitignore') ||
      f.endsWith('.prettierignore') ||
      f.endsWith('.dockerignore'),
    run: rootDir => {
      const a = checkGitignore(rootDir)
      const b = checkPrettierIgnore(rootDir)
      const c = checkDockerignore(rootDir)
      return {
        ok: a.ok && b.ok && c.ok,
        violations: [...a.violations, ...b.violations, ...c.violations],
      }
    },
  },
  {
    id: 'docker-hygiene',
    group: 'infra',
    repoWide: true,
    matches: f => f.includes('Dockerfile'),
    run: rootDir => checkDockerHygiene(rootDir),
  },
  {
    id: 'workspace-soak',
    group: 'security',
    matches: f => f === 'pnpm-workspace.yaml' || f === 'pnpm-lock.yaml',
    run: rootDir => checkWorkspaceSoak(rootDir),
  },
  {
    id: 'cross-file-parity',
    group: 'parity',
    matches: f =>
      f === '.npmrc' ||
      f === '.mise.toml' ||
      f === '.node-version' ||
      f === 'pnpm-workspace.yaml' ||
      f === '.config/fetch-allowlist.json' ||
      f === '.vowen/scripts/constants/soak.mts',
    run: rootDir => checkCrossFileParity(rootDir),
  },
  {
    id: 'json-integrity',
    group: 'js',
    matches: f => f.endsWith('.json'),
    run: (rootDir, files) =>
      checkJsonIntegrity(
        rootDir,
        files && files.length > 0 ? files : undefined,
      ),
  },
  {
    id: 'file-size',
    group: 'vowen',
    matches: f => f.startsWith('packages/check/codify/'),
    run: (rootDir, files) => runScopedFileSizes(rootDir, files),
  },
  {
    id: 'declarative-packs',
    group: 'infra',
    repoWide: true,
    matches: f =>
      /(?:sshd_config|ssh_config|redis\.conf|postgresql\.conf|pg_hba\.conf|otel-collector|\.sops\.ya?ml|dbt_project\.yml|profiles\.yml|traefik\.|envoy\.ya?ml|\.sentryclirc|sentry\.properties|datadog\.ya?ml)$/u.test(
        f,
      ),
    run: rootDir => checkDeclarativeRulePacks(rootDir),
  },
  {
    id: 'timeless-docs',
    group: 'vowen',
    matches: f =>
      f.endsWith('.md') &&
      !f.endsWith('/CHANGELOG.md') &&
      f !== 'CHANGELOG.md' &&
      !f.startsWith('docs/audit/') &&
      (f.startsWith('docs/') ||
        f.startsWith('agents/') ||
        f.startsWith('template/base/universal/docs/') ||
        (f.startsWith('template/base/conditional/') && f.includes('/docs/'))),
    run: (rootDir, files) => {
      if (!files || files.length === 0) {
        return checkTimelessDocs(rootDir)
      }
      const violations: unknown[] = []
      for (const rel of files) {
        const abs = path.resolve(rootDir, rel)
        if (!existsSync(abs)) {
          continue
        }
        violations.push(
          ...checkTimelessDocsText(rel, readFileSync(abs, 'utf8')),
        )
      }
      return { ok: violations.length === 0, violations }
    },
  },
  {
    id: 'ghcr',
    group: 'security',
    matches: isGhcrScannedFile,
    run(rootDir, matchedFiles) {
      if (!matchedFiles || matchedFiles.length === 0) {
        return checkGhcr(rootDir)
      }
      const violations: unknown[] = []
      for (const rel of matchedFiles) {
        const abs = path.resolve(rootDir, rel)
        if (existsSync(abs)) {
          violations.push(...checkGhcrText(rel, readFileSync(abs, 'utf8')))
        }
      }
      return { ok: violations.length === 0, violations }
    },
  },
  {
    id: 'secrets',
    group: 'security',
    matches: () => true,
    run: (rootDir, files) => runScopedSecrets(rootDir, files),
  },
]

export interface ScopedRunSummary {
  ok: boolean
  changedFiles: string[]
  executedChecks: Array<{ id: string; ok: boolean; violations: number }>
}

export function discoverChangedFiles(
  rootDir = REPO_ROOT,
  stagedOnly = false,
): string[] {
  const gitArgs = stagedOnly
    ? ['diff', '--cached', '--name-only', '--diff-filter=ACMR']
    : ['status', '--porcelain']
  const res = spawnSync('git', gitArgs, { cwd: rootDir, encoding: 'utf8' })
  if (res.status !== 0 || !res.stdout) {
    return []
  }
  const files: string[] = []
  for (const rawLine of res.stdout.split('\n')) {
    if (!rawLine.trim()) {
      continue
    }
    const candidate = stagedOnly ? rawLine.trim() : rawLine.slice(3).trim()
    const clean = candidate.includes(' -> ')
      ? candidate.split(' -> ').pop()!
      : candidate
    files.push(toPosix(clean))
  }
  return [...new Set(files)].toSorted()
}

export function selectScopedChecks(
  changedFiles: readonly string[],
  group?: string,
): ScopedCheckEntry[] {
  return SCOPED_CHECKS.filter(entry => {
    if (group && entry.group !== group) {
      return false
    }
    if (changedFiles.length === 0) {
      return Boolean(group)
    }
    return changedFiles.some(file => entry.matches(file))
  })
}

export function runScopedChecks(
  rootDir = REPO_ROOT,
  options: {
    files?: readonly string[]
    stagedOnly?: boolean
    group?: string
  } = {},
): ScopedRunSummary {
  const changedFiles = options.files
    ? [...options.files].map(toPosix).toSorted()
    : discoverChangedFiles(rootDir, Boolean(options.stagedOnly))
  const selected = selectScopedChecks(changedFiles, options.group)
  const needsRepoIndex = selected.some(entry => entry.repoWide)
  const execute = () =>
    selected.map(entry => {
      const matched =
        changedFiles.length > 0
          ? changedFiles.filter(file => entry.matches(file))
          : undefined
      const res = entry.run(rootDir, matched)
      return { id: entry.id, ok: res.ok, violations: res.violations.length }
    })
  const executedChecks = needsRepoIndex
    ? withRepoFileIndex(rootDir, execute)
    : execute()
  return {
    ok: executedChecks.every(item => item.ok),
    changedFiles,
    executedChecks,
  }
}

export function runScopedChecksCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  if (args.includes('--list-checks')) {
    for (const entry of SCOPED_CHECKS) {
      console.log(`${entry.id}\t[${entry.group}]`)
    }
    return 0
  }
  const filesArg = readFlagValue(args, '--files')
  const groupArg = readFlagValue(args, '--group')
  const stagedOnly = args.includes('--staged')
  const files = filesArg
    ? filesArg
        .split(',')
        .map(s => s.trim())
        .filter(Boolean)
    : undefined
  const summary = runScopedChecks(rootDir, {
    ...(files ? { files } : {}),
    stagedOnly,
    ...(groupArg ? { group: groupArg } : {}),
  })
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Scoped checks passed (${summary.executedChecks.length} check(s) for ${summary.changedFiles.length} changed file(s)).`,
    )
  } else {
    for (const item of summary.executedChecks) {
      if (!item.ok) {
        console.error(`FAIL [${item.id}]: ${item.violations} violation(s).`)
      }
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Run only code-is-law checks affected by staged or changed files (--staged, --files a,b, --group <g>, --list-checks)',
  help: 'Usage: node scoped-runner.mts [--staged] [--files a,b] [--group <group>] [--list-checks] [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runScopedChecksCli, meta)
}
