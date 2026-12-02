#!/usr/bin/env node
/**
 * @file Enforce Python supply-chain hygiene when `pyproject.toml` or
 *   `requirements*.txt` exist: block plaintext `http://` index URLs, embedded
 *   credentials in index URLs, and unpinned wildcard/floating git dependencies.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readRepoDirFiles, readTextCached } from './shared.mts'

export interface PythonConfigViolation {
  file: string
  line: number
  rule:
    | 'python-plaintext-index-url'
    | 'python-embedded-index-creds'
    | 'python-unpinned-dep'
  message: string
}

export interface PythonConfigSummary {
  ok: boolean
  checkedFiles: number
  violations: PythonConfigViolation[]
}

const PLAINTEXT_INDEX_RE =
  /(?:--(?:extra-)?index-url|url\s*=)\s*['"]?http:\/\/(?!(?:localhost|127\.0\.0\.1))/iu
const EMBEDDED_CREDS_RE = /https?:\/\/[^/\s'"@:]+:[^/\s'"@]+@[^\s'"]+/iu
const UNPINNED_DEP_RE =
  /(?:==\s*\*|git\+http:\/\/|git\+https:\/\/[^\s'"@]+@(?:main|master|HEAD)\b)/iu

export function checkPythonConfigText(
  relPath: string,
  text: string,
): PythonConfigViolation[] {
  const violations: PythonConfigViolation[] = []
  const lines = text.split('\n')
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    if (PLAINTEXT_INDEX_RE.test(trimmed)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'python-plaintext-index-url',
        message:
          'Plaintext http:// Python package index URL is forbidden; use https://.',
      })
    }
    if (EMBEDDED_CREDS_RE.test(trimmed)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'python-embedded-index-creds',
        message: 'Embedded credentials in Python index/repo URL are forbidden.',
      })
    }
    if (UNPINNED_DEP_RE.test(trimmed)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'python-unpinned-dep',
        message:
          'Wildcard `==*`, plaintext `git+http://`, or floating `@main`/`@master` Python dependency is forbidden.',
      })
    }
  }
  return violations
}

export function checkPythonConfig(
  rootDir = REPO_ROOT,
  files?: readonly string[],
): PythonConfigSummary {
  const candidates = files
    ? [...files]
    : (readRepoDirFiles(rootDir, '') ?? [])
        .filter(
          name =>
            name === 'pyproject.toml' ||
            /^requirements(?:[-_.][a-zA-Z0-9_-]+)?\.txt$/u.test(name),
        )
        .toSorted()

  const violations: PythonConfigViolation[] = []
  let checkedFiles = 0
  for (const relPath of candidates) {
    if (!hasRepoFile(rootDir, relPath)) {
      continue
    }
    checkedFiles += 1
    violations.push(
      ...checkPythonConfigText(relPath, readTextCached(rootDir, relPath)),
    )
  }
  return {
    ok: violations.length === 0,
    checkedFiles,
    violations,
  }
}

export function runCheckPythonConfigCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkPythonConfig(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Python config check passed (${summary.checkedFiles} file(s) verified).`,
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
    'Validate pyproject.toml and requirements*.txt supply-chain hygiene (HTTPS indexes, no embedded creds, pinned deps)',
  help: 'Usage: node check-python-config.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckPythonConfigCli, meta)
}
