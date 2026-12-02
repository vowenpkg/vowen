#!/usr/bin/env node
/**
 * @file Enforce `.config/agent-browser/` security policies when present:
 *
 *   - `read-only-policy.json`: `default` must be `"deny"` and `allow` must not
 *     permit mutating/arbitrary actions (`click`, `type`, `fill`, `eval`,
 *     `*`).
 *   - `chrome-launch.json`: `args` must not include `--no-sandbox`,
 *     `--disable-web-security`, or `--ignore-certificate-errors`.
 *   - `mcp-config.json`: `contentBoundaries` must not be `false`, and referenced
 *     `actionPolicy` / `initScripts` paths must exist.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

export interface AgentBrowserViolation {
  file: string
  rule:
    | 'browser-invalid-json'
    | 'browser-policy-not-deny-default'
    | 'browser-policy-unsafe-action'
    | 'browser-unsafe-chrome-flag'
    | 'browser-boundaries-disabled'
    | 'browser-missing-referenced-file'
  message: string
}

export interface AgentBrowserSummary {
  ok: boolean
  checkedFiles: number
  violations: AgentBrowserViolation[]
}

const FORBIDDEN_READONLY_ACTIONS = new Set([
  '*',
  'click',
  'type',
  'fill',
  'eval',
  'evaluate',
  'exec',
  'submit',
])
const UNSAFE_CHROME_FLAG_RE =
  /^--(?:no-sandbox|disable-web-security|ignore-certificate-errors)(?:=|$)/iu

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseJsonObject(
  relPath: string,
  rawText: string,
):
  | { ok: true; obj: Record<string, unknown> }
  | { ok: false; error: AgentBrowserViolation } {
  try {
    const parsed: unknown = JSON.parse(rawText)
    if (!isRecord(parsed)) {
      return {
        ok: false,
        error: {
          file: relPath,
          rule: 'browser-invalid-json',
          message: `"${relPath}" root must be a JSON object.`,
        },
      }
    }
    return { ok: true, obj: parsed }
  } catch (error) {
    return {
      ok: false,
      error: {
        file: relPath,
        rule: 'browser-invalid-json',
        message: `Invalid JSON in "${relPath}": ${String(error)}`,
      },
    }
  }
}

export function checkReadOnlyPolicyText(
  rawText: string,
  relPath = '.config/agent-browser/read-only-policy.json',
): AgentBrowserViolation[] {
  const res = parseJsonObject(relPath, rawText)
  if (!res.ok) {
    return [res.error]
  }
  const { obj } = res
  const violations: AgentBrowserViolation[] = []
  if (obj['default'] !== 'deny') {
    violations.push({
      file: relPath,
      rule: 'browser-policy-not-deny-default',
      message: `"${relPath}" must set \`"default": "deny"\` (fail-closed).`,
    })
  }
  const allow = Array.isArray(obj['allow']) ? obj['allow'] : []
  for (const action of allow) {
    if (
      typeof action === 'string' &&
      FORBIDDEN_READONLY_ACTIONS.has(action.trim().toLowerCase())
    ) {
      violations.push({
        file: relPath,
        rule: 'browser-policy-unsafe-action',
        message: `Read-only browser policy must not allow mutating/wildcard action "${action}".`,
      })
    }
  }
  return violations
}

export function checkChromeLaunchText(
  rawText: string,
  relPath = '.config/agent-browser/chrome-launch.json',
): AgentBrowserViolation[] {
  const res = parseJsonObject(relPath, rawText)
  if (!res.ok) {
    return [res.error]
  }
  const { obj } = res
  const browser = isRecord(obj['browser']) ? obj['browser'] : {}
  const launch = isRecord(browser['launchOptions'])
    ? browser['launchOptions']
    : {}
  const args = Array.isArray(launch['args']) ? launch['args'] : []
  const violations: AgentBrowserViolation[] = []
  for (const flag of args) {
    if (typeof flag === 'string' && UNSAFE_CHROME_FLAG_RE.test(flag.trim())) {
      violations.push({
        file: relPath,
        rule: 'browser-unsafe-chrome-flag',
        message: `Unsafe Chrome launch flag "${flag}" is forbidden in ${relPath}.`,
      })
    }
  }
  return violations
}

export function checkAgentBrowserMcpText(
  rawText: string,
  rootDir: string,
  relPath = '.config/agent-browser/mcp-config.json',
): AgentBrowserViolation[] {
  const res = parseJsonObject(relPath, rawText)
  if (!res.ok) {
    return [res.error]
  }
  const { obj } = res
  const violations: AgentBrowserViolation[] = []
  if (obj['contentBoundaries'] === false) {
    violations.push({
      file: relPath,
      rule: 'browser-boundaries-disabled',
      message: `"contentBoundaries" must stay enabled in ${relPath}.`,
    })
  }
  const policyPath = obj['actionPolicy']
  if (
    typeof policyPath === 'string' &&
    policyPath.trim() &&
    !existsSync(path.resolve(rootDir, policyPath))
  ) {
    violations.push({
      file: relPath,
      rule: 'browser-missing-referenced-file',
      message: `Referenced actionPolicy "${policyPath}" does not exist.`,
    })
  }
  const scripts = Array.isArray(obj['initScripts']) ? obj['initScripts'] : []
  for (const scriptPath of scripts) {
    if (
      typeof scriptPath === 'string' &&
      scriptPath.trim() &&
      !existsSync(path.resolve(rootDir, scriptPath))
    ) {
      violations.push({
        file: relPath,
        rule: 'browser-missing-referenced-file',
        message: `Referenced initScript "${scriptPath}" does not exist.`,
      })
    }
  }
  return violations
}

export function checkAgentBrowser(rootDir = REPO_ROOT): AgentBrowserSummary {
  const violations: AgentBrowserViolation[] = []
  let checkedFiles = 0

  const roPath = path.resolve(
    rootDir,
    '.config/agent-browser/read-only-policy.json',
  )
  if (existsSync(roPath)) {
    checkedFiles += 1
    violations.push(...checkReadOnlyPolicyText(readFileSync(roPath, 'utf8')))
  }
  const chromePath = path.resolve(
    rootDir,
    '.config/agent-browser/chrome-launch.json',
  )
  if (existsSync(chromePath)) {
    checkedFiles += 1
    violations.push(...checkChromeLaunchText(readFileSync(chromePath, 'utf8')))
  }
  const mcpPath = path.resolve(rootDir, '.config/agent-browser/mcp-config.json')
  if (existsSync(mcpPath)) {
    checkedFiles += 1
    violations.push(
      ...checkAgentBrowserMcpText(readFileSync(mcpPath, 'utf8'), rootDir),
    )
  }

  return {
    ok: violations.length === 0,
    checkedFiles,
    violations,
  }
}

export function runCheckAgentBrowserCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkAgentBrowser(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Agent-browser config check passed (${summary.checkedFiles} file(s) verified).`,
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
    'Validate .config/agent-browser/ read-only policy, Chrome launch flags, and MCP content boundaries',
  help: 'Usage: node check-agent-browser.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckAgentBrowserCli, meta)
}
