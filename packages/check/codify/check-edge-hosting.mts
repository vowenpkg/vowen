#!/usr/bin/env node
/**
 * @file Enforce edge-hosting config security across `vercel.json` and
 *   `netlify.toml` when present:
 *
 *   - Block plaintext `http://` proxy/rewrite/redirect destinations.
 *   - Block wildcard `Access-Control-Allow-Origin: *` paired with
 *     `Access-Control-Allow-Credentials: true`.
 *   - Block hardcoded secret env values.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface EdgeHostingViolation {
  file: string
  rule:
    | 'edge-invalid-json'
    | 'edge-plaintext-proxy-target'
    | 'edge-wildcard-cors-with-creds'
    | 'edge-hardcoded-secret'
  message: string
}

export interface EdgeHostingSummary {
  ok: boolean
  checkedFiles: number
  violations: EdgeHostingViolation[]
}

const PLAINTEXT_PROXY_RE =
  /(?:destination|to)['"]?\s*[:=]\s*['"]http:\/\/(?!(?:localhost|127\.0\.0\.1))/iu
const WILDCARD_CORS_RE =
  /Access-Control-Allow-Origin['"]?\s*(?::|=|,\s*"value"\s*:)\s*['"]\*['"]/iu
const ALLOW_CREDS_RE =
  /Access-Control-Allow-Credentials['"]?\s*(?::|=|,\s*"value"\s*:)\s*['"]true['"]/iu
const HARDCODED_SECRET_RE =
  /['"]?[A-Z0-9_]*(?:TOKEN|SECRET|API_KEY|PASSWORD)[A-Z0-9_]*['"]?\s*[:=]\s*['"](?!@|\$\{)[^'"]{6,}['"]/u

export function checkEdgeHostingText(
  relPath: string,
  rawText: string,
): EdgeHostingViolation[] {
  const violations: EdgeHostingViolation[] = []
  if (relPath.endsWith('.json')) {
    try {
      const parsed: unknown = JSON.parse(rawText)
      if (
        typeof parsed !== 'object' ||
        parsed === null ||
        Array.isArray(parsed)
      ) {
        return [
          {
            file: relPath,
            rule: 'edge-invalid-json',
            message: `"${relPath}" root must be a JSON object.`,
          },
        ]
      }
    } catch (error) {
      return [
        {
          file: relPath,
          rule: 'edge-invalid-json',
          message: `Invalid JSON in "${relPath}": ${String(error)}`,
        },
      ]
    }
  }
  if (PLAINTEXT_PROXY_RE.test(rawText)) {
    violations.push({
      file: relPath,
      rule: 'edge-plaintext-proxy-target',
      message: `"${relPath}" proxies/redirects to a plaintext http:// target; use https://.`,
    })
  }
  if (WILDCARD_CORS_RE.test(rawText) && ALLOW_CREDS_RE.test(rawText)) {
    violations.push({
      file: relPath,
      rule: 'edge-wildcard-cors-with-creds',
      message: `"${relPath}" combines wildcard Access-Control-Allow-Origin: * with Access-Control-Allow-Credentials: true.`,
    })
  }
  if (HARDCODED_SECRET_RE.test(rawText)) {
    violations.push({
      file: relPath,
      rule: 'edge-hardcoded-secret',
      message: `"${relPath}" hardcodes a secret value; reference managed environment secrets instead.`,
    })
  }
  return violations
}

export function checkEdgeHosting(
  rootDir = REPO_ROOT,
  candidates: readonly string[] = ['vercel.json', 'netlify.toml'],
): EdgeHostingSummary {
  const violations: EdgeHostingViolation[] = []
  let checkedFiles = 0
  for (const relPath of candidates) {
    if (!hasRepoFile(rootDir, relPath)) {
      continue
    }
    checkedFiles += 1
    violations.push(
      ...checkEdgeHostingText(relPath, readTextCached(rootDir, relPath)),
    )
  }
  return {
    ok: violations.length === 0,
    checkedFiles,
    violations,
  }
}

export function runCheckEdgeHostingCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkEdgeHosting(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Edge hosting check passed (${summary.checkedFiles} config(s) verified).`,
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
    'Validate vercel.json and netlify.toml disallow plaintext proxy targets, unsafe wildcard CORS+creds, and hardcoded secrets',
  help: 'Usage: node check-edge-hosting.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckEdgeHostingCli, meta)
}
