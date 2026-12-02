#!/usr/bin/env node
/**
 * @file Enforce `pnpm-workspace.yaml` hygiene when present: block duplicate
 *   `packages:` entries, parent-directory traversal (`../`), plaintext
 *   `http://` URLs, and Git merge conflict markers.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface PnpmWorkspaceViolation {
  line: number
  rule:
    | 'workspace-duplicate-package'
    | 'workspace-parent-traversal'
    | 'workspace-plaintext-url'
    | 'workspace-conflict-marker'
  message: string
}

export interface PnpmWorkspaceSummary {
  ok: boolean
  present: boolean
  violations: PnpmWorkspaceViolation[]
}

const PLAINTEXT_URL_RE = /http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu
const CONFLICT_RE = /^(?:<<<<<<< |>>>>>>> )/u

export function checkPnpmWorkspaceText(text: string): PnpmWorkspaceViolation[] {
  const violations: PnpmWorkspaceViolation[] = []
  const lines = text.split('\n')
  const seenPackages = new Set<string>()
  let inPackages = false

  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index]!
    const trimmed = raw.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    if (CONFLICT_RE.test(trimmed)) {
      violations.push({
        line: index + 1,
        rule: 'workspace-conflict-marker',
        message: 'Unresolved Git merge conflict marker in pnpm-workspace.yaml.',
      })
      continue
    }
    if (PLAINTEXT_URL_RE.test(trimmed)) {
      violations.push({
        line: index + 1,
        rule: 'workspace-plaintext-url',
        message:
          'Plaintext http:// URL in pnpm-workspace.yaml is forbidden; use https://.',
      })
    }
    if (/^[a-zA-Z0-9_-]+\s*:/u.test(raw)) {
      inPackages = /^packages\s*:/u.test(raw)
      continue
    }
    if (inPackages && trimmed.startsWith('- ')) {
      const entry = trimmed
        .slice(2)
        .trim()
        .replace(/^['"]|['"]$/gu, '')
      if (/(?:^|\/)\.\.(?:\/|$)/u.test(entry)) {
        violations.push({
          line: index + 1,
          rule: 'workspace-parent-traversal',
          message: `Workspace package pattern "${entry}" traverses outside the repository root.`,
        })
      }
      if (seenPackages.has(entry)) {
        violations.push({
          line: index + 1,
          rule: 'workspace-duplicate-package',
          message: `Duplicate workspace package entry "${entry}" in pnpm-workspace.yaml.`,
        })
      } else {
        seenPackages.add(entry)
      }
    }
  }
  return violations
}

export function checkPnpmWorkspace(rootDir = REPO_ROOT): PnpmWorkspaceSummary {
  if (!hasRepoFile(rootDir, 'pnpm-workspace.yaml')) {
    return { ok: true, present: false, violations: [] }
  }
  const violations = checkPnpmWorkspaceText(readTextCached(rootDir, 'pnpm-workspace.yaml'))
  return {
    ok: violations.length === 0,
    present: true,
    violations,
  }
}

export function runCheckPnpmWorkspaceCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkPnpmWorkspace(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      summary.present
        ? 'pnpm-workspace.yaml check passed.'
        : 'pnpm-workspace.yaml check passed (no pnpm-workspace.yaml present).',
    )
  } else {
    for (const v of summary.violations) {
      console.error(
        `FAIL [${v.rule}] pnpm-workspace.yaml:${v.line}: ${v.message}`,
      )
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Validate pnpm-workspace.yaml has no duplicate packages, parent traversal, plaintext URLs, or conflict markers',
  help: 'Usage: node check-pnpm-workspace.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckPnpmWorkspaceCli, meta)
}
