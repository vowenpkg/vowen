#!/usr/bin/env node
import { getScriptLogger } from '../process/script-output.mts'
import { sharedTemplateBaseClaudeHooksKeelPath } from '../paths/util.mts'
/**
 * @file Placement gate for capability-gated hooks. A hook carrying an
 *   `@capability <name>` header must live under
 *   `template/base/conditional/<name>/`, never `template/base/universal/`: the
 *   keel-pack bundle walks template/base/universal with NO capability filter
 *   (collectBundleFiles), and installKeel places every manifest file verbatim,
 *   so a gated hook placed in base ships to every member, gated or not — the
 *   concurrent-cargo-build-guard incident class, where a Rust-only hook landed
 *   in plain-JS repos. The dir-mirror skip predicate honors the header only
 *   during cascade composition; nothing else enforces the placement. This scan
 *   is the backstop: any `@capability` marker under the base hooks tree fails,
 *   naming the hook and the conditional layer it belongs in. Member repos carry
 *   no template/ tree and skip silently — the gate only has teeth at the
 *   template source.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from '@fleet/lib-stable/debug/output'

import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

/**
 * The header form the dir-mirror copy filter keys on.
 */
const CAPABILITY_MARKER_RE = /@capability\s+(\S+)/

/**
 * Every `@capability`-marked hook under a template hooks dir, as
 * `{ hook, capability }` pairs. Reads `index.mts` headers only — the marker
 * is a first-lines comment by convention, and a hook without an index is not
 * a hook. Pure, exported for tests.
 */
export function findMisplacedCapabilityHooks(
  hooksDir: string,
): Array<{ capability: string; hook: string }> {
  const found: Array<{ capability: string; hook: string }> = []
  if (!existsSync(hooksDir)) {
    return found
  }
  for (const entry of readdirSync(hooksDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue
    }
    const indexPath = path.join(hooksDir, entry.name, 'index.mts')
    if (!existsSync(indexPath)) {
      continue
    }
    const head = readFileSync(indexPath, 'utf8').slice(0, 2000)
    const match = CAPABILITY_MARKER_RE.exec(head)
    if (match?.[1] !== undefined) {
      found.push({ capability: match[1], hook: entry.name })
    }
  }
  return found.toSorted((a, b) => a.hook.localeCompare(b.hook))
}

export async function main(): Promise<void> {
  const quiet = process.argv.includes('--quiet')
  const hooksDir = sharedTemplateBaseClaudeHooksKeelPath(REPO_ROOT)
  if (!existsSync(hooksDir)) {
    // A member repo has no template tree — placement is enforced at the
    // source (the keel), where this check cascades from.
    if (!quiet) {
      logger.log(
        'capability-hooks-are-conditional-only: no template tree here; skipping.',
      )
    }
    return
  }
  const found = findMisplacedCapabilityHooks(hooksDir)
  if (found.length === 0) {
    if (!quiet) {
      debugNs(
        'keel:check',
        'capability-hooks-are-conditional-only: no @capability hooks under template/base/universal.',
      )
    }
    return
  }
  logger.fail(
    [
      `capability-hooks-are-conditional-only: ${found.length} @capability hook(s) live under template/base/universal, where the bundle ships them to EVERY member:`,
      ...found.map(
        f =>
          `  ${f.hook} — belongs under template/base/conditional/${f.capability}/`,
      ),
      'The keel-pack bundle applies no capability filter; gated hooks must',
      'live in a conditional layer or every member receives them.',
    ].join('\n'),
  )
  process.exitCode = 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'fails when an @capability-marked hook lives under template/base/universal, where the bundle ships it to every member',
  help: 'Move the named hook directory from template/base/universal/.claude/hooks/vowen/ to template/base/conditional/<capability>/.claude/hooks/vowen/, then re-run this check.',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  void runMain(() => main(), SCRIPT_META)
}
