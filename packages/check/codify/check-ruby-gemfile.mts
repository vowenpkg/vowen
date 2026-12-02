#!/usr/bin/env node
/**
 * @file Enforce Ruby `Gemfile` supply-chain hygiene when present: block
 *   plaintext `http://` gem sources, embedded credentials in source URLs, and
 *   unpinned `:git`/`:github` gems missing `ref:`/`tag:`.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface RubyGemfileViolation {
  line: number
  rule:
    | 'gemfile-plaintext-source'
    | 'gemfile-embedded-creds'
    | 'gemfile-unpinned-git-gem'
  message: string
}

export interface RubyGemfileSummary {
  ok: boolean
  present: boolean
  violations: RubyGemfileViolation[]
}

const PLAINTEXT_SOURCE_RE =
  /^source\s+['"]http:\/\/(?!(?:localhost|127\.0\.0\.1))/iu
const EMBEDDED_CREDS_RE = /https?:\/\/[^/\s'"@:]+:[^/\s'"@]+@[^\s'"]+/iu
const GIT_GEM_RE = /^gem\s+[^\n]*(?:git:|github:|:git\s*=>|:github\s*=>)/u
const PINNED_GIT_RE = /(?:ref:|tag:|:ref\s*=>|:tag\s*=>)/u

export function checkRubyGemfileText(text: string): RubyGemfileViolation[] {
  const violations: RubyGemfileViolation[] = []
  const lines = text.split('\n')
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    if (PLAINTEXT_SOURCE_RE.test(trimmed)) {
      violations.push({
        line: index + 1,
        rule: 'gemfile-plaintext-source',
        message: 'Plaintext http:// Gemfile source is forbidden; use https://.',
      })
    }
    if (EMBEDDED_CREDS_RE.test(trimmed)) {
      violations.push({
        line: index + 1,
        rule: 'gemfile-embedded-creds',
        message: 'Embedded credentials in Gemfile URL are forbidden.',
      })
    }
    if (GIT_GEM_RE.test(trimmed) && !PINNED_GIT_RE.test(trimmed)) {
      violations.push({
        line: index + 1,
        rule: 'gemfile-unpinned-git-gem',
        message: 'Git-sourced gem must pin an explicit `ref:` or `tag:`.',
      })
    }
  }
  return violations
}

export function checkRubyGemfile(rootDir = REPO_ROOT): RubyGemfileSummary {
  if (!hasRepoFile(rootDir, 'Gemfile')) {
    return { ok: true, present: false, violations: [] }
  }
  const violations = checkRubyGemfileText(readTextCached(rootDir, 'Gemfile'))
  return {
    ok: violations.length === 0,
    present: true,
    violations,
  }
}

export function runCheckRubyGemfileCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkRubyGemfile(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      summary.present
        ? 'Gemfile check passed.'
        : 'Gemfile check passed (no Gemfile present).',
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] Gemfile:${v.line}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Validate Gemfile uses HTTPS sources, no embedded credentials, and pinned git refs/tags',
  help: 'Usage: node check-ruby-gemfile.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckRubyGemfileCli, meta)
}
