#!/usr/bin/env node
/*
 * @file `check --all` gate: a credential-shaped literal in test source is a
 *   SANCTIONED PLACEHOLDER, written from the vowen's one placeholder
 *   vocabulary.
 *
 *   Third member of the fixture-hygiene family. `fixture-names-are-descriptive`
 *   covers what a fixture is called and `test-identities-are-fictional` covers
 *   who a fixture names. This one covers what a fixture is worth: a value
 *   shaped like a credential has to read as fake to a person AND to GitHub's
 *   secret scanning, which runs on GitHub's servers where the vowen cannot
 *   allowlist anything.
 *
 *   There is no new detector here. The gate reuses `scanSecretValues` from
 *   `.claude/hooks/vowen/shared/token-patterns.mts`, the same catalog the
 *   edit-time `secret-content-guard` and the Bash-time `token-guard` read, and
 *   that catalog already skips the placeholder vocabulary. So a finding here means
 *   exactly what a block there means, and a vendor shape is still added once.
 *
 *   The second rule has no twin in the catalog. A bare UUID in a credential URL
 *   is the one shape where a human-obvious placeholder and a scanner-safe one
 *   disagree, because the detector keys on the surrounding path rather than the
 *   value. That position takes the RFC 9562 nil UUID.
 *
 *   Escape hatch, for a test whose SUBJECT is an unvouched credential shape:
 *   the vowen's one suppression syntax, naming this rule.
 *   `// oxlint-disable-next-line vowen/test-credentials-are-safe-placeholders
 *   -- <reason>` covers the line below it, and the block form
 *   `/* oxlint-disable vowen/test-credentials-are-safe-placeholders *\/`
 *   covers the file, which only a gate's own test should need. Prefer
 *   assembling the value from fragments at run time, so the credential literal
 *   never reaches the committed bytes at all.
 *
 *   Doctrine: `docs/vowen/agents.md/safe-placeholder-values.md`.
 *
 *   Usage: node .vowen/scripts/check/test-credentials-are-safe-placeholders.mts
 *   [paths...] [--quiet]
 */

import { getScriptArgs, getScriptLogger } from '../process/script-output.mts'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from './debug.mts'
import { normalizePath } from './shared/paths.mts'

import {
  NIL_UUID,
  nonNilUuidInCredentialContext,
} from '../../../packages/ai/catalog/hooks/vowen/shared/placeholder-values.mts'
import {
  ANY_SECRET_VALUE_PREFIX_RE,
  scanSecretValues,
} from '../../../packages/ai/catalog/hooks/vowen/shared/token-patterns.mts'
import { suppressionCoversLine } from '../../../template/base/universal/.git-hooks/shared/scan-core.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { REPO_ROOT } from '../paths.mts'
import { collectTestFiles } from './fixture-names-are-descriptive.mts'

const logger = getScriptLogger()

/**
 * The rule name a waiver names, in the vowen's one suppression syntax.
 *
 * This scanner has no oxlint rule behind it - it reads tracked test files at
 * commit time - so it claims a `vowen/` name of its own and reads it, the same
 * arrangement the other hook-only scanners use. oxlint ignores a directive
 * naming a rule it does not have, so the two never collide.
 */
export const SAFE_PLACEHOLDER_RULE =
  'vowen/test-credentials-are-safe-placeholders'

export const SAFE_PLACEHOLDER_FIX =
  'Rewrite the value from the placeholder vocabulary: a counting-up run (`abcdef`, `0123456789`), a repeated unit (`abc123abc123`), or a marker word (`example`). See docs/vowen/agents.md/safe-placeholder-values.md'

export interface CredentialFinding {
  // Repo-relative path of the file the finding sits in.
  readonly file: string
  // 1-based line number.
  readonly line: number
  // Why the line failed, already phrased for the report. Never the value.
  readonly reason: string
}

/**
 * Findings for one file's `content`.
 *
 * The offending VALUE is never recorded. A credential-shaped literal printed
 * into CI output is the leak the gate exists to stop, and the path and line
 * locate it well enough to fix.
 */
export function scanContentForCredentials(
  file: string,
  content: string,
): CredentialFinding[] {
  const hasSecretPrefix = ANY_SECRET_VALUE_PREFIX_RE.test(content)
  const hasUuidContext = content.includes('/-/npm/v1/tokens/token/')
  if (!hasSecretPrefix && !hasUuidContext) {
    return []
  }
  const hasSuppression = content.includes(SAFE_PLACEHOLDER_RULE)
  const findings: CredentialFinding[] = []
  const lines = content.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    if (
      hasSuppression &&
      suppressionCoversLine(lines, i, SAFE_PLACEHOLDER_RULE)
    ) {
      continue
    }
    const hit = hasSecretPrefix ? scanSecretValues(line) : undefined
    if (hit) {
      findings.push({
        file,
        line: i + 1,
        reason: `${hit.label} is not written from the placeholder vocabulary`,
      })
      continue
    }
    if (hasUuidContext && nonNilUuidInCredentialContext(line)) {
      findings.push({
        file,
        line: i + 1,
        reason: `a UUID in a credential URL must be the nil UUID ${NIL_UUID}`,
      })
    }
  }
  return findings
}

/**
 * Findings across every file in `files`, sorted by the order given.
 */
export function scanFilesForCredentials(
  repoRoot: string,
  files: readonly string[],
): CredentialFinding[] {
  const findings: CredentialFinding[] = []
  for (let i = 0, { length } = files; i < length; i += 1) {
    const rel = files[i]!
    let content: string
    try {
      content = readFileSync(path.join(repoRoot, rel), 'utf8')
    } catch {
      continue
    }
    const found = scanContentForCredentials(rel, content)
    for (let j = 0, { length: flen } = found; j < flen; j += 1) {
      findings.push(found[j]!)
    }
  }
  return findings
}

export function main(): number {
  const paths = getScriptArgs().filter(a => !a.startsWith('-'))
  const quiet = process.argv.includes('--quiet')
  const scope = paths.length
    ? paths.map(p => normalizePath(p)).toSorted()
    : collectTestFiles(REPO_ROOT)
  const findings = scanFilesForCredentials(REPO_ROOT, scope)
  if (findings.length) {
    logger.fail(
      '[test-credentials-are-safe-placeholders] test fixtures carry credential-shaped literals that are not sanctioned placeholders:',
    )
    logger.group()
    for (let i = 0, { length } = findings; i < length; i += 1) {
      const finding = findings[i]!
      logger.error(`${finding.file}:${finding.line} — ${finding.reason}`)
    }
    logger.error(SAFE_PLACEHOLDER_FIX)
    logger.error(
      `A test whose subject IS an unvouched credential keeps it with '// oxlint-disable-next-line ${SAFE_PLACEHOLDER_RULE} -- <reason>'.`,
    )
    logger.groupEnd()
    process.exitCode = 1
    return 1
  }
  if (!quiet) {
    debugNs(
      'vowen:check',
      `[test-credentials-are-safe-placeholders] ${scope.length} test file(s) carry only sanctioned placeholder credentials.`,
    )
  }
  return 0
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
const SCRIPT_META: ScriptMeta = {
  describe:
    'checks credential-shaped literals in test source are sanctioned safe placeholder values',
  help: `Usage: node .vowen/scripts/check/test-credentials-are-safe-placeholders.mts [paths...] [flags]
  [paths...]   scope the scan to these files (default: the tracked test tree)
  --quiet      suppress the success line`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
