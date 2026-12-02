#!/usr/bin/env node
/**
 * @file Enforce OpenAPI / Swagger specification security when `openapi.*` or
 *   `swagger.*` exist: block plaintext `http://` remote server URLs (excluding
 *   localhost/127.0.0.1) and hardcoded API keys/tokens.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface ApiSpecViolation {
  file: string
  line: number
  rule: 'api-spec-plaintext-server' | 'api-spec-hardcoded-secret'
  message: string
}

export interface ApiSpecsSummary {
  ok: boolean
  checkedFiles: number
  violations: ApiSpecViolation[]
}

const PLAINTEXT_SERVER_RE =
  /(?:^|["'\s])url['"]?\s*:\s*['"]?http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]|example\.(?:com|org)))/iu
const HARDCODED_API_SECRET_RE =
  /(?:\bghp_[A-Za-z0-9]{36}\b|\bAKIA[0-9A-Z]{16}\b|\bsk_live_[A-Za-z0-9]{20,}\b|\bBearer\s+[A-Za-z0-9._-]{24,}\b)/u

export function checkApiSpecText(
  relPath: string,
  text: string,
): ApiSpecViolation[] {
  const violations: ApiSpecViolation[] = []
  const lines = text.split('\n')
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    if (PLAINTEXT_SERVER_RE.test(trimmed)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'api-spec-plaintext-server',
        message:
          'OpenAPI/Swagger server URL uses plaintext http://; use https://.',
      })
    }
    if (HARDCODED_API_SECRET_RE.test(trimmed)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'api-spec-hardcoded-secret',
        message:
          'Hardcoded credential or bearer token in OpenAPI/Swagger spec is forbidden.',
      })
    }
  }
  return violations
}

export function checkApiSpecs(
  rootDir = REPO_ROOT,
  candidates: readonly string[] = [
    'openapi.yaml',
    'openapi.yml',
    'openapi.json',
    'swagger.yaml',
    'swagger.yml',
    'swagger.json',
  ],
): ApiSpecsSummary {
  const violations: ApiSpecViolation[] = []
  let checkedFiles = 0
  for (const relPath of candidates) {
    if (!hasRepoFile(rootDir, relPath)) {
      continue
    }
    checkedFiles += 1
    violations.push(
      ...checkApiSpecText(relPath, readTextCached(rootDir, relPath)),
    )
  }
  return {
    ok: violations.length === 0,
    checkedFiles,
    violations,
  }
}

export function runCheckApiSpecsCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkApiSpecs(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `API specs check passed (${summary.checkedFiles} spec(s) verified).`,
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
    'Validate OpenAPI/Swagger specs use HTTPS server URLs and contain no hardcoded credentials',
  help: 'Usage: node check-api-specs.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckApiSpecsCli, meta)
}
