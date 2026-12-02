#!/usr/bin/env node
/**
 * @file Enforce `.mise.toml` supply-chain hygiene when present: block unpinned
 *   `"latest"` tool versions, plaintext `http://` URLs/registries, and
 *   `curl|sh` remote pipes inside tasks.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface MiseConfigViolation {
  line: number
  rule: 'mise-latest-tool' | 'mise-plaintext-url' | 'mise-curl-pipe-shell'
  message: string
}

export interface MiseConfigSummary {
  ok: boolean
  present: boolean
  violations: MiseConfigViolation[]
}

const LATEST_TOOL_RE = /^[a-zA-Z0-9_.:/-]+\s*=\s*['"]latest['"]/u
const PLAINTEXT_URL_RE = /http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu
const CURL_PIPE_RE = /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh)\b/u

export function checkMiseConfigText(text: string): MiseConfigViolation[] {
  const violations: MiseConfigViolation[] = []
  const lines = text.split('\n')
  let inToolsSection = false

  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    if (trimmed.startsWith('[')) {
      inToolsSection = /^\[tools\]$/iu.test(trimmed)
      continue
    }
    if (inToolsSection && LATEST_TOOL_RE.test(trimmed)) {
      violations.push({
        line: index + 1,
        rule: 'mise-latest-tool',
        message:
          'Unpinned "latest" tool version in .mise.toml [tools] is forbidden; pin an explicit version.',
      })
    }
    if (PLAINTEXT_URL_RE.test(trimmed)) {
      violations.push({
        line: index + 1,
        rule: 'mise-plaintext-url',
        message:
          'Plaintext http:// URL in .mise.toml is forbidden; use https://.',
      })
    }
    if (CURL_PIPE_RE.test(trimmed)) {
      violations.push({
        line: index + 1,
        rule: 'mise-curl-pipe-shell',
        message:
          'Piping curl/wget directly into a shell in .mise.toml is forbidden.',
      })
    }
  }
  return violations
}

export function checkMiseConfig(rootDir = REPO_ROOT): MiseConfigSummary {
  if (!hasRepoFile(rootDir, '.mise.toml')) {
    return { ok: true, present: false, violations: [] }
  }
  const violations = checkMiseConfigText(readTextCached(rootDir, '.mise.toml'))
  return {
    ok: violations.length === 0,
    present: true,
    violations,
  }
}

export function runCheckMiseConfigCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkMiseConfig(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      summary.present
        ? '.mise.toml check passed.'
        : '.mise.toml check passed (no .mise.toml present).',
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] .mise.toml:${v.line}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Validate .mise.toml pins tool versions (no latest), uses HTTPS URLs, and avoids curl|sh',
  help: 'Usage: node check-mise-config.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckMiseConfigCli, meta)
}
