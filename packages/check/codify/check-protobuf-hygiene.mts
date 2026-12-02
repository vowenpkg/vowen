#!/usr/bin/env node
/**
 * @file Enforce Protocol Buffers (`.proto`) schema hygiene: require explicit
 *   `syntax = "proto3"` or `edition = "..."`, require a `package` declaration,
 *   enforce `PascalCase` message/enum/service names, and reject field tag `0`
 *   or duplicate field numbers within a message block.
 */

import { discoverTargetFiles } from './rule-engine.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { readTextCached } from './shared.mts'

export interface ProtobufViolation {
  file: string
  line: number
  rule:
    | 'proto-missing-or-legacy-syntax'
    | 'proto-missing-package'
    | 'proto-non-pascal-type-name'
    | 'proto-invalid-field-number'
    | 'proto-duplicate-field-number'
  message: string
}

export interface ProtobufHygieneSummary {
  ok: boolean
  checkedFiles: number
  violations: ProtobufViolation[]
}

const PROTO3_OR_EDITION_RE =
  /^\s*(?:syntax\s*=\s*"proto3"|edition\s*=\s*"[^"]+")\s*;/mu
const PACKAGE_RE = /^\s*package\s+[a-z][a-z0-9_.]*\s*;/mu
const TYPE_DECL_RE = /^\s*(?:message|enum|service)\s+([A-Za-z_][A-Za-z0-9_]*)/u
const PASCAL_RE = /^[A-Z][A-Za-z0-9]*$/u
const FIELD_TAG_RE =
  /^\s*(?:optional|repeated|map<[^>]+>|[A-Za-z_][A-Za-z0-9_.]*)\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(\d+)\b/u

export function checkProtobufText(
  relFile: string,
  text: string,
): ProtobufViolation[] {
  const violations: ProtobufViolation[] = []
  if (!PROTO3_OR_EDITION_RE.test(text)) {
    violations.push({
      file: relFile,
      line: 1,
      rule: 'proto-missing-or-legacy-syntax',
      message: `${relFile} must declare syntax = "proto3"; or an explicit edition.`,
    })
  }
  if (!PACKAGE_RE.test(text)) {
    violations.push({
      file: relFile,
      line: 1,
      rule: 'proto-missing-package',
      message: `${relFile} must declare a lowercase package namespace.`,
    })
  }

  const lines = text.split('\n')
  const msgTagStack: Array<{ kind: 'message' | 'other'; tags: Set<number> }> =
    []

  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.replace(/\/\/.*$/u, '').trim()
    if (!trimmed) {
      continue
    }
    const lineNo = index + 1
    const typeMatch = TYPE_DECL_RE.exec(trimmed)
    if (typeMatch) {
      const name = typeMatch[1]!
      if (!PASCAL_RE.test(name)) {
        violations.push({
          file: relFile,
          line: lineNo,
          rule: 'proto-non-pascal-type-name',
          message: `Protobuf type "${name}" must use PascalCase.`,
        })
      }
      if (trimmed.includes('{')) {
        msgTagStack.push({
          kind: trimmed.startsWith('message') ? 'message' : 'other',
          tags: new Set<number>(),
        })
      }
      continue
    }
    if (trimmed === '}' && msgTagStack.length > 0) {
      msgTagStack.pop()
      continue
    }
    const top = msgTagStack[msgTagStack.length - 1]
    if (top?.kind === 'message') {
      const fieldMatch = FIELD_TAG_RE.exec(trimmed)
      if (fieldMatch && !trimmed.startsWith('option ')) {
        const tag = Number(fieldMatch[2]!)
        if (tag <= 0) {
          violations.push({
            file: relFile,
            line: lineNo,
            rule: 'proto-invalid-field-number',
            message: `Protobuf message field "${fieldMatch[1]!}" must use a positive field number (got ${tag}).`,
          })
        } else if (top.tags.has(tag)) {
          violations.push({
            file: relFile,
            line: lineNo,
            rule: 'proto-duplicate-field-number',
            message: `Duplicate protobuf field number ${tag} on "${fieldMatch[1]!}".`,
          })
        } else {
          top.tags.add(tag)
        }
      }
    }
  }
  return violations
}

export function checkProtobufHygiene(
  rootDir = REPO_ROOT,
): ProtobufHygieneSummary {
  const files = discoverTargetFiles(rootDir, {
    kind: 'exts',
    exts: ['.proto'],
  })
  const violations: ProtobufViolation[] = []
  for (const rel of files) {
    violations.push(...checkProtobufText(rel, readTextCached(rootDir, rel)))
  }
  return { ok: violations.length === 0, checkedFiles: files.length, violations }
}

export function runCheckProtobufHygieneCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkProtobufHygiene(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Protobuf hygiene check passed (${summary.checkedFiles} file(s) verified).`,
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
    'Enforce Protocol Buffers (.proto) hygiene (proto3/edition, package, PascalCase types, unique positive field tags)',
  help: 'Usage: node check-protobuf-hygiene.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckProtobufHygieneCli, meta)
}
