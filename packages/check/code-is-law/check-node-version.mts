#!/usr/bin/env node
/**
 * @file Enforce Node version pin hygiene across `.node-version` / `.nvmrc`:
 *   - Must be a pinned numeric/semver version (no `latest`, `node`, `lts/*`).
 *   - Must be single-line LF-only.
 *   - Must stay consistent with `.mise.toml` `[tools].node` and satisfy
 *     `package.json` `engines.node` minimum major when present.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface NodeVersionViolation {
  file: string
  rule:
    | 'node-version-invalid'
    | 'node-version-crlf'
    | 'node-version-mise-mismatch'
    | 'node-version-below-engine'
  message: string
}

export interface NodeVersionSummary {
  ok: boolean
  checkedFiles: number
  violations: NodeVersionViolation[]
}

const VALID_NODE_PIN_RE = /^v?\d+(?:\.\d+(?:\.\d+(?:-[A-Za-z0-9.-]+)?)?)?$/u
const MISE_NODE_RE = /^node\s*=\s*['"]([^'"]+)['"]/u

function extractMiseNodeVersion(miseText: string): string | undefined {
  let inTools = false
  for (const raw of miseText.split('\n')) {
    const trimmed = raw.trim()
    if (trimmed.startsWith('[')) {
      inTools = /^\[tools\]$/iu.test(trimmed)
      continue
    }
    if (inTools) {
      const m = MISE_NODE_RE.exec(trimmed)
      if (m?.[1]) {
        return m[1].trim()
      }
    }
  }
  return undefined
}

function extractMinEngineMajor(pkgText: string): number | undefined {
  try {
    const parsed = JSON.parse(pkgText) as { engines?: { node?: unknown } }
    const spec = parsed.engines?.node
    if (typeof spec !== 'string') {
      return undefined
    }
    const m = /(?:>=|\^|~)?\s*(\d+)/u.exec(spec)
    return m?.[1] ? Number.parseInt(m[1], 10) : undefined
  } catch {
    return undefined
  }
}

export function checkNodeVersionText(
  relPath: string,
  rawText: string,
  options: { miseNode?: string; minEngineMajor?: number } = {},
): NodeVersionViolation[] {
  const violations: NodeVersionViolation[] = []
  if (rawText.includes('\r\n')) {
    violations.push({
      file: relPath,
      rule: 'node-version-crlf',
      message: `${relPath} contains CRLF line endings; normalize to LF.`,
    })
  }
  const lines = rawText
    .replaceAll('\r\n', '\n')
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean)
  const value = lines[0] ?? ''
  if (lines.length !== 1 || !VALID_NODE_PIN_RE.test(value)) {
    violations.push({
      file: relPath,
      rule: 'node-version-invalid',
      message: `${relPath} must contain a single pinned Node version (got "${value}").`,
    })
    return violations
  }

  const normalized = value.replace(/^v/u, '')
  if (
    options.miseNode &&
    options.miseNode.replace(/^v/u, '') !== normalized
  ) {
    violations.push({
      file: relPath,
      rule: 'node-version-mise-mismatch',
      message: `${relPath} ("${normalized}") disagrees with .mise.toml [tools].node ("${options.miseNode}").`,
    })
  }
  const major = Number.parseInt(normalized.split('.')[0] ?? '0', 10)
  if (
    options.minEngineMajor !== undefined &&
    major < options.minEngineMajor
  ) {
    violations.push({
      file: relPath,
      rule: 'node-version-below-engine',
      message: `${relPath} major ${major} is below package.json engines.node minimum major ${options.minEngineMajor}.`,
    })
  }
  return violations
}

export function checkNodeVersion(
  rootDir = REPO_ROOT,
  files: readonly string[] = ['.node-version', '.nvmrc'],
): NodeVersionSummary {
  const miseNode = hasRepoFile(rootDir, '.mise.toml')
    ? extractMiseNodeVersion(readTextCached(rootDir, '.mise.toml'))
    : undefined
  const minEngineMajor = hasRepoFile(rootDir, 'package.json')
    ? extractMinEngineMajor(readTextCached(rootDir, 'package.json'))
    : undefined

  const violations: NodeVersionViolation[] = []
  let checkedFiles = 0
  for (const relPath of files) {
    if (!hasRepoFile(rootDir, relPath)) {
      continue
    }
    checkedFiles += 1
    violations.push(
      ...checkNodeVersionText(relPath, readTextCached(rootDir, relPath), {
        miseNode,
        minEngineMajor,
      }),
    )
  }
  return {
    ok: violations.length === 0,
    checkedFiles,
    violations,
  }
}

export function runCheckNodeVersionCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkNodeVersion(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Node version check passed (${summary.checkedFiles} pin file(s) verified).`,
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
    'Validate .node-version/.nvmrc pins are valid semver, LF-only, and consistent with .mise.toml and engines.node',
  help: 'Usage: node check-node-version.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckNodeVersionCli, meta)
}
