#!/usr/bin/env node
/**
 * @file Enforce `opencode.json` security when present: valid JSON object,
 *   no plaintext `http://` remote endpoints, and no hardcoded API keys,
 *   secrets, or tokens (use `{env:VAR}` or `${VAR}`).
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface OpencodeConfigViolation {
  path: string
  rule:
    | 'opencode-invalid-json'
    | 'opencode-plaintext-url'
    | 'opencode-hardcoded-secret'
  message: string
}

export interface OpencodeConfigSummary {
  ok: boolean
  present: boolean
  violations: OpencodeConfigViolation[]
}

const PLAINTEXT_REMOTE_URL_RE =
  /^http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu
const SECRET_KEY_RE =
  /(?:api[_-]?key|client[_-]?secret|access[_-]?token|auth[_-]?token|password|secret)$/iu
const ENV_REF_RE =
  /^(?:\{env:[A-Za-z0-9_]+\}|\$\{[A-Za-z0-9_:-]+\}|\$[A-Za-z0-9_]+)$/u

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function scanNode(
  node: unknown,
  keyPath: string,
  violations: OpencodeConfigViolation[],
): void {
  if (Array.isArray(node)) {
    for (let i = 0, { length } = node; i < length; i += 1) {
      scanNode(node[i], `${keyPath}[${i}]`, violations)
    }
    return
  }
  if (!isRecord(node)) {
    return
  }
  for (const [key, val] of Object.entries(node)) {
    const childPath = keyPath ? `${keyPath}.${key}` : key
    if (typeof val === 'string') {
      const trimmed = val.trim()
      if (PLAINTEXT_REMOTE_URL_RE.test(trimmed)) {
        violations.push({
          path: childPath,
          rule: 'opencode-plaintext-url',
          message: `Plaintext http:// URL at "${childPath}"; use https://.`,
        })
      }
      if (
        SECRET_KEY_RE.test(key) &&
        trimmed.length > 0 &&
        !ENV_REF_RE.test(trimmed)
      ) {
        violations.push({
          path: childPath,
          rule: 'opencode-hardcoded-secret',
          message: `Hardcoded secret at "${childPath}"; reference \`{env:...}\` instead.`,
        })
      }
    } else {
      scanNode(val, childPath, violations)
    }
  }
}

export function checkOpencodeConfigText(
  rawText: string,
): OpencodeConfigViolation[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (error) {
    return [
      {
        path: 'opencode.json',
        rule: 'opencode-invalid-json',
        message: `Invalid JSON in opencode.json: ${String(error)}`,
      },
    ]
  }
  if (!isRecord(parsed)) {
    return [
      {
        path: 'opencode.json',
        rule: 'opencode-invalid-json',
        message: 'opencode.json root must be a JSON object.',
      },
    ]
  }
  const violations: OpencodeConfigViolation[] = []
  scanNode(parsed, '', violations)
  return violations
}

export function checkOpencodeConfig(
  rootDir = REPO_ROOT,
): OpencodeConfigSummary {
  if (!hasRepoFile(rootDir, 'opencode.json')) {
    return { ok: true, present: false, violations: [] }
  }
  const violations = checkOpencodeConfigText(
    readTextCached(rootDir, 'opencode.json'),
  )
  return {
    ok: violations.length === 0,
    present: true,
    violations,
  }
}

export function runCheckOpencodeConfigCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkOpencodeConfig(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      summary.present
        ? 'opencode.json check passed.'
        : 'opencode.json check passed (no opencode.json present).',
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] ${v.path}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Validate opencode.json is valid JSON with HTTPS remote URLs and no hardcoded secrets',
  help: 'Usage: node check-opencode-config.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckOpencodeConfigCli, meta)
}
