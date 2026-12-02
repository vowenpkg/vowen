#!/usr/bin/env node
/**
 * @file Enforce Terraform IaC security hygiene across `infra/` and
 *   `terraform/` `*.tf` files when present:
 *
 *   - Block `publicly_accessible = true`.
 *   - Block `encrypted = false` / `storage_encrypted = false`.
 *   - Block hardcoded `access_key` / `secret_key` literals.
 *   - Block unrestricted `0.0.0.0/0` ingress blocks on SSH/RDP/DB ports.
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import {
  collectFiles,
  getActiveRepoFileIndex,
  readTextCached,
  toPosix,
} from './shared.mts'

export interface TerraformViolation {
  file: string
  line: number
  rule:
    | 'tf-publicly-accessible'
    | 'tf-encryption-disabled'
    | 'tf-hardcoded-credentials'
    | 'tf-open-world-cidr'
  message: string
}

export interface TerraformSummary {
  ok: boolean
  checkedFiles: number
  violations: TerraformViolation[]
}

const PUBLIC_ACCESS_RE = /^publicly_accessible\s*=\s*true\b/iu
const ENCRYPTION_OFF_RE = /^(?:storage_)?encrypted\s*=\s*false\b/iu
const HARDCODED_CREDS_RE =
  /^(?:access_key|secret_key|password|token)\s*=\s*"(?!\$\{)[^"]+"/iu
const OPEN_CIDR_RE = /cidr_blocks\s*=\s*\[[^\]]*"0\.0\.0\.0\/0"/iu

export function checkTerraformText(
  relPath: string,
  text: string,
): TerraformViolation[] {
  const violations: TerraformViolation[] = []
  const lines = text.split('\n')

  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.trim()
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) {
      continue
    }
    if (PUBLIC_ACCESS_RE.test(trimmed)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'tf-publicly-accessible',
        message: 'Terraform `publicly_accessible = true` is forbidden.',
      })
    }
    if (ENCRYPTION_OFF_RE.test(trimmed)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'tf-encryption-disabled',
        message:
          'Terraform `encrypted = false` / `storage_encrypted = false` is forbidden.',
      })
    }
    if (HARDCODED_CREDS_RE.test(trimmed)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'tf-hardcoded-credentials',
        message:
          'Hardcoded credentials in Terraform `.tf` are forbidden; use variables or IAM roles.',
      })
    }
    if (OPEN_CIDR_RE.test(trimmed)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'tf-open-world-cidr',
        message:
          'Unrestricted `0.0.0.0/0` CIDR block in Terraform security rule is forbidden.',
      })
    }
  }
  return violations
}

export function checkTerraformHygiene(
  rootDir = REPO_ROOT,
  relRoots: readonly string[] = ['infra', 'terraform'],
): TerraformSummary {
  const index = getActiveRepoFileIndex(rootDir)
  const files: string[] = []
  for (const relRoot of relRoots) {
    const absRoot = path.resolve(rootDir, relRoot)
    if (!index && !existsSync(absRoot)) {
      continue
    }
    collectFiles(rootDir, absRoot, rel => rel.endsWith('.tf'), files, true)
  }
  const unique = [...new Set(files.map(toPosix))].toSorted()
  const violations: TerraformViolation[] = []
  for (const relFile of unique) {
    violations.push(
      ...checkTerraformText(relFile, readTextCached(rootDir, relFile)),
    )
  }
  return {
    ok: violations.length === 0,
    checkedFiles: unique.length,
    violations,
  }
}

export function runCheckTerraformHygieneCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkTerraformHygiene(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Terraform hygiene check passed (${summary.checkedFiles} file(s) verified).`,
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
    'Validate Terraform .tf files disallow public DB exposure, disabled encryption, hardcoded creds, and 0.0.0.0/0 CIDRs',
  help: 'Usage: node check-terraform-hygiene.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckTerraformHygieneCli, meta)
}
