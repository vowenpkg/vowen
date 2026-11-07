#!/usr/bin/env node
// Claude Code PreToolUse hook — npmrc-trust-optout-guard.
//
// Blocks the supply-chain escape hatch that pnpm 10.34.2 / 11.5.3 left when it
// made `${ENV_VAR}` expansion in repo-controlled credential settings
// trust-aware (refuse-by-default). Two env vars DISABLE that protection for a
// checkout and re-open token exfiltration via a malicious repo `.npmrc`:
//
//   - PNPM_CONFIG_NPMRC_AUTH_FILE   (pnpm v11)
//   - NPM_CONFIG_USERCONFIG=.npmrc  (v10 fallback, repo-local path)
//
// Two trigger surfaces:
//
//   1. Bash — a command that sets/exports either var (`FOO=… cmd`,
//      `export FOO=…`, bare `FOO=…`). AST-parsed via _shared/shell-command.mts
//      per the no-command-regex-in-hooks rule, so the assignment is read off
//      parsed command segments, not a raw-string regex.
//   2. Edit/Write — landing either var into a committed config / script /
//      workflow file (`.npmrc`, `*.sh`, `*.mts`/`*.ts`, `.github/**`,
//      `Dockerfile`, `*.yml`/`*.yaml`, dotenv), OR introducing a `${ENV}`
//      placeholder beside `_authToken=` / `registry=` / `:registry=` in a
//      committed `.npmrc` (the exfiltration shape the pnpm change refuses to
//      expand — committing it is the credential-theft setup).
//
// All detection lives in _shared/npmrc-trust.mts — the SAME module the
// commit-time trust-gates-are-not-weakened.mts check consumes, so the edit-time
// and commit-time surfaces never drift (code is law, DRY).
//
// Bypass: `Allow npmrc-trust-optout bypass` typed verbatim in a recent user
// turn. The only legitimate case is a CI image that builds exclusively trusted
// first-party repos — rare; the protection should stay on everywhere else.
//
// Exit codes: 0 — pass (or unconsumed bypass, or any hook error → fail-open);
// 2 — block.

import path from 'node:path'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import {
  detectAuthEnvPlaceholderInNpmrc,
  detectOptoutInCommands,
  detectOptoutInFileText,
} from '../_shared/npmrc-trust.mts'
import {
  readCommand,
  readFilePath,
  readWriteContent,
} from '../_shared/payload.mts'
import { block, defineHook, runHook } from '../_shared/guard.mts'
import { parseCommands } from '../_shared/shell-command.mts'
import { sortedStrings } from '../_shared/sorted-by.mts'
import { bypassPhrasePresent } from '../_shared/transcript.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'
import type { GuardResult } from '../_shared/guard.mts'

const BYPASS_PHRASES = ['Allow npmrc-trust-optout bypass']

// Committed file shapes where landing the opt-out env var is a persisted
// disabling of the protection. A scratch `.env` outside source control is not
// our concern; these are the tracked surfaces that ship the hole to others.
const COMMITTED_FILE_RE =
  /(?:^|\/)(?:\.npmrc|Dockerfile|[^/]+\.(?:bash|cjs|cts|env|js|mjs|mts|sh|ts|ya?ml|zsh))$/
const WORKFLOW_DIR_RE = /\.github\//

function isCommittedConfigFile(filePath: string): boolean {
  const normalized = normalizePath(filePath)
  return COMMITTED_FILE_RE.test(normalized) || WORKFLOW_DIR_RE.test(normalized)
}

function hasBypass(transcriptPath: string | undefined): boolean {
  return !!transcriptPath && bypassPhrasePresent(transcriptPath, BYPASS_PHRASES)
}

function checkBash(
  command: string,
  transcriptPath: string | undefined,
): GuardResult {
  const found = detectOptoutInCommands(parseCommands(command))
  if (found.size === 0) {
    return undefined
  }
  if (hasBypass(transcriptPath)) {
    return undefined
  }
  const vars = sortedStrings([...found])
  return block(
    [
      `npmrc-trust-optout-guard: command sets ${vars.join(', ')} - it disables pnpm's trust-aware \${ENV} expansion guard for .npmrc credentials.`,
      'fix: keep auth in a HOME-level ~/.npmrc via OS keychain or CI secrets, not a repo-local .npmrc path.',
      `Bypass (the user must type verbatim in a recent turn): \`${BYPASS_PHRASES[0]}\``,
    ].join('\n'),
  )
}

function checkEdit(
  filePath: string,
  afterText: string,
  transcriptPath: string | undefined,
): GuardResult {
  if (!afterText) {
    return undefined
  }
  const reasons: string[] = []
  if (isCommittedConfigFile(filePath)) {
    for (const { line, name } of detectOptoutInFileText(afterText)) {
      reasons.push(`${name} set at line ${line}`)
    }
  }
  if (path.basename(filePath) === '.npmrc') {
    for (const line of detectAuthEnvPlaceholderInNpmrc(afterText)) {
      reasons.push(
        `\`\${ENV}\` placeholder beside an auth/registry key at line ${line}`,
      )
    }
  }
  if (reasons.length === 0 || hasBypass(transcriptPath)) {
    return undefined
  }
  return block(
    [
      `npmrc-trust-optout-guard: committed file re-enables pnpm's \${ENV} trust-expansion opt-out - the credential-exfiltration shape pnpm 10.34.2/11.5.3 refuses to expand.`,
      `where: ${filePath} - ${reasons.join('; ')}`,
      'fix: drop the opt-out env var; keep auth in the OS keychain or CI secrets via a HOME-level ~/.npmrc.',
      `Bypass (the user must type verbatim in a recent turn): \`${BYPASS_PHRASES[0]}\``,
    ].join('\n'),
  )
}

export async function check(payload: ToolCallPayload): Promise<GuardResult> {
  const tool = payload.tool_name
  const transcriptPath = payload.transcript_path
  if (tool === 'Bash') {
    const command = readCommand(payload)
    if (command?.trim()) {
      return checkBash(command, transcriptPath)
    }
    return undefined
  }
  if (tool === 'Edit' || tool === 'MultiEdit' || tool === 'Write') {
    const filePath = readFilePath(payload)
    const afterText = readWriteContent(payload)
    if (filePath && afterText !== undefined) {
      return checkEdit(filePath, afterText, transcriptPath)
    }
  }
  return undefined
}

export const hook = defineHook({
  bypass: ['npmrc-trust-optout'],
  bypassMode: 'manual',
  check,
  event: 'PreToolUse',
  matcher: ['Bash', 'Edit', 'Write', 'MultiEdit'],
  type: 'guard',
})

void runHook(hook, import.meta.url)
