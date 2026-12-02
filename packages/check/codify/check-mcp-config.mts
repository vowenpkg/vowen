#!/usr/bin/env node
/**
 * @file Enforce MCP client configuration security across `.mcp.json` and
 *   `.cursor/mcp.json`: valid JSON, no hardcoded secret tokens in `env` maps,
 *   and no plaintext `http://` remote MCP server URLs.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface McpConfigViolation {
  file: string
  rule:
    | 'mcp-invalid-json'
    | 'mcp-hardcoded-env-secret'
    | 'mcp-plaintext-remote-url'
  target: string
  message: string
}

export interface McpConfigSummary {
  ok: boolean
  checkedFiles: number
  violations: McpConfigViolation[]
}

const SECRET_ENV_KEY_RE = /(?:TOKEN|SECRET|API_KEY|PASSWORD|AUTH)/iu
const ENV_REF_RE = /^\$\{[A-Za-z0-9_:-]+\}$|^\$[A-Za-z0-9_]+$/u
const PLAINTEXT_REMOTE_URL_RE =
  /^http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function checkMcpConfigText(
  relPath: string,
  rawText: string,
): McpConfigViolation[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (error) {
    return [
      {
        file: relPath,
        rule: 'mcp-invalid-json',
        target: relPath,
        message: `Invalid JSON in "${relPath}": ${String(error)}`,
      },
    ]
  }
  if (!isRecord(parsed)) {
    return [
      {
        file: relPath,
        rule: 'mcp-invalid-json',
        target: relPath,
        message: `MCP config "${relPath}" root must be a JSON object.`,
      },
    ]
  }

  const servers = isRecord(parsed['mcpServers']) ? parsed['mcpServers'] : {}
  const violations: McpConfigViolation[] = []
  for (const [serverName, cfg] of Object.entries(servers)) {
    if (!isRecord(cfg)) {
      continue
    }
    const url = typeof cfg['url'] === 'string' ? cfg['url'].trim() : ''
    if (url && PLAINTEXT_REMOTE_URL_RE.test(url)) {
      violations.push({
        file: relPath,
        rule: 'mcp-plaintext-remote-url',
        target: serverName,
        message: `MCP server "${serverName}" uses plaintext http:// URL "${url}"; use https://.`,
      })
    }
    if (isRecord(cfg['env'])) {
      for (const [envKey, rawVal] of Object.entries(cfg['env'])) {
        const val = typeof rawVal === 'string' ? rawVal.trim() : ''
        if (
          SECRET_ENV_KEY_RE.test(envKey) &&
          val.length > 0 &&
          !ENV_REF_RE.test(val)
        ) {
          violations.push({
            file: relPath,
            rule: 'mcp-hardcoded-env-secret',
            target: `${serverName}.env.${envKey}`,
            message: `MCP server "${serverName}" hardcodes secret env "${envKey}"; reference \`\${${envKey}}\` instead.`,
          })
        }
      }
    }
  }
  return violations
}

export function checkMcpConfig(
  rootDir = REPO_ROOT,
  relFiles: readonly string[] = ['.mcp.json', '.cursor/mcp.json'],
): McpConfigSummary {
  const violations: McpConfigViolation[] = []
  let checkedFiles = 0
  for (const relPath of relFiles) {
    if (!hasRepoFile(rootDir, relPath)) {
      continue
    }
    checkedFiles += 1
    violations.push(
      ...checkMcpConfigText(relPath, readTextCached(rootDir, relPath)),
    )
  }
  return {
    ok: violations.length === 0,
    checkedFiles,
    violations,
  }
}

export function runCheckMcpConfigCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkMcpConfig(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `MCP config check passed (${summary.checkedFiles} file(s) verified).`,
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] ${v.file} (${v.target}): ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Validate .mcp.json and .cursor/mcp.json have valid JSON, HTTPS remote URLs, and no hardcoded secret env vars',
  help: 'Usage: node check-mcp-config.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckMcpConfigCli, meta)
}
