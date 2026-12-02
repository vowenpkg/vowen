#!/usr/bin/env node
/**
 * @file Enforce AGENTS.md thin-index discipline: AGENTS.md must stay concise,
 *   every linked agents/_.md doc must exist, and every agents/_.md file must
 *   be indexed from AGENTS.md (no orphan agent rule docs).
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { collectFiles, readFlagValue } from './shared.mts'

export const DEFAULT_MAX_INDEX_LINES = 40
export const DEFAULT_MAX_INDEX_BYTES = 40_960

export interface AgentsIndexViolation {
  rule:
    | 'agents-index-too-long'
    | 'agents-index-exceeds-byte-cap'
    | 'duplicate-agent-doc-link'
    | 'broken-agent-doc-link'
    | 'orphan-agent-doc'
  path: string
  message: string
}

export interface AgentsIndexSummary {
  ok: boolean
  present: boolean
  nonEmptyLines: number
  indexedDocs: string[]
  violations: AgentsIndexViolation[]
}

const AGENT_LINK_RE = /\[[^\]]+\]\((agents\/[^)\s#]+\.md)(?:#[^)\s]*)?\)/gu

export function extractAgentDocLinks(markdown: string): string[] {
  const links = new Set<string>()
  for (const match of markdown.matchAll(AGENT_LINK_RE)) {
    if (match[1]) {
      links.add(match[1])
    }
  }
  return [...links].toSorted()
}

export function checkAgentsIndex(
  rootDir = REPO_ROOT,
  options: { maxLines?: number } = {},
): AgentsIndexSummary {
  const maxLines = options.maxLines ?? DEFAULT_MAX_INDEX_LINES
  const indexPath = path.resolve(rootDir, 'AGENTS.md')
  const agentsDir = path.resolve(rootDir, 'agents')
  const hasIndex = existsSync(indexPath)
  const hasAgentsDir = existsSync(agentsDir)

  if (!hasIndex && !hasAgentsDir) {
    return {
      ok: true,
      present: false,
      nonEmptyLines: 0,
      indexedDocs: [],
      violations: [],
    }
  }

  const violations: AgentsIndexViolation[] = []
  const content = hasIndex ? readFileSync(indexPath, 'utf8') : ''
  const nonEmptyLines = content
    .split('\n')
    .filter(line => line.trim().length > 0).length
  const indexedDocs = extractAgentDocLinks(content)
  const indexedSet = new Set(indexedDocs)

  if (hasIndex && hasAgentsDir && nonEmptyLines > maxLines) {
    violations.push({
      rule: 'agents-index-too-long',
      path: 'AGENTS.md',
      message: `AGENTS.md has ${nonEmptyLines} non-empty lines (limit ${maxLines}); move inline rules into agents/*.md.`,
    })
  }
  const byteLength = Buffer.byteLength(content, 'utf8')
  if (hasIndex && byteLength > DEFAULT_MAX_INDEX_BYTES) {
    violations.push({
      rule: 'agents-index-exceeds-byte-cap',
      path: 'AGENTS.md',
      message: `AGENTS.md is ${byteLength} bytes (limit ${DEFAULT_MAX_INDEX_BYTES} bytes); keep it a thin index.`,
    })
  }
  const seenLinks = new Set<string>()
  for (const match of content.matchAll(AGENT_LINK_RE)) {
    const relDoc = match[1]!
    if (seenLinks.has(relDoc)) {
      violations.push({
        rule: 'duplicate-agent-doc-link',
        path: relDoc,
        message: `AGENTS.md links to "${relDoc}" more than once.`,
      })
    } else {
      seenLinks.add(relDoc)
    }
  }

  for (const relDoc of indexedDocs) {
    if (!existsSync(path.resolve(rootDir, relDoc))) {
      violations.push({
        rule: 'broken-agent-doc-link',
        path: relDoc,
        message: `AGENTS.md links to missing doc "${relDoc}".`,
      })
    }
  }

  if (hasAgentsDir) {
    const actualDocs: string[] = []
    collectFiles(rootDir, agentsDir, name => name.endsWith('.md'), actualDocs)
    for (const relDoc of actualDocs.toSorted()) {
      if (!indexedSet.has(relDoc)) {
        violations.push({
          rule: 'orphan-agent-doc',
          path: relDoc,
          message: `Agent doc "${relDoc}" is not indexed in AGENTS.md.`,
        })
      }
    }
  }

  return {
    ok: violations.length === 0,
    present: true,
    nonEmptyLines,
    indexedDocs,
    violations: violations.map(v => ({
      fixCommand: 'node packages/check/codify/check-agents-index.mts --json',
      ...v,
    })),
  }
}

export function runCheckAgentsIndexCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const maxLinesRaw = readFlagValue(args, '--max-lines')
  const maxLines = maxLinesRaw
    ? Number.parseInt(maxLinesRaw, 10)
    : DEFAULT_MAX_INDEX_LINES
  const summary = checkAgentsIndex(rootDir, { maxLines })
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `AGENTS.md index check passed (${summary.indexedDocs.length} doc(s) indexed, ${summary.nonEmptyLines} lines).`,
    )
  } else {
    for (const violation of summary.violations) {
      console.error(
        `FAIL [${violation.rule}] ${violation.path}: ${violation.message}`,
      )
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Verify AGENTS.md stays a thin index with no broken links or orphan agents/*.md docs',
  help: 'Usage: node check-agents-index.mts [--max-lines 40] [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckAgentsIndexCli, meta)
}
