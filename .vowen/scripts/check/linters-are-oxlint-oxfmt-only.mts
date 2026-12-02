/**
 * @file Code-is-law check for the vowen "oxlint + oxfmt only" rule. Scans the
 *   COMMITTED state, git-tracked files, for foreign linter/formatter configs +
 *   package.json deps that the edit-time `no-other-linters-guard` hook blocks —
 *   so a config/dep that slipped in before the hook existed (or via
 *   --no-verify) is caught at `check --all` time. The hook is the edit-time
 *   block; this is the committed-state gate;
 *   `vowen/no-eslint-biome-config-ref` reports source refs. Detection +
 *   the `vowen.hostTestDeps` host-test exemption (adapter packages
 *   integration-testing against a foreign host keep it in dev/peer deps with
 *   no script invoking it) live in the shared
 *   `.claude/hooks/vowen/_shared/foreign-linters.mts` classifier — one
 *   contract, both layers. Fails (exit 1) on: a tracked foreign config
 *   (biome.json(c) / .eslintrc* / eslint.config.* / .prettierrc* /
 *   prettier.config.* / .dprint.json*), or a tracked package.json whose
 *   foreign dep(s) fail the audit. EXEMPT: vendored upstream trees
 *   (upstream/, vendor/, third_party/, external/, a path segment ending
 *   `-upstream`). We never touch upstream files.
 */

import { getScriptLogger } from '../process/script-output.mts'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from './debug.mts'
import { gitSync } from '../git/exec.mts'

import {
  auditForeignDeps,
  isForeignConfigFile,
  isTestFixture,
  isVendoredUpstream,
} from '../../../packages/ai/catalog/hooks/vowen/_shared/foreign-linters.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

export function trackedFiles(): string[] {
  const result = gitSync(['ls-files'])
  const out = typeof result.stdout === 'string' ? result.stdout : ''
  return out.split(/\r?\n/).filter(Boolean)
}

export function main(): void {
  const failures: string[] = []
  for (const rel of trackedFiles()) {
    if (isVendoredUpstream(rel) || isTestFixture(rel)) {
      continue
    }
    const basename = path.basename(rel)
    if (isForeignConfigFile(basename)) {
      failures.push(`${rel}: foreign linter/formatter config file`)
      continue
    }
    if (basename === 'package.json') {
      let text: string
      try {
        text = readFileSync(path.join(REPO_ROOT, rel), 'utf8')
      } catch {
        continue
      }
      const { blocked } = auditForeignDeps(text)
      for (const finding of blocked) {
        failures.push(`${rel}: \`${finding.name}\` — ${finding.reason}`)
      }
    }
  }

  if (failures.length) {
    logger.error(
      `[only-oxlint-oxfmt] ${failures.length} foreign linter/formatter surface(s) — the vowen uses oxlint + oxfmt only:`,
    )
    for (let i = 0, { length } = failures; i < length; i += 1) {
      logger.error(`  ${failures[i]!}`)
    }
    logger.error(
      'Remove the config/dep, or — for an adapter package integration-testing against a foreign host — declare `"vowen": { "hostTestDeps": [...] }` and keep the dep in devDependencies/peerDependencies with no script invoking it. Vendored upstream (upstream/, vendor/, *-upstream) is exempt.',
    )
    process.exitCode = 1
    return
  }
  debugNs(
    'vowen:check',
    '[only-oxlint-oxfmt] no foreign linters/formatters in tracked files.',
  )
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks tracked files for foreign linter/formatter configs and deps — the vowen is oxlint + oxfmt only',
  help: 'Usage: node .vowen/scripts/check/linters-are-oxlint-oxfmt-only.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
