#!/usr/bin/env node
/**
 * @file Enforce Claude Code plugin manifest hygiene across
 *   `.claude-plugin/plugin.json` packages: valid JSON, required `name`, semver
 *   `version`, and `description`, referenced `hooks`/`mcpServers` files exist,
 *   and hook commands contain no `curl|wget` shell pipes or TLS bypasses.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import {
  collectFiles,
  getActiveRepoFileIndex,
  readTextCached,
} from './shared.mts'

export interface ClaudePluginViolation {
  file: string
  rule:
    | 'invalid-claude-plugin-json'
    | 'claude-plugin-missing-field'
    | 'claude-plugin-invalid-version'
    | 'claude-plugin-missing-ref'
    | 'claude-plugin-unsafe-hook-command'
  message: string
}

export interface ClaudePluginSummary {
  ok: boolean
  checkedPlugins: number
  violations: ClaudePluginViolation[]
}

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u
const UNSAFE_CMD_RE =
  /(?:\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh)\b|\bNODE_TLS_REJECT_UNAUTHORIZED\s*=\s*0\b)/u

function scanHookCommands(
  relFile: string,
  node: unknown,
  out: ClaudePluginViolation[],
): void {
  if (Array.isArray(node)) {
    for (const item of node) {
      scanHookCommands(relFile, item, out)
    }
    return
  }
  if (!node || typeof node !== 'object') {
    return
  }
  const rec = node as Record<string, unknown>
  if (
    typeof rec['command'] === 'string' &&
    UNSAFE_CMD_RE.test(rec['command'])
  ) {
    out.push({
      file: relFile,
      rule: 'claude-plugin-unsafe-hook-command',
      message: `Unsafe hook command in ${relFile}: avoid curl|sh or NODE_TLS_REJECT_UNAUTHORIZED=0.`,
    })
  }
  for (const value of Object.values(rec)) {
    scanHookCommands(relFile, value, out)
  }
}

export function checkClaudePluginText(
  relFile: string,
  rawText: string,
  rootDir?: string,
): ClaudePluginViolation[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (error) {
    return [
      {
        file: relFile,
        rule: 'invalid-claude-plugin-json',
        message: `Invalid JSON in ${relFile}: ${String(error)}`,
      },
    ]
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return [
      {
        file: relFile,
        rule: 'invalid-claude-plugin-json',
        message: `${relFile} must be a JSON object.`,
      },
    ]
  }
  const doc = parsed as Record<string, unknown>
  const violations: ClaudePluginViolation[] = []

  for (const field of ['name', 'version', 'description']) {
    if (typeof doc[field] !== 'string' || !(doc[field] as string).trim()) {
      violations.push({
        file: relFile,
        rule: 'claude-plugin-missing-field',
        message: `${relFile} is missing required non-empty "${field}" field.`,
      })
    }
  }
  if (typeof doc['version'] === 'string' && !SEMVER_RE.test(doc['version'])) {
    violations.push({
      file: relFile,
      rule: 'claude-plugin-invalid-version',
      message: `${relFile} version "${doc['version']}" must be valid semver.`,
    })
  }

  if (rootDir) {
    const pluginRoot = path.dirname(
      path.dirname(path.resolve(rootDir, relFile)),
    )
    for (const refKey of ['hooks', 'mcpServers']) {
      const refVal = doc[refKey]
      if (typeof refVal !== 'string' || !refVal.startsWith('.')) {
        continue
      }
      const targetPath = path.resolve(pluginRoot, refVal)
      if (!existsSync(targetPath)) {
        violations.push({
          file: relFile,
          rule: 'claude-plugin-missing-ref',
          message: `${relFile} references missing ${refKey} file "${refVal}".`,
        })
        continue
      }
      if (refKey === 'hooks') {
        try {
          const hooksDoc = JSON.parse(readFileSync(targetPath, 'utf8'))
          scanHookCommands(relFile, hooksDoc, violations)
        } catch (error) {
          violations.push({
            file: relFile,
            rule: 'invalid-claude-plugin-json',
            message: `Invalid JSON in referenced hooks file "${refVal}": ${String(error)}`,
          })
        }
      }
    }
  }
  return violations
}

export function checkClaudePlugin(rootDir = REPO_ROOT): ClaudePluginSummary {
  const index = getActiveRepoFileIndex(rootDir)
  let files: readonly string[]
  if (index) {
    files = index.byBase.get('plugin.json') ?? []
  } else {
    const collected: string[] = []
    collectFiles(rootDir, rootDir, name => name === 'plugin.json', collected)
    files = collected
  }
  const manifests = files
    .filter(rel => rel.endsWith('.claude-plugin/plugin.json'))
    .toSorted()
  const violations: ClaudePluginViolation[] = []
  for (const rel of manifests) {
    violations.push(
      ...checkClaudePluginText(rel, readTextCached(rootDir, rel), rootDir),
    )
  }
  return {
    ok: violations.length === 0,
    checkedPlugins: manifests.length,
    violations,
  }
}

export function runCheckClaudePluginCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkClaudePlugin(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Claude plugin check passed (${summary.checkedPlugins} plugin(s) verified).`,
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
    'Enforce Claude Code plugin manifest hygiene (name/semver/description, referenced hooks/MCP files, safe hook commands)',
  help: 'Usage: node check-claude-plugin.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckClaudePluginCli, meta)
}
