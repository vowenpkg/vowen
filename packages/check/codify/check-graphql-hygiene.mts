#!/usr/bin/env node
/**
 * @file Enforce GraphQL schema hygiene across `*.graphql` / `*.gql` files:
 *   require explicit `reason:` on `@deprecated`, forbid exposing sensitive
 *   credential fields (`password`, `passwordHash`, `apiSecret`), forbid empty
 *   type/input/enum definitions, and reject duplicate root `Query`/`Mutation`.
 */

import { discoverTargetFiles } from './rule-engine.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { readTextCached } from './shared.mts'

export interface GraphqlViolation {
  file: string
  line: number
  rule:
    | 'graphql-deprecated-missing-reason'
    | 'graphql-sensitive-field-exposed'
    | 'graphql-empty-type'
    | 'graphql-duplicate-root-type'
  message: string
}

export interface GraphqlHygieneSummary {
  ok: boolean
  checkedFiles: number
  violations: GraphqlViolation[]
}

const BARE_DEPRECATED_RE = /@deprecated(?!\s*\(\s*reason\s*:\s*"[^"]+"\s*\))/u
const SENSITIVE_FIELD_RE =
  /^\s*(?:password|passwordHash|hashedPassword|secretKey|apiSecret|privateKey)\s*:/iu
const EMPTY_TYPE_RE =
  /^\s*(?:type|input|interface|enum)\s+([A-Za-z_][A-Za-z0-9_]*)[^{]*\{\s*\}/u
const ROOT_TYPE_RE = /^\s*type\s+(Query|Mutation|Subscription)\b/u

export function checkGraphqlText(
  relFile: string,
  text: string,
): GraphqlViolation[] {
  const violations: GraphqlViolation[] = []
  const seenRoots = new Set<string>()
  const lines = text.split('\n')

  for (let index = 0, { length } = lines; index < length; index += 1) {
    const line = lines[index]!
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    const lineNo = index + 1
    if (BARE_DEPRECATED_RE.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'graphql-deprecated-missing-reason',
        message:
          '@deprecated directive must specify a non-empty reason: "...".',
      })
    }
    if (SENSITIVE_FIELD_RE.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'graphql-sensitive-field-exposed',
        message: `Avoid exposing sensitive credential field "${trimmed.split(':')[0]!.trim()}" in GraphQL schema.`,
      })
    }
    const emptyMatch = EMPTY_TYPE_RE.exec(trimmed)
    if (emptyMatch) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'graphql-empty-type',
        message: `GraphQL definition "${emptyMatch[1]!}" must not have an empty body.`,
      })
    }
    const rootMatch = ROOT_TYPE_RE.exec(trimmed)
    if (rootMatch) {
      const rootName = rootMatch[1]!
      if (seenRoots.has(rootName)) {
        violations.push({
          file: relFile,
          line: lineNo,
          rule: 'graphql-duplicate-root-type',
          message: `Duplicate root "type ${rootName}" declaration in ${relFile}; use "extend type ${rootName}".`,
        })
      }
      seenRoots.add(rootName)
    }
  }
  return violations
}

export function checkGraphqlHygiene(
  rootDir = REPO_ROOT,
): GraphqlHygieneSummary {
  const files = discoverTargetFiles(rootDir, {
    kind: 'exts',
    exts: ['.graphql', '.gql'],
  })
  const violations: GraphqlViolation[] = []
  for (const rel of files) {
    violations.push(...checkGraphqlText(rel, readTextCached(rootDir, rel)))
  }
  return { ok: violations.length === 0, checkedFiles: files.length, violations }
}

export function runCheckGraphqlHygieneCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkGraphqlHygiene(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `GraphQL hygiene check passed (${summary.checkedFiles} file(s) verified).`,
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
    'Enforce GraphQL schema hygiene (@deprecated reason, no exposed credential fields, no empty or duplicate root types)',
  help: 'Usage: node check-graphql-hygiene.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckGraphqlHygieneCli, meta)
}
