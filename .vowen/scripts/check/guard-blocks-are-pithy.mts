#!/usr/bin/env node
/*
 * @file Vowen check: every hook block message keeps the quiet-guards contract.
 *   At most 3 content lines plus an optional trailing bypass line, the first
 *   line opening `<hook-name>: <what> - <why>`, one `Fix:` line naming the
 *   action, and no blank-line padding, no indented prose paragraph, no
 *   multi-command tutorial, no em-dash.
 *
 *   Why this is a gate rather than a review note: the verbose shape was the
 *   vowen default for a long time, so it is what a new hook gets copied from.
 *   A hand sweep cleared 68 hooks and every one of them was found by reading
 *   source, which is exactly the read a script can do on every commit.
 *
 *   Scope, and the reason it is not simply "every hook on disk": a vowen hook
 *   under `.claude/hooks/vowen/` is a synced mirror, so gating it would
 *   report a finding whose fix lives in another file. The gate reads
 *   `packages/ai/catalog/hooks/**` where that tree exists, which is the
 *   vowen, and the live tree where it does not, which is every member. A
 *   repo-tier hook is host-owned wherever it lives, so it always gates from the
 *   live tree.
 *
 *   The analyzer is `.vowen/scripts/hooks/guard-block-shape.mts`. This file
 *   owns the walk and the verdict.
 *
 *   Usage: node .vowen/scripts/check/guard-blocks-are-pithy.mts [--json] [--quiet]
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from './debug.mts'
import { getDefaultLogger } from './shared/utils.mts'
import { normalizePath } from './shared/paths.mts'

import { REPO_ROOT } from '../paths.mts'
import {
  renderGuardBlockFinding,
  scanGuardBlocks,
} from '../hooks/guard-block-shape.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { collectTrackedFiles } from '../fs/tracked-globs.mts'
import { isJsonRequested, runMain } from '../process/main/run.mts'

import type { GuardBlockFinding } from '../hooks/guard-block-shape.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getDefaultLogger()

const TEMPLATE_HOOKS_ROOT = 'packages/ai/catalog/hooks'

export interface GuardBlockFileFinding extends GuardBlockFinding {
  readonly file: string
}

export interface GuardBlockScan {
  readonly filesScanned: number
  readonly findings: GuardBlockFileFinding[]
}

/**
 * The hook `index.mts` files this repo owns the source of.
 *
 * A vowen holds the vowen hooks under `template/base/universal`, so the
 * live copies are outputs and gating them would name a file whose fix is
 * elsewhere. A member has no template tree, so its live vowen hooks are the
 * only copy it can read. Repo-tier hooks are host-owned either way.
 */
export async function hookSourceFiles(repoRoot: string): Promise<string[]> {
  const hasTemplate = existsSync(path.join(repoRoot, TEMPLATE_HOOKS_ROOT))
  const patterns = hasTemplate
    ? [`${TEMPLATE_HOOKS_ROOT}/*/*/index.mts`, '.claude/hooks/repo/*/index.mts']
    : ['.claude/hooks/*/*/index.mts']
  const files = await collectTrackedFiles(patterns, {
    cwd: repoRoot,
    dot: true,
  })
  return files.map(normalizePath).toSorted()
}

/**
 * The hook's own name, which is the directory holding its `index.mts`.
 */
export function hookNameOf(file: string): string {
  const segments = normalizePath(file).split('/')
  return segments[segments.length - 2] ?? ''
}

function readCachedSource(
  repoRoot: string,
  file: string,
  sourceCache?: Map<string, string> | undefined,
): string | undefined {
  if (sourceCache) {
    const cached = sourceCache.get(file)
    if (cached !== undefined) {
      return cached
    }
  }
  try {
    const text = readFileSync(path.join(repoRoot, file), 'utf8')
    sourceCache?.set(file, text)
    return text
  } catch {
    return undefined
  }
}

export function scanHookFile(
  repoRoot: string,
  file: string,
  sourceCache?: Map<string, string> | undefined,
): GuardBlockFileFinding[] {
  const source = readCachedSource(repoRoot, file, sourceCache)
  if (source === undefined) {
    return []
  }
  return scanGuardBlocks(source, hookNameOf(file)).map(finding => ({
    __proto__: null,
    ...finding,
    file,
  }))
}

export async function scanRepo(
  repoRoot: string,
  sourceCache?: Map<string, string> | undefined,
): Promise<GuardBlockScan> {
  const files = await hookSourceFiles(repoRoot)
  const findings: GuardBlockFileFinding[] = []
  for (let i = 0, { length } = files; i < length; i += 1) {
    findings.push(...scanHookFile(repoRoot, files[i]!, sourceCache))
  }
  return { filesScanned: files.length, findings }
}

// Lowercase (`fix:`) is the label convention: one voice with the hook name.
// The shape analyzer still accepts the legacy uppercase form.
const UPPERCASE_LABEL_RE = /\b(?:Fix|Saw|Where):/

export async function uppercaseLabelFiles(
  repoRoot: string,
  sourceCache?: Map<string, string> | undefined,
): Promise<string[]> {
  const hasTemplate = existsSync(path.join(repoRoot, TEMPLATE_HOOKS_ROOT))
  const patterns = hasTemplate
    ? [`${TEMPLATE_HOOKS_ROOT}/**/*.mts`]
    : ['.claude/hooks/**/*.mts']
  const files = await collectTrackedFiles(patterns, {
    cwd: repoRoot,
    dot: true,
  })
  const out: string[] = []
  for (const file of files) {
    const relative = normalizePath(file)
    const text = readCachedSource(repoRoot, relative, sourceCache)
    if (text !== undefined && UPPERCASE_LABEL_RE.test(text)) {
      out.push(relative)
    }
  }
  return out.toSorted()
}

// Rewrite the uppercase labels in place. Returns the files it changed.
export async function fixUppercaseLabels(repoRoot: string): Promise<string[]> {
  const changed: string[] = []
  for (const file of await uppercaseLabelFiles(repoRoot)) {
    const full = path.join(repoRoot, file)
    const before = readFileSync(full, 'utf8')
    const after = before
      .replaceAll('Fix:', 'fix:')
      .replaceAll('Saw:', 'saw:')
      .replaceAll('Where:', 'where:')
    if (after !== before) {
      writeFileSync(full, after)
      changed.push(file)
    }
  }
  return changed
}

export function formatFailure(scan: GuardBlockScan): string {
  const lines = [
    `${scan.findings.length} hook block message(s) break the quiet-guards contract.`,
    '',
  ]
  for (const finding of scan.findings) {
    lines.push(`  ${renderGuardBlockFinding(finding.file, finding)}`)
  }
  lines.push(
    '',
    'Wanted, per block: `<hook-name>: <what> - <why>`, an optional `Saw:` or',
    '`Where:` line, and a closing `Fix:` line naming one command.',
    '',
    'Fix: rewrite the block named above to 3 lines or fewer, dropping the empty',
    'string spacers and the tutorial, and keep any bypass line as its own trailing',
    'line.',
  )
  return lines.join('\n')
}

export async function main(): Promise<number> {
  if (process.argv.includes('--fix')) {
    const changed = await fixUppercaseLabels(REPO_ROOT)
    for (const file of changed) {
      logger.log(`fix: lowered block labels in ${file}`)
    }
    return 0
  }
  const sourceCache = new Map<string, string>()
  const uppercase = await uppercaseLabelFiles(REPO_ROOT, sourceCache)
  if (uppercase.length > 0) {
    logger.fail(
      `${uppercase.length} hook source file(s) carry uppercase block labels (Fix:/Saw:/Where:).`,
    )
    logger.fail(
      `Fix: run \`node .vowen/scripts/check/guard-blocks-are-pithy.mts --fix\`, then restage.`,
    )
    return 1
  }
  const scan = await scanRepo(REPO_ROOT, sourceCache)
  if (isJsonRequested(process.argv)) {
    logger.log(JSON.stringify(scan, undefined, 2))
    return scan.findings.length === 0 ? 0 : 1
  }
  if (scan.findings.length > 0) {
    logger.fail(formatFailure(scan))
    return 1
  }
  if (!process.argv.includes('--quiet')) {
    debugNs(
      'vowen:check',
      `Guard blocks are pithy in ${scan.filesScanned} hook source file(s).`,
    )
  }
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks every hook block message keeps the quiet-guards shape: 3 lines or fewer, named hook, one lowercase fix label',
  help: `Usage: node .vowen/scripts/check/guard-blocks-are-pithy.mts [flags]

  --json   emit the measurement as JSON instead of prose
  --quiet  suppress the pass message
  --fix    lowercase the uppercase Fix/Saw/Where labels in hook sources

Reads the hook sources this repo owns: packages/ai/catalog/hooks in the
vowen, the live .claude/hooks tree in a member. A synced mirror is never
gated, since its fix lives at the template source.`,
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
