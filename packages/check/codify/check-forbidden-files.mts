#!/usr/bin/env node
/**
 * @file Enforce forbidden-file hygiene under code-is-law: block .env files
 *   (no-.env storage policy), stray LLVM _.profraw coverage dumps, private
 *   keys (_.pem/_.key/_.p12), .DS_Store, and stray temp files (_.tmp/_.orig).
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { collectFiles, getGitTrackedFiles } from './shared.mts'

export interface ForbiddenFileViolation {
  file: string
  rule:
    | 'forbidden-env-file'
    | 'forbidden-profraw'
    | 'forbidden-private-key'
    | 'forbidden-os-junk'
    | 'forbidden-temp-file'
    | 'forbidden-lockstep-matrix'
    | 'forbidden-vowen-markdown'
    | 'forbidden-lockstep-non-json'
    | 'forbidden-expected-fixture'
    | 'non-kebab-markdown-name'
    | 'forbidden-burndown-list'
  message: string
}

export interface ForbiddenFilesSummary {
  ok: boolean
  scannedFiles: number
  violations: ForbiddenFileViolation[]
}

const SAFE_ENV_BASENAMES = new Set([
  '.env.example',
  '.env.sample',
  '.env.template',
])

const ALLOWED_VOWEN_MARKDOWN = new Set([
  '.vowen/scripts/setup/disabled-ca-dir/README.md',
])

const STANDARD_SUBDIR_MARKDOWN = new Set([
  'README.md',
  'AGENTS.md',
  'SKILL.md',
  'CHANGELOG.md',
])

const KEBAB_MD_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*\.md$/u
const BURNDOWN_CONFIG_RE =
  /^\.config\/.*(?:burn-?down|tech-debt-allowlist).*\.(?:json|ya?ml)$/iu

function classifyLayoutViolation(
  relPath: string,
  base: string,
): ForbiddenFileViolation | undefined {
  const firstChar = relPath.charCodeAt(0)
  if (firstChar === 46) {
    if (relPath.startsWith('.vowen/')) {
      if (relPath.startsWith('.vowen/lockstep/') && !base.endsWith('.json')) {
        return {
          file: relPath,
          rule: 'forbidden-lockstep-non-json',
          message: `Lock-step directory file "${relPath}" must be JSON-only.`,
        }
      }
      if (
        (base.endsWith('.md') || base.endsWith('.MD')) &&
        !ALLOWED_VOWEN_MARKDOWN.has(relPath)
      ) {
        return {
          file: relPath,
          rule: 'forbidden-vowen-markdown',
          message: `Markdown file "${relPath}" is disallowed inside .vowen/; move narrative docs under docs/ or agents/.`,
        }
      }
    } else if (
      relPath.startsWith('.config/') &&
      BURNDOWN_CONFIG_RE.test(relPath)
    ) {
      return {
        file: relPath,
        rule: 'forbidden-burndown-list',
        message: `Burn-down allowlist "${relPath}" is forbidden; fix findings instead of landing a burn-down list.`,
      }
    }
  } else if (firstChar === 99 && relPath.startsWith('conformance/matrix/')) {
    return {
      file: relPath,
      rule: 'forbidden-lockstep-matrix',
      message: `Lock-step matrix "${relPath}" belongs in .vowen/lockstep.json or .vowen/lockstep/*.json, never conformance/matrix/.`,
    }
  } else if (
    (firstChar === 100 && relPath.startsWith('docs/')) ||
    (firstChar === 97 && relPath.startsWith('agents/'))
  ) {
    if (
      (base.endsWith('.md') || base.toLowerCase().endsWith('.md')) &&
      !STANDARD_SUBDIR_MARKDOWN.has(base) &&
      !KEBAB_MD_RE.test(base)
    ) {
      return {
        file: relPath,
        rule: 'non-kebab-markdown-name',
        message: `Markdown file "${relPath}" must use lowercase-with-hyphens.md naming.`,
      }
    }
  }
  if (base.endsWith('.expected.json')) {
    return {
      file: relPath,
      rule: 'forbidden-expected-fixture',
      message: `Reference fixture "${relPath}" must be named *.golden.json, never *.expected.json.`,
    }
  }
  return undefined
}

export function classifyForbiddenFile(
  relPath: string,
): ForbiddenFileViolation | undefined {
  const firstChar = relPath.charCodeAt(0)
  if (
    firstChar !== 46 &&
    firstChar !== 99 &&
    firstChar !== 100 &&
    firstChar !== 97
  ) {
    const lastChar = relPath.charCodeAt(relPath.length - 1)
    if (
      (lastChar === 115 &&
        (relPath.endsWith('.mts') ||
          relPath.endsWith('.ts') ||
          relPath.endsWith('.js') ||
          relPath.endsWith('.mjs'))) ||
      (lastChar === 110 &&
        relPath.endsWith('.json') &&
        !relPath.endsWith('.expected.json')) ||
      (lastChar === 100 && relPath.endsWith('.md'))
    ) {
      return undefined
    }
  }
  const slashIdx = relPath.lastIndexOf('/')
  const base = slashIdx === -1 ? relPath : relPath.slice(slashIdx + 1)
  const layoutHit = classifyLayoutViolation(relPath, base)
  if (layoutHit) {
    return layoutHit
  }
  if (
    base.endsWith('.mts') ||
    base.endsWith('.ts') ||
    base.endsWith('.js') ||
    base.endsWith('.mjs') ||
    base.endsWith('.json') ||
    base.endsWith('.md')
  ) {
    return undefined
  }
  if (
    (base === '.env' || base.startsWith('.env.')) &&
    !SAFE_ENV_BASENAMES.has(base)
  ) {
    return {
      file: relPath,
      rule: 'forbidden-env-file',
      message: `Environment file "${relPath}" violates Vowen's no-.env storage policy.`,
    }
  }
  if (base.endsWith('.profraw')) {
    return {
      file: relPath,
      rule: 'forbidden-profraw',
      message: `Stray LLVM coverage profile "${relPath}" must not be committed.`,
    }
  }
  if (base.endsWith('.pem') || base.endsWith('.key') || base.endsWith('.p12')) {
    return {
      file: relPath,
      rule: 'forbidden-private-key',
      message: `Private key or certificate material "${relPath}" must not be stored in the repo.`,
    }
  }
  if (base === '.DS_Store' || base === 'Thumbs.db') {
    return {
      file: relPath,
      rule: 'forbidden-os-junk',
      message: `OS metadata file "${relPath}" must not be committed.`,
    }
  }
  if (base.endsWith('.tmp') || base.endsWith('.orig')) {
    return {
      file: relPath,
      rule: 'forbidden-temp-file',
      message: `Temporary file "${relPath}" must not be committed.`,
    }
  }
  return undefined
}

function listCandidateFiles(rootDir: string): readonly string[] {
  const tracked = getGitTrackedFiles(rootDir)
  if (tracked) {
    return tracked
  }
  const files: string[] = []
  collectFiles(rootDir, rootDir, () => true, files, true)
  return files.toSorted()
}

export function checkForbiddenFiles(
  rootDir = REPO_ROOT,
  files?: readonly string[],
): ForbiddenFilesSummary {
  const candidates = files ?? listCandidateFiles(rootDir)
  const violations: ForbiddenFileViolation[] = []
  for (const relFile of candidates) {
    const hit = classifyForbiddenFile(relFile)
    if (hit) {
      violations.push(hit)
    }
  }
  return {
    ok: violations.length === 0,
    scannedFiles: candidates.length,
    violations,
  }
}

export function runCheckForbiddenFilesCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkForbiddenFiles(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Forbidden files check passed (${summary.scannedFiles} file(s) scanned).`,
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
    'Block .env files, LLVM *.profraw dumps, private keys, OS junk, and stray temp files',
  help: 'Usage: node check-forbidden-files.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckForbiddenFilesCli, meta)
}
