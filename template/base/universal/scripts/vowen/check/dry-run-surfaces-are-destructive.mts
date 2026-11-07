/**
 * @file Enforce the dry-run contract: only destructive/external surfaces may
 *   carry `--dry-run`; the entitled set is data next to this checker.
 *   Usage: node scripts/vowen/check/dry-run-surfaces-are-destructive.mts.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import process from 'node:process'
import path from 'node:path'

import { getScriptLogger } from '../process/script-output.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { REPO_ROOT } from '../paths.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

const LIST_REL =
  'template/base/universal/scripts/vowen/check/dry-run-entitled-surfaces.json'
const KEEL_DIR_REL = 'template/base/universal/scripts/vowen'

interface Entitlements {
  readonly surfaces: readonly string[]
}

export function entitlementsPath(repoRoot: string): string {
  const templatePath = path.join(repoRoot, LIST_REL)
  return existsSync(templatePath)
    ? templatePath
    : path.join(repoRoot, 'scripts/vowen/check/dry-run-entitled-surfaces.json')
}

export function loadEntitlements(repoRoot: string): Entitlements {
  const raw = readFileSync(entitlementsPath(repoRoot), 'utf8')
  const parsed: unknown = JSON.parse(raw)
  const surfaces =
    typeof parsed === 'object' &&
    parsed !== null &&
    Array.isArray((parsed as Entitlements).surfaces)
      ? (parsed as Entitlements).surfaces
      : []
  if (surfaces.length === 0) {
    throw new Error(
      'dry-run entitlements are empty — refuse to enforce against no data.',
    )
  }
  return { surfaces }
}

export function listSourceFiles(dir: string, rootDir: string): string[] {
  const out: string[] = []
  let entries: string[]
  try {
    entries = readdirSync(dir).toSorted()
  } catch {
    return []
  }
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const entry = entries[i]!
    const abs = path.join(dir, entry)
    let isDir = false
    try {
      isDir = statSync(abs).isDirectory()
    } catch {
      continue
    }
    if (isDir) {
      out.push(...listSourceFiles(abs, rootDir))
    } else if (/\.[cm]?[jt]s$/.test(entry)) {
      out.push(path.relative(rootDir, abs))
    }
  }
  return out
}

export function fileHandlesDryRun(abs: string): boolean {
  try {
    return readFileSync(abs, 'utf8').includes('--dry-run')
  } catch {
    return false
  }
}

export function auditDryRunSurfaces(repoRoot: string): string[] {
  const { surfaces } = loadEntitlements(repoRoot)
  // The list spells short paths (scripts/vowen/...); the tree walk emits
  // template-prefixed paths — compare on the short form.
  const short = (rel: string) => rel.replace(/^template\/base\/universal\//, '')
  const entitled = new Set(surfaces)
  const keelDir = path.join(repoRoot, KEEL_DIR_REL)
  const findings: string[] = []

  for (const rel of listSourceFiles(keelDir, repoRoot)) {
    const handles = fileHandlesDryRun(path.join(repoRoot, rel))
    if (handles && !entitled.has(short(rel))) {
      findings.push(
        `${rel}: handles --dry-run but is not entitled — local/reversible actions run unconditionally.`,
      )
    }
    if (!handles && entitled.has(short(rel))) {
      findings.push(
        `${rel}: entitled to --dry-run but the flag is gone — restore the safety valve.`,
      )
    }
  }
  for (const rel of surfaces) {
    if (!existsSync(path.join(repoRoot, 'template/base/universal', rel))) {
      findings.push(`${rel}: entitled but the file is gone — drop the entry.`)
    }
  }
  return findings
}

export async function main(): Promise<void> {
  const repoRoot = REPO_ROOT
  const findings = auditDryRunSurfaces(repoRoot)
  if (findings.length === 0) {
    logger.log('dry-run surfaces: current — entitlements match the tree.')
    return
  }
  for (const finding of findings) {
    logger.fail(`dry-run-surfaces: ${finding}`)
  }
  process.exitCode = 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'enforces the --dry-run contract: only destructive/external surfaces carry the flag',
  help: `Usage: node scripts/vowen/check/dry-run-surfaces-are-destructive.mts

  Exits 1 when a non-entitled script handles --dry-run, or an entitled script lost it.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(main, SCRIPT_META)
}
