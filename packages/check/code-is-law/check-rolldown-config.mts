#!/usr/bin/env node
/**
 * @file Enforce Rolldown/Rollup bundler configuration hygiene: keep outputs
 *   auditable (no `minify: true`), preserve treeshaking (`treeshake: false`
 *   forbidden), forbid `eval` sourcemaps and `strict: false`, and reject
 *   hardcoded local filesystem paths.
 */

import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'

import { openCleanBlobScope } from './blob-cache.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import {
  collectFiles,
  getActiveRepoFileIndex,
  readTextCached,
} from './shared.mts'

export interface RolldownConfigViolation {
  file: string
  line: number
  rule:
    | 'bundler-minified-output'
    | 'bundler-treeshake-disabled'
    | 'bundler-eval-sourcemap'
    | 'bundler-strict-disabled'
    | 'bundler-hardcoded-abs-path'
  message: string
}

export interface RolldownConfigSummary {
  ok: boolean
  checkedFiles: number
  violations: RolldownConfigViolation[]
}

const ROOT_BUNDLER_RE =
  /^(?:rolldown|rollup)(?:\.[^.]+)*\.config\.(?:mts|ts|mjs|js)$/u
const CONFIG_BUNDLER_RE = /\.config\.(?:mts|ts|mjs|js)$/u

const RULES: ReadonlyArray<{
  rule: RolldownConfigViolation['rule']
  re: RegExp
  message: string
}> = [
  {
    rule: 'bundler-minified-output',
    re: /\bminify\s*:\s*true\b/u,
    message:
      'Keep bundler output auditable; do not set minify: true in Rolldown/Rollup config.',
  },
  {
    rule: 'bundler-treeshake-disabled',
    re: /\btreeshake\s*:\s*false\b/u,
    message: 'Do not disable treeshaking (treeshake: false) in bundler config.',
  },
  {
    rule: 'bundler-eval-sourcemap',
    re: /\bsourcemap\s*:\s*['"][^'"]*eval[^'"]*['"]/u,
    message: 'Avoid eval-based sourcemaps in bundler config.',
  },
  {
    rule: 'bundler-strict-disabled',
    re: /\bstrict\s*:\s*false\b/u,
    message: 'Do not disable strict mode (strict: false) in bundler output.',
  },
  {
    rule: 'bundler-hardcoded-abs-path',
    re: /['"](?:\/Users\/|\/home\/|[A-Za-z]:\\)/u,
    message: 'Avoid hardcoded local filesystem paths in bundler config.',
  },
]

export function checkRolldownConfigText(
  relFile: string,
  text: string,
): RolldownConfigViolation[] {
  const violations: RolldownConfigViolation[] = []
  const lines = text.split('\n')
  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = lines[index]!.trim()
    if (
      !trimmed ||
      trimmed.startsWith('//') ||
      trimmed.startsWith('*') ||
      trimmed.startsWith('/*')
    ) {
      continue
    }
    const prev = index > 0 ? lines[index - 1]!.trim() : ''
    for (const spec of RULES) {
      if (
        spec.rule === 'bundler-minified-output' &&
        /oxlint-disable-next-line\s+vowen\/no-minified-bundler-output\s+--\s+\S/u.test(
          prev,
        )
      ) {
        continue
      }
      if (spec.re.test(trimmed)) {
        violations.push({
          file: relFile,
          line: index + 1,
          rule: spec.rule,
          message: spec.message,
        })
      }
    }
  }
  return violations
}

function findBundlerConfigs(rootDir: string): string[] {
  const found: string[] = []
  const index = getActiveRepoFileIndex(rootDir)
  if (index) {
    for (const item of index.dirChildren.get('') ?? []) {
      if (ROOT_BUNDLER_RE.test(item.base)) {
        found.push(item.base)
      }
    }
    for (const item of index.bySubDir.get('.config/rolldown') ?? []) {
      if (CONFIG_BUNDLER_RE.test(item.base)) {
        found.push(item.rel)
      }
    }
    return found.toSorted()
  }
  for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
    if (entry.isFile() && ROOT_BUNDLER_RE.test(entry.name)) {
      found.push(entry.name)
    }
  }
  const rolldownDir = path.resolve(rootDir, '.config/rolldown')
  if (existsSync(rolldownDir)) {
    collectFiles(
      rootDir,
      rolldownDir,
      name => CONFIG_BUNDLER_RE.test(name),
      found,
    )
  }
  return found.toSorted()
}

export function checkRolldownConfig(
  rootDir = REPO_ROOT,
): RolldownConfigSummary {
  const files = findBundlerConfigs(rootDir)
  const index = getActiveRepoFileIndex(rootDir)
  const cleanScope = openCleanBlobScope(rootDir, index, 'rolldown-config')
  const violations: RolldownConfigViolation[] = []
  for (const rel of files) {
    if (cleanScope?.isClean(rel)) {
      continue
    }
    const hits = checkRolldownConfigText(rel, readTextCached(rootDir, rel))
    if (hits.length === 0) {
      cleanScope?.markClean(rel)
    } else {
      violations.push(...hits)
    }
  }
  cleanScope?.flush()
  return { ok: violations.length === 0, checkedFiles: files.length, violations }
}

export function runCheckRolldownConfigCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkRolldownConfig(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Rolldown config check passed (${summary.checkedFiles} file(s) verified).`,
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] ${v.file}:${v.line}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Enforce Rolldown/Rollup bundler config hygiene (auditable unminified output, treeshaking, strict mode, portable paths)',
  help: 'Usage: node check-rolldown-config.mts [--json]',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckRolldownConfigCli, meta)
}
