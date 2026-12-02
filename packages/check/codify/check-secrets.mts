#!/usr/bin/env node
/**
 * @file Scan committed source, docs, and workflows for high-confidence leaked
 *   credentials (GitHub PATs, npm tokens, AWS access keys, Stripe live keys,
 *   Anthropic keys, Slack tokens, and PEM private keys).
 */

import { existsSync, statSync } from 'node:fs'
import path from 'node:path'

import { openCleanBlobScope } from './blob-cache.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import {
  collectFiles,
  getActiveRepoFileIndex,
  readTextCached,
  toPosix,
} from './shared.mts'

export interface SecretScanViolation {
  file: string
  line: number
  rule:
    | 'secret-github-token'
    | 'secret-npm-token'
    | 'secret-aws-key'
    | 'secret-stripe-key'
    | 'secret-anthropic-key'
    | 'secret-slack-token'
    | 'secret-slack-webhook'
    | 'secret-discord-webhook'
    | 'secret-google-api-key'
    | 'secret-huggingface-token'
    | 'secret-digitalocean-token'
    | 'secret-gitlab-token'
    | 'secret-pem-private-key'
  message: string
}

export interface SecretScanSummary {
  ok: boolean
  scannedFiles: number
  violations: SecretScanViolation[]
}

const PLACEHOLDER_HINT_RE =
  /(?:example|placeholder|dummy|fake|sample|test[_-]?token|abcdefghijklmnopqrstuvwxyz|0{8,}|x{8,})/iu

const SECRET_PATTERNS: ReadonlyArray<{
  rule: SecretScanViolation['rule']
  pattern: RegExp
  label: string
}> = [
  {
    rule: 'secret-github-token',
    pattern:
      /\b(?:(?:ghp|gho|ghr)_[A-Za-z0-9]{36}|(?:ghs|ghu)_[A-Za-z0-9._]{36,}|github_pat_[A-Za-z0-9_]{22,})\b/u,
    label: 'GitHub personal access token',
  },
  {
    rule: 'secret-npm-token',
    pattern: /\bnpm_[A-Za-z0-9]{36}\b/u,
    label: 'npm access token',
  },
  {
    rule: 'secret-aws-key',
    pattern: /\bAKIA[0-9A-Z]{16}\b/u,
    label: 'AWS access key ID',
  },
  {
    rule: 'secret-stripe-key',
    pattern: /\bsk_live_[A-Za-z0-9]{20,}\b/u,
    label: 'Stripe live secret key',
  },
  {
    rule: 'secret-anthropic-key',
    pattern: /\bsk-ant-api03-[A-Za-z0-9_-]{20,}\b/u,
    label: 'Anthropic API key',
  },
  {
    rule: 'secret-slack-token',
    pattern: /\bxox[baprs]-[0-9]{8,}-[0-9A-Za-z-]{10,}\b/u,
    label: 'Slack API token',
  },
  {
    rule: 'secret-slack-webhook',
    pattern:
      /https:\/\/hooks\.slack\.com\/services\/T[A-Z0-9]{8,}\/B[A-Z0-9]{8,}\/[A-Za-z0-9]{16,}/u,
    label: 'Slack incoming webhook URL',
  },
  {
    rule: 'secret-discord-webhook',
    pattern:
      /https:\/\/discord(?:app)?\.com\/api\/webhooks\/\d{16,}\/[A-Za-z0-9_-]{30,}/u,
    label: 'Discord webhook URL',
  },
  {
    rule: 'secret-google-api-key',
    pattern: /\bAIza[0-9A-Za-z_-]{35}\b/u,
    label: 'Google API key',
  },
  {
    rule: 'secret-huggingface-token',
    pattern: /\bhf_[A-Za-z0-9]{30,}\b/u,
    label: 'HuggingFace access token',
  },
  {
    rule: 'secret-digitalocean-token',
    pattern: /\bdop_v1_[a-f0-9]{64}\b/u,
    label: 'DigitalOcean personal access token',
  },
  {
    rule: 'secret-gitlab-token',
    pattern: /\bglpat-[A-Za-z0-9_-]{20,}\b/u,
    label: 'GitLab personal access token',
  },
  {
    rule: 'secret-pem-private-key',
    pattern: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/u,
    label: 'PEM private key header',
  },
]

const SECRET_PREFILTER_RE =
  /(?:ghp|gho|ghs|ghu|ghr)_|github_pat_|npm_|AKIA|sk_live_|sk-ant-api03-|xox[baprs]-|hooks\.slack\.com\/services\/|discord(?:app)?\.com\/api\/webhooks\/|AIza|hf_|dop_v1_|glpat-|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/u

export function scanSecretsText(
  relPath: string,
  text: string,
): SecretScanViolation[] {
  if (!SECRET_PREFILTER_RE.test(text)) {
    return []
  }
  const violations: SecretScanViolation[] = []
  const lines = text.split('\n')
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const line = lines[index]!
    if (PLACEHOLDER_HINT_RE.test(line)) {
      continue
    }
    for (const { rule, pattern, label } of SECRET_PATTERNS) {
      if (pattern.test(line)) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule,
          message: `Potential ${label} leaked in "${relPath}"; store secrets in env vars or OS keychain.`,
        })
      }
    }
  }
  return violations
}

const MAX_SECRET_SCAN_BYTES = 2 * 1024 * 1024

export function checkSecrets(
  rootDir = REPO_ROOT,
  relRoots: readonly string[] = [
    'src',
    'scripts',
    'docs',
    'agents',
    '.github/workflows',
  ],
): SecretScanSummary {
  const index = getActiveRepoFileIndex(rootDir)
  const files: string[] = []
  for (const relRoot of relRoots) {
    const absRoot = path.resolve(rootDir, relRoot)
    if (!index && !existsSync(absRoot)) {
      continue
    }
    collectFiles(
      rootDir,
      absRoot,
      rel =>
        /\.(?:mts|mjs|ts|js|md|yml|yaml|json)$/u.test(rel) &&
        !rel.endsWith('.test.mts'),
      files,
      true,
    )
  }
  const unique = [...new Set(index ? files : files.map(toPosix))].toSorted()
  const cleanScope = openCleanBlobScope(rootDir, index, 'secrets')
  const violations: SecretScanViolation[] = []
  let scannedFiles = 0
  for (const relFile of unique) {
    if (cleanScope?.isClean(relFile)) {
      scannedFiles += 1
      continue
    }
    const cached = index?.textCache.get(relFile)
    if (
      cached === undefined &&
      statSync(path.resolve(rootDir, relFile)).size > MAX_SECRET_SCAN_BYTES
    ) {
      continue
    }
    scannedFiles += 1
    const hits = scanSecretsText(
      relFile,
      cached ?? readTextCached(rootDir, relFile),
    )
    if (hits.length === 0) {
      cleanScope?.markClean(relFile)
    } else {
      violations.push(...hits)
    }
  }
  cleanScope?.flush()
  return {
    ok: violations.length === 0,
    scannedFiles,
    violations,
  }
}

export function runCheckSecretsCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkSecrets(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Secrets check passed (${summary.scannedFiles} file(s) scanned).`,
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
    'Scan committed source, docs, and workflows for high-confidence leaked credentials and private keys',
  help: 'Usage: node check-secrets.mts [--json]',
  json: 'native',
  intents: [
    'check secrets in repo',
    'scan repo for leaked secrets',
    'check secrets',
  ],
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckSecretsCli, meta)
}
